// Moving an edition between two databases: the engine tables out as JSON, and back in by what each row is, never by id.
// Visitor data (plays, flags) and the daily budget are not part of an edition and are never moved.
import type { Db } from "./db.ts";
import { backfillHandChecks, backfillValuePositions, reapplyHandChecks, rekeyHandChecks } from "./store.ts";

export interface TableSpec {
  name: string;
  /** Columns that order the export and make a row unique in the source. */
  key: string[];
  /** Columns that point at another exported table; the import swaps the source id for the target id. */
  fks?: Record<string, string>;
  /** Pointers that are not enforced by the database: a missing parent leaves them empty instead of refusing the row. */
  soft?: string[];
  /** Columns the import sets itself instead of taking the source value (a SQL expression). */
  override?: Record<string, string>;
  /** Two columns that hold a pair of ids in a fixed order: the import writes the lower mapped id first. */
  ordered?: [string, string];
  /** A pointer to a row whose two sides may have been swapped by the import: side columns here ('a' or 'b') are swapped with it. */
  flipsWith?: string;
  /** Rows of this table that a copy brings in carry the batch they came in with, and stay out of the public pages until it is published. */
  batch?: boolean;
  /** What the row is, apart from its id. A row with the same answer already in the target is the same row and is left alone. {x} stands for the table alias. */
  match?: string[];
}

/** Parents before children, so every row points at a row that is already there. */
export const TABLES: TableSpec[] = [
  { name: "sites", key: ["id"], batch: true, override: { published_at: "NULL::timestamptz", pair_cursor: "NULL::text" }, match: ["{x}.domain"] },
  { name: "hand_checks", key: ["id"], fks: { site_id: "sites" }, match: ["{x}.site_id", "{x}.pair_key"] },
  { name: "hand_check_conflicts", key: ["id"], fks: { site_id: "sites" }, match: ["{x}.site_id", "{x}.pair_key", "{x}.kind", "{x}.old_key"] },
  { name: "pages", key: ["id"], batch: true, fks: { site_id: "sites" }, match: ["{x}.site_id", "{x}.url"] },
  { name: "snippets", key: ["id"], fks: { page_id: "pages" }, match: ["{x}.page_id", "{x}.page_sha", "{x}.idx"] },
  {
    name: "facts", key: ["id"], batch: true, fks: { page_id: "pages" },
    match: ["{x}.page_sha", "{x}.model", "{x}.quote", "{x}.attribute", "COALESCE({x}.scope, '')", "COALESCE({x}.value_text, '')"],
  },
  { name: "pairs", key: ["id"], batch: true, fks: { fact_a: "facts", fact_b: "facts", site_id: "sites" }, ordered: ["fact_a", "fact_b"], match: ["{x}.fact_a", "{x}.fact_b"] },
  { name: "votes", key: ["id"], fks: { pair_id: "pairs" }, match: ["{x}.pair_id", "{x}.model"] },
  {
    name: "clashes", key: ["id"], batch: true, fks: { pair_id: "pairs" }, flipsWith: "pair_id", match: ["{x}.pair_id"],
    override: { fix_side: "CASE WHEN COALESCE(j_pair_id.flipped, FALSE) THEN CASE raw.fix_side WHEN 'a' THEN 'b' WHEN 'b' THEN 'a' END ELSE raw.fix_side END" },
  },
  { name: "fixes", key: ["id"], fks: { clash_id: "clashes" }, match: ["{x}.clash_id", "{x}.url"] },
  {
    name: "witness", key: ["id"], fks: { clash_id: "clashes" }, flipsWith: "clash_id", match: ["{x}.clash_id", "{x}.model"],
    override: { picked_side: "CASE WHEN COALESCE(j_clash_id.flipped, FALSE) THEN CASE raw.picked_side WHEN 'a' THEN 'b' WHEN 'b' THEN 'a' ELSE raw.picked_side END ELSE raw.picked_side END" },
  },
  { name: "scans", key: ["id"], batch: true, fks: { site_id: "sites" }, match: ["{x}.site_id", "{x}.kind", "{x}.started"] },
  { name: "runs", key: ["id"], batch: true, fks: { site_id: "sites" }, match: ["{x}.site_id", "{x}.stage", "{x}.started"] },
  { name: "model_cache", key: ["page_sha", "snippet_hash", "model"] },
  {
    name: "model_calls", key: ["id"], batch: true, fks: { run_id: "runs", page_id: "pages" }, soft: ["run_id", "page_id"],
    match: ["{x}.run_id", "{x}.model", "{x}.purpose", "{x}.at", "{x}.tokens_in", "{x}.tokens_out"],
  },
  { name: "featured", key: ["slot"], fks: { fact_id: "facts" } },
];

const spec = (name: string): TableSpec => {
  const t = TABLES.find((x) => x.name === name);
  if (!t) throw new TransferError(400, `unknown table ${name}`);
  return t;
};

/** The most rows one import request may carry, and the most bytes (the function body limit is 6 MB). */
export const MAX_ROWS_PER_REQUEST = 1000;
export const MAX_BODY_BYTES = 5_000_000;

export class TransferError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

/** A query built at run time. Table and column names come from the TABLES list and the catalogue, never from a request; values go in as $1, $2 and so on. */
const query = async <T>(db: Db, text: string, values: unknown[] = []): Promise<T[]> => {
  const pieces = text.split(/\$\d+/);
  if (pieces.length - 1 !== values.length) throw new Error("placeholder count does not match values");
  return db.sql<T>(Object.assign([...pieces], { raw: [...pieces] }) as unknown as TemplateStringsArray, ...values) as unknown as Promise<T[]>;
};

export async function columnsOf(db: Db, table: string): Promise<string[]> {
  const rows = await query<{ column_name: string }>(db, "SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1 ORDER BY ordinal_position", [table]);
  return rows.map((r) => r.column_name);
}

export interface Manifest {
  tables: Record<string, number>;
  /** Start time of the newest scan, as an ISO string. */
  newestScan: string | null;
}

export async function manifest(db: Db): Promise<Manifest> {
  const tables: Record<string, number> = {};
  for (const t of TABLES) {
    const [r] = await query<{ n: number }>(db, `SELECT count(*)::int AS n FROM ${t.name}`);
    tables[t.name] = r.n;
  }
  const [s] = await query<{ newest: Date | string | null }>(db, "SELECT max(started) AS newest FROM scans");
  return { tables, newestScan: s?.newest ? new Date(s.newest).toISOString() : null };
}

const orderBy = (t: TableSpec) => t.key.join(", ");

/** One page of a table, every column, as the database would write it in JSON. */
export async function exportRows(db: Db, table: string, offset: number, limit: number): Promise<Record<string, unknown>[]> {
  const t = spec(table);
  const rows = await query<{ j: Record<string, unknown> }>(db, `SELECT to_jsonb(x) AS j FROM (SELECT * FROM ${t.name} ${t.batch ? (t.name === "sites" ? "WHERE import_batch IS NULL AND published_at IS NOT NULL" : "WHERE import_batch IS NULL") : ""} ORDER BY ${orderBy(t)} OFFSET $1 LIMIT $2) x`, [offset, limit]);
  return rows.map((r) => r.j);
}

export interface ImportRequest {
  /** Names the database the rows come from; the map from its ids to this database's ids is kept under this name. */
  source?: string;
  /** True on the first request of a copy: forgets what an earlier copy from this source mapped. */
  fresh?: boolean;
  /** True on the last request of a copy: the sites it brought in are published, in one statement. */
  publish?: boolean;
  /** Where the copy has got to (table and row to send next); kept on the batch so a copy can be resumed from any machine. */
  progress?: Record<string, unknown>;
  tables: Record<string, Record<string, unknown>[]>;
}

export interface ImportResult {
  inserted: Record<string, number>;
  /** Rows the target already had (by what they are) and were left as they are. */
  existing: Record<string, number>;
  /** Rows left out because the target has a newer version of their page. */
  skipped: Record<string, number>;
  /** The batch this request belongs to, so a script can tell its own copy from another. */
  batch?: number;
}

/** The part of a statement that reads the request's rows and swaps every source id for this database's id. $1 is the source name, $2 the rows. */
function mappedRows(t: TableSpec, cols: string[], batchId: number | null): { cte: string; joins: string; select: string } {
  const fks = Object.entries(t.fks ?? {});
  const joins = fks.map(([c, parent]) => `LEFT JOIN import_map j_${c} ON j_${c}.source = cfg.source AND j_${c}.tbl = '${parent}' AND j_${c}.source_id = raw."${c}"`).join(" ");
  const [lo, hi] = t.ordered ?? [];
  const select = cols.filter((c) => c !== "id").map((c) => {
    if (c === lo) return `LEAST(j_${lo}.target_id, j_${hi}.target_id) AS "${c}"`;
    if (c === hi) return `GREATEST(j_${lo}.target_id, j_${hi}.target_id) AS "${c}"`;
    if (c === "import_batch" && t.batch) return `${batchId === null ? "NULL" : String(Math.trunc(batchId))}::int AS "${c}"`;
    if (t.override?.[c]) return `${t.override[c]} AS "${c}"`;
    return t.fks?.[c] ? `j_${c}.target_id AS "${c}"` : `raw."${c}"`;
  }).join(", ");
  const hasId = cols.includes("id");
  // A page the target already has, with another hash: the target's version is kept when it is at least as new, so the copy's
  // facts and snippets for it are left out; a newer copy is staged and replaces the page's row when the batch is published.
  const pageClash = (cmp: string) => `EXISTS (SELECT 1 FROM pages tp WHERE tp.site_id = j_site_id.target_id AND tp.url = raw.url AND tp.sha256 IS DISTINCT FROM raw.sha256 AND COALESCE(tp.fetched_at, '-infinity'::timestamptz) ${cmp} COALESCE(raw.fetched_at, '-infinity'::timestamptz))`;
  const skipped = t.name === "pages" ? pageClash(">=") : fks.length ? fks.map(([c]) => `COALESCE(j_${c}.skipped, FALSE)`).join(" OR ") : "FALSE";
  const swap = t.name === "pages" ? pageClash("<") : "FALSE";
  const flipped = t.ordered ? `(j_${lo}.target_id > j_${hi}.target_id)` : t.flipsWith ? `COALESCE(j_${t.flipsWith}.flipped, FALSE)` : "FALSE";
  return {
    joins,
    select,
    cte: `cfg AS (SELECT $1::text AS source), mapped AS (SELECT ${hasId ? "raw.id" : "NULL::int"} AS src_id, ${flipped} AS src_flipped, (${skipped}) AS src_skipped, (${swap}) AS src_swap, ${select} FROM jsonb_populate_recordset(NULL::${t.name}, $2::jsonb) raw CROSS JOIN cfg ${joins})`,
  };
}

const sameRow = (t: TableSpec, a: string, b: string) => (t.match ?? []).map((e) => `${e.split("{x}").join(a)} IS NOT DISTINCT FROM ${e.split("{x}").join(b)}`).join(" AND ");

/** A batch with no request for this long no longer holds its sites, and a new copy may take them. */
const STALE_MINUTES = 30;

export interface BatchRow {
  id: number;
  source: string;
  created_at: string;
  last_seen: string;
  state: "open" | "stale" | "published" | "abandoned";
  rows: number;
  /** The sites the copy brought in or holds. */
  sites: string[];
  /** Where the copy has got to, as the script sent it. */
  progress: Record<string, unknown> | null;
}

/** Every batch, newest first, with the state it is in and how many rows it still holds back. */
export async function listBatches(db: Db): Promise<BatchRow[]> {
  return query<BatchRow>(db, `
    SELECT b.id, b.source, b.created_at::text, b.last_seen::text, b.progress,
           CASE WHEN b.published_at IS NOT NULL THEN 'published' WHEN b.abandoned_at IS NOT NULL THEN 'abandoned'
                WHEN b.last_seen < NOW() - INTERVAL '${STALE_MINUTES} minutes' THEN 'stale' ELSE 'open' END AS state,
           ((SELECT count(*) FROM pages WHERE import_batch = b.id) + (SELECT count(*) FROM facts WHERE import_batch = b.id)
            + (SELECT count(*) FROM pairs WHERE import_batch = b.id) + (SELECT count(*) FROM clashes WHERE import_batch = b.id)
            + (SELECT count(*) FROM model_calls WHERE import_batch = b.id))::int AS rows,
           COALESCE((SELECT jsonb_agg(d ORDER BY d) FROM (SELECT s.domain AS d FROM sites s WHERE s.import_batch = b.id OR s.id IN (SELECT site_id FROM import_locks WHERE batch_id = b.id)) q), '[]'::jsonb) AS sites
    FROM import_batches b ORDER BY b.id DESC LIMIT 100`);
}

const BATCH_TABLES = TABLES.filter((t) => t.batch).map((t) => t.name);

/** Throws away what an unfinished copy brought in (rows tagged with it) and frees its sites. Rows the target already had are untouched. */
export async function abandonBatch(db: Db, id: number): Promise<boolean> {
  const n = Math.trunc(id);
  const dels = ["clashes", "pairs", "facts", "model_calls", "pages", "scans", "runs"].map((t, i) => `d${i} AS (DELETE FROM ${t} WHERE import_batch = ${n} AND EXISTS (SELECT 1 FROM b))`).join(", ");
  const [r] = await query<{ n: number; source: string | null }>(db, `
    WITH b AS (UPDATE import_batches SET abandoned_at = NOW() WHERE id = ${n} AND published_at IS NULL AND abandoned_at IS NULL RETURNING id, source),
    ${dels},
    s AS (DELETE FROM sites WHERE import_batch = ${n} AND published_at IS NULL AND EXISTS (SELECT 1 FROM b)),
    ds AS (DELETE FROM snippets x USING import_page_swaps sw WHERE sw.batch_id = ${n} AND x.page_id = sw.page_id AND x.page_sha = sw.row->>'sha256'
              AND NOT EXISTS (SELECT 1 FROM pages cp WHERE cp.id = x.page_id AND cp.sha256 = x.page_sha) AND EXISTS (SELECT 1 FROM b)),
    dw AS (DELETE FROM import_page_swaps WHERE batch_id = ${n} AND EXISTS (SELECT 1 FROM b)),
    l AS (DELETE FROM import_locks WHERE batch_id = ${n} AND EXISTS (SELECT 1 FROM b))
    SELECT (SELECT count(*) FROM b)::int AS n, (SELECT source FROM b) AS source`);
  if (r.n === 0) return false;
  await query(db, "DELETE FROM import_map WHERE source = $1", [r.source]);
  return true;
}

/** Shows everything a batch brought in, at once: one statement, so the pages see all of it or none of it. */
async function publishBatch(db: Db, id: number): Promise<void> {
  const n = Math.trunc(id);
  const pageCols = (await columnsOf(db, "pages")).filter((c) => !["id", "site_id", "url", "import_batch"].includes(c));
  const swapCols = pageCols.map((c) => `"${c}" = (sw.r)."${c}"`).join(", ");
  const clear = BATCH_TABLES.filter((t) => t !== "sites").map((t, i) => `u${i} AS (UPDATE ${t} SET import_batch = NULL WHERE import_batch = ${n} AND EXISTS (SELECT 1 FROM b))`).join(", ");
  await query(db, `
    WITH b AS (UPDATE import_batches SET published_at = NOW(), last_seen = NOW() WHERE id = ${n} AND published_at IS NULL AND abandoned_at IS NULL RETURNING id),
    s AS (UPDATE sites SET published_at = COALESCE(published_at, NOW()), import_batch = NULL WHERE import_batch = ${n} AND EXISTS (SELECT 1 FROM b)),
    sw AS (SELECT page_id, jsonb_populate_record(NULL::pages, row) AS r FROM import_page_swaps WHERE batch_id = ${n} AND EXISTS (SELECT 1 FROM b)),
    swp AS (UPDATE pages p SET ${swapCols} FROM sw WHERE p.id = sw.page_id),
    -- A page a public card stands on (the landing card's facts are featured rows) keeps its card through a swap: each featured row
    -- is pointed at the copy's matching fact on the new version; with no match the old fact and its row stay as they are.
    fm AS (
      SELECT DISTINCT ON (ft.slot) ft.slot, nf.id AS new_id
      FROM featured ft JOIN facts o ON o.id = ft.fact_id JOIN sw ON sw.page_id = o.page_id
      JOIN facts nf ON nf.page_id = o.page_id AND nf.page_sha = (sw.r).sha256 AND nf.model = o.model AND nf.quote = o.quote
                   AND nf.attribute = o.attribute AND COALESCE(nf.scope, '') = COALESCE(o.scope, '')
      WHERE o.page_sha IS DISTINCT FROM (sw.r).sha256 ORDER BY ft.slot, nf.id),
    fp AS (UPDATE featured ft SET fact_id = fm.new_id, set_at = NOW() FROM fm WHERE ft.slot = fm.slot),
    swf AS (DELETE FROM facts f USING sw WHERE f.page_id = sw.page_id AND f.page_sha IS DISTINCT FROM (sw.r).sha256
              AND NOT EXISTS (SELECT 1 FROM featured ft WHERE ft.fact_id = f.id)),
    sws AS (DELETE FROM snippets x USING sw WHERE x.page_id = sw.page_id AND x.page_sha IS DISTINCT FROM (sw.r).sha256),
    ${clear},
    l AS (DELETE FROM import_locks WHERE batch_id = ${n} AND EXISTS (SELECT 1 FROM b))
    SELECT count(*)::int AS n FROM b`);
  // The old versions' facts that no featured row stands on any more (those rows were just pointed at the new facts).
  await query(db, `
    DELETE FROM facts f USING pages p
    WHERE p.id = f.page_id AND p.id IN (SELECT page_id FROM import_page_swaps WHERE batch_id = ${n})
      AND f.page_sha IS DISTINCT FROM p.sha256 AND NOT EXISTS (SELECT 1 FROM featured ft WHERE ft.fact_id = f.id)`);
}

/** True when a batch has brought in no row at all. */
async function batchIsEmpty(db: Db, id: number): Promise<boolean> {
  const n = Math.trunc(id);
  const [r] = await query<{ n: number }>(db, `SELECT (${["sites", "pages", "facts", "pairs", "clashes", "scans", "runs", "model_calls"].map((t) => `(SELECT count(*) FROM ${t} WHERE import_batch = ${n})`).join(" + ")} + (SELECT count(*) FROM import_page_swaps WHERE batch_id = ${n}))::int AS n`);
  return r.n === 0;
}

/** The open batch of a source, or a new one. A fresh copy takes over only from a batch that has gone quiet. */
async function batchFor(db: Db, source: string, fresh: boolean): Promise<{ id: number; created: boolean }> {
  const [open] = await query<{ id: number; active: boolean }>(db, `SELECT id, last_seen > NOW() - INTERVAL '${STALE_MINUTES} minutes' AS active FROM import_batches WHERE source = $1 AND published_at IS NULL AND abandoned_at IS NULL ORDER BY id DESC LIMIT 1`, [source]);
  if (open && !fresh) {
    await query(db, "UPDATE import_batches SET last_seen = NOW() WHERE id = $1", [open.id]);
    return { id: open.id, created: false };
  }
  // A batch that holds nothing has nothing to lose, so a new copy takes it over at once.
  if (open && open.active && !(await batchIsEmpty(db, open.id))) throw new TransferError(409, `a copy from ${source} is already running (batch ${open.id}); send its next request without "fresh", or abandon it`);
  if (open) await abandonBatch(db, open.id);
  const [b] = await query<{ id: number }>(db, "INSERT INTO import_batches (source) VALUES ($1) RETURNING id", [source]);
  return { id: b.id, created: true };
}

/** Takes the lock on every site the request mapped, or refuses when another running copy holds one. */
async function lockSites(db: Db, batch: number, source: string): Promise<void> {
  // A copy that has gone quiet for 30 minutes is given up: what it brought in is removed so the new copy starts clean.
  const stale = await query<{ id: number }>(db, `
    SELECT DISTINCT b.id FROM import_locks l JOIN import_batches b ON b.id = l.batch_id
    WHERE l.site_id IN (SELECT target_id FROM import_map WHERE source = $1 AND tbl = 'sites')
      AND b.id <> ${Math.trunc(batch)} AND b.published_at IS NULL AND b.abandoned_at IS NULL AND b.last_seen < NOW() - INTERVAL '${STALE_MINUTES} minutes'`, [source]);
  for (const b of stale) await abandonBatch(db, b.id);
  const [r] = await query<{ wanted: number; got: number }>(db, `
    WITH want AS (SELECT target_id AS site_id FROM import_map WHERE source = $1 AND tbl = 'sites'),
    got AS (
      INSERT INTO import_locks (site_id, batch_id) SELECT site_id, ${Math.trunc(batch)} FROM want
      ON CONFLICT (site_id) DO UPDATE SET batch_id = EXCLUDED.batch_id, since = NOW()
      WHERE import_locks.batch_id = EXCLUDED.batch_id
         OR import_locks.since < NOW() - INTERVAL '${STALE_MINUTES} minutes'
         OR NOT EXISTS (SELECT 1 FROM import_batches b WHERE b.id = import_locks.batch_id AND b.published_at IS NULL AND b.abandoned_at IS NULL AND b.last_seen > NOW() - INTERVAL '${STALE_MINUTES} minutes')
      RETURNING 1)
    SELECT (SELECT count(*) FROM want)::int AS wanted, (SELECT count(*) FROM got)::int AS got`, [source]);
  if (r.got < r.wanted) throw new TransferError(409, "another copy is running into one of these sites; wait for it to be published or abandoned");
}

/**
 * Adds what the target does not have, matching rows by what they are (a site by its domain, a page by its address, a fact
 * by its page, text, attribute, scope and value, a pair by its two facts and so on) and never by id. Rows that point at
 * other rows are placed through the map kept in import_map, so a target with its own rows and ids takes the copy without
 * a clash. A row the target already has is left exactly as it is, including a person's hand check, so running the same
 * copy again changes nothing. Rows that come in are tagged with the copy's batch and stay out of every public page until
 * the last request publishes the batch; rows the target already showed are never hidden. A pair whose two facts swap
 * places to stay in order takes its side-specific columns (which side a fix rewords) with it. The statements run one table
 * at a time, parents first; a request that fails part way can be sent again and finishes the job.
 */
export async function importRows(db: Db, req: ImportRequest): Promise<ImportResult> {
  const source = (req.source ?? "default").slice(0, 200);
  const names = TABLES.map((t) => t.name).filter((n) => (req.tables[n]?.length ?? 0) > 0);
  for (const n of Object.keys(req.tables)) spec(n);
  const total = names.reduce((n, t) => n + req.tables[t].length, 0);
  if (total > MAX_ROWS_PER_REQUEST) throw new TransferError(413, `${total} rows in one request; the most is ${MAX_ROWS_PER_REQUEST}`);
  const result: ImportResult = { inserted: {}, existing: {}, skipped: {} };
  let batch: number | null = null;
  let created = false;
  try {
    if (names.length > 0 || req.fresh) {
      const b = await batchFor(db, source, req.fresh === true);
      batch = b.id;
      created = b.created;
    }
    else {
      const [open] = await query<{ id: number }>(db, "SELECT id FROM import_batches WHERE source = $1 AND published_at IS NULL AND abandoned_at IS NULL ORDER BY id DESC LIMIT 1", [source]);
      batch = open?.id ?? null;
      if (batch !== null) await query(db, "UPDATE import_batches SET last_seen = NOW() WHERE id = $1", [batch]);
    }
    if (batch !== null) await query(db, "UPDATE import_locks SET since = NOW() WHERE batch_id = $1", [batch]);
    if (req.fresh) await query(db, "DELETE FROM import_map WHERE source = $1", [source]);
    for (const name of names) {
      const t = spec(name);
      // A landing read belongs to the deployment that made it; the target does its own.
      const rows = name === "runs" ? req.tables[name].filter((r) => r.stage !== "landing") : req.tables[name];
      if (rows.length === 0) continue;
      const cols = await columnsOf(db, name);
      const m = mappedRows(t, cols, batch);
      const json = JSON.stringify(rows);
      const strict = Object.keys(t.fks ?? {}).filter((c) => !t.soft?.includes(c));
      if (strict.length) {
        const where = strict.map((c) => `(raw."${c}" IS NOT NULL AND j_${c}.target_id IS NULL)`).join(" OR ");
        const [bad] = await query<{ n: number }>(db, `WITH cfg AS (SELECT $1::text AS source) SELECT count(*)::int AS n FROM jsonb_populate_recordset(NULL::${name}, $2::jsonb) raw CROSS JOIN cfg ${m.joins} WHERE ${where}`, [source, json]);
        if (bad.n > 0) throw new TransferError(422, `${bad.n} rows in ${name} point at a row that was not copied before them; nothing in ${name} was copied`);
      }
      const list = cols.filter((c) => c !== "id").map((c) => `"${c}"`).join(", ");
      // A check this source already brought is not brought again, even when the target has moved it to a newer key since.
      const seen = name === "hand_checks" ? " AND NOT EXISTS (SELECT 1 FROM imported_checks ic WHERE ic.source = (SELECT source FROM cfg) AND ic.site_id = mapped.site_id AND ic.pair_key = mapped.pair_key)" : "";
      const fresh = `WHERE NOT mapped.src_skipped${seen}${t.match ? ` AND NOT EXISTS (SELECT 1 FROM ${name} t WHERE ${sameRow(t, "t", "mapped")})` : ""}`;
      const conflict = t.key.join() === "id" ? "ON CONFLICT DO NOTHING" : `ON CONFLICT (${t.key.join(", ")}) DO NOTHING`;
      const [ins] = await query<{ n: number }>(
        db,
        `WITH ${m.cte}, ins AS (INSERT INTO ${name} (${list}) SELECT ${cols.filter((c) => c !== "id").map((c) => `mapped."${c}"`).join(", ")} FROM mapped ${fresh} ORDER BY mapped.src_id ${conflict} RETURNING 1) SELECT count(*)::int AS n FROM ins`,
        [source, json],
      );
      const [sk] = await query<{ n: number }>(db, `WITH ${m.cte} SELECT count(*)::int AS n FROM mapped WHERE src_skipped`, [source, json]);
      if (name === "hand_checks") {
        await query(db, `WITH ${m.cte} INSERT INTO imported_checks (source, site_id, pair_key) SELECT (SELECT source FROM cfg), mapped.site_id, mapped.pair_key FROM mapped ON CONFLICT DO NOTHING`, [source, json]);
      }
      result.inserted[name] = ins.n;
      result.skipped[name] = sk.n;
      result.existing[name] = rows.length - ins.n - sk.n;
      if (cols.includes("id") && t.match) {
        await query(
          db,
          `WITH ${m.cte} INSERT INTO import_map (source, tbl, source_id, target_id, flipped, skipped)
           SELECT DISTINCT ON (mapped.src_id) cfg.source, '${name}', mapped.src_id, t.id, mapped.src_flipped, mapped.src_skipped FROM mapped CROSS JOIN cfg JOIN ${name} t ON ${sameRow(t, "t", "mapped")}
           ORDER BY mapped.src_id, t.id ON CONFLICT (source, tbl, source_id) DO UPDATE SET target_id = EXCLUDED.target_id, flipped = EXCLUDED.flipped, skipped = EXCLUDED.skipped`,
          [source, json],
        );
        // Rows left out (their page is newer in the target) are remembered, so the rows that point at them are left out too.
        if (name !== "pages") {
          await query(
            db,
            `WITH ${m.cte} INSERT INTO import_map (source, tbl, source_id, target_id, flipped, skipped)
             SELECT cfg.source, '${name}', mapped.src_id, 0, FALSE, TRUE FROM mapped CROSS JOIN cfg WHERE mapped.src_skipped
             ON CONFLICT (source, tbl, source_id) DO UPDATE SET target_id = 0, skipped = TRUE`,
            [source, json],
          );
        }
      }
      if (name === "pages" && batch !== null) {
        await query(
          db,
          `WITH ${m.cte} INSERT INTO import_page_swaps (batch_id, page_id, row)
           SELECT ${Math.trunc(batch)}, tp.id, to_jsonb(mapped) - 'src_id' - 'src_flipped' - 'src_skipped' - 'src_swap'
           FROM mapped JOIN pages tp ON tp.site_id = mapped.site_id AND tp.url = mapped.url WHERE mapped.src_swap
           ON CONFLICT (batch_id, page_id) DO UPDATE SET row = EXCLUDED.row`,
          [source, json],
        );
      }
      if (name === "sites" && batch !== null) await lockSites(db, batch, source);
    }
    if (req.publish && batch !== null) await publishBatch(db, batch);
    else if (req.progress && batch !== null) await query(db, "UPDATE import_batches SET progress = $1::jsonb WHERE id = $2", [JSON.stringify(req.progress), batch]);
  } catch (e) {
    // A copy that was refused before it held anything leaves nothing behind.
    // A request that fails while its batch holds nothing leaves no batch and no lock behind, so a clean rerun is never blocked.
    if (batch !== null && created && (await batchIsEmpty(db, batch))) await abandonBatch(db, batch).catch(() => undefined);
    if (e instanceof TransferError) throw e;
    throw new TransferError(422, `the import was refused by the database: ${e instanceof Error ? e.message : String(e)}`);
  }
  // An export from before checks had their own table carries them on the clash rows only. A check the target already
  // holds stays, and is put back on a clash that arrived without it.
  if (names.includes("facts")) await backfillValuePositions(db);
  if (names.includes("clashes") || names.includes("hand_checks")) {
    await rekeyHandChecks(db);
    await backfillHandChecks(db);
    await reapplyHandChecks(db);
  }
  if (batch !== null) result.batch = batch;
  return result;
}
