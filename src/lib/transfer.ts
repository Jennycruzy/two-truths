// Moving an edition between two databases: the engine tables out as JSON, and back in by what each row is, never by id.
// Visitor data (plays, flags) and the daily budget are not part of an edition and are never moved.
import type { Db } from "./db.ts";
import { backfillHandChecks, reapplyHandChecks } from "./store.ts";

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
  /** What the row is, apart from its id. A row with the same answer already in the target is the same row and is left alone. {x} stands for the table alias. */
  match?: string[];
}

/** Parents before children, so every row points at a row that is already there. */
export const TABLES: TableSpec[] = [
  { name: "sites", key: ["id"], override: { published_at: "NULL::timestamptz", copying_since: "NULL::timestamptz" }, match: ["{x}.domain"] },
  { name: "hand_checks", key: ["id"], fks: { site_id: "sites" }, match: ["{x}.site_id", "{x}.pair_key"] },
  { name: "hand_check_conflicts", key: ["id"], fks: { site_id: "sites" }, match: ["{x}.site_id", "{x}.pair_key", "{x}.kind", "{x}.old_key"] },
  { name: "pages", key: ["id"], fks: { site_id: "sites" }, match: ["{x}.site_id", "{x}.url"] },
  { name: "snippets", key: ["id"], fks: { page_id: "pages" }, match: ["{x}.page_id", "{x}.idx"] },
  {
    name: "facts", key: ["id"], fks: { page_id: "pages" },
    match: ["{x}.page_sha", "{x}.model", "{x}.quote", "{x}.attribute", "COALESCE({x}.scope, '')", "COALESCE({x}.value_text, '')"],
  },
  { name: "pairs", key: ["id"], fks: { fact_a: "facts", fact_b: "facts", site_id: "sites" }, ordered: ["fact_a", "fact_b"], match: ["{x}.fact_a", "{x}.fact_b"] },
  { name: "votes", key: ["id"], fks: { pair_id: "pairs" }, match: ["{x}.pair_id", "{x}.model"] },
  { name: "clashes", key: ["id"], fks: { pair_id: "pairs" }, match: ["{x}.pair_id"] },
  { name: "fixes", key: ["id"], fks: { clash_id: "clashes" }, match: ["{x}.clash_id", "{x}.url"] },
  { name: "witness", key: ["id"], fks: { clash_id: "clashes" }, match: ["{x}.clash_id", "{x}.model"] },
  { name: "scans", key: ["id"], fks: { site_id: "sites" }, match: ["{x}.site_id", "{x}.kind", "{x}.started"] },
  { name: "runs", key: ["id"], fks: { site_id: "sites" }, match: ["{x}.site_id", "{x}.stage", "{x}.started"] },
  { name: "model_cache", key: ["page_sha", "snippet_hash", "model"] },
  {
    name: "model_calls", key: ["id"], fks: { run_id: "runs", page_id: "pages" }, soft: ["run_id", "page_id"],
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
  const rows = await query<{ j: Record<string, unknown> }>(db, `SELECT to_jsonb(x) AS j FROM (SELECT * FROM ${t.name} ORDER BY ${orderBy(t)} OFFSET $1 LIMIT $2) x`, [offset, limit]);
  return rows.map((r) => r.j);
}

export interface ImportRequest {
  /** Names the database the rows come from; the map from its ids to this database's ids is kept under this name. */
  source?: string;
  /** True on the first request of a copy: forgets what an earlier copy from this source mapped. */
  fresh?: boolean;
  /** True on the last request of a copy: the sites it brought in are published, in one statement. */
  publish?: boolean;
  tables: Record<string, Record<string, unknown>[]>;
}

export interface ImportResult {
  inserted: Record<string, number>;
  /** Rows the target already had (by what they are) and were left as they are. */
  existing: Record<string, number>;
}

/** The part of a statement that reads the request's rows and swaps every source id for this database's id. $1 is the source name, $2 the rows. */
function mappedRows(t: TableSpec, cols: string[]): { cte: string; joins: string; select: string } {
  const fks = Object.entries(t.fks ?? {});
  const joins = fks.map(([c, parent]) => `LEFT JOIN import_map j_${c} ON j_${c}.source = cfg.source AND j_${c}.tbl = '${parent}' AND j_${c}.source_id = raw."${c}"`).join(" ");
  const [lo, hi] = t.ordered ?? [];
  const select = cols.filter((c) => c !== "id").map((c) => {
    if (c === lo) return `LEAST(j_${lo}.target_id, j_${hi}.target_id) AS "${c}"`;
    if (c === hi) return `GREATEST(j_${lo}.target_id, j_${hi}.target_id) AS "${c}"`;
    if (t.override?.[c]) return `${t.override[c]} AS "${c}"`;
    return t.fks?.[c] ? `j_${c}.target_id AS "${c}"` : `raw."${c}"`;
  }).join(", ");
  const hasId = cols.includes("id");
  return {
    joins,
    select,
    cte: `cfg AS (SELECT $1::text AS source), mapped AS (SELECT ${hasId ? "raw.id" : "NULL::int"} AS src_id, ${select} FROM jsonb_populate_recordset(NULL::${t.name}, $2::jsonb) raw CROSS JOIN cfg ${joins})`,
  };
}

const sameRow = (t: TableSpec, a: string, b: string) => (t.match ?? []).map((e) => `${e.split("{x}").join(a)} IS NOT DISTINCT FROM ${e.split("{x}").join(b)}`).join(" AND ");

/**
 * Adds what the target does not have, matching rows by what they are (a site by its domain, a page by its address, a fact
 * by its page, text, attribute, scope and value, a pair by its two facts and so on) and never by id. Rows that point at
 * other rows are placed through the map kept in import_map, so a target with its own rows and ids takes the copy without
 * a clash. A row the target already has is left exactly as it is, including a person's hand check, so running the same
 * copy again changes nothing. The statements run one table at a time, parents first; a request that fails part way can be
 * sent again and finishes the job.
 */
export async function importRows(db: Db, req: ImportRequest): Promise<ImportResult> {
  const source = (req.source ?? "default").slice(0, 200);
  const names = TABLES.map((t) => t.name).filter((n) => (req.tables[n]?.length ?? 0) > 0);
  for (const n of Object.keys(req.tables)) spec(n);
  const total = names.reduce((n, t) => n + req.tables[t].length, 0);
  if (total > MAX_ROWS_PER_REQUEST) throw new TransferError(413, `${total} rows in one request; the most is ${MAX_ROWS_PER_REQUEST}`);
  if (req.fresh) await query(db, "DELETE FROM import_map WHERE source = $1", [source]);
  const result: ImportResult = { inserted: {}, existing: {} };
  try {
    for (const name of names) {
      const t = spec(name);
      // A landing read belongs to the deployment that made it; the target does its own.
      const rows = name === "runs" ? req.tables[name].filter((r) => r.stage !== "landing") : req.tables[name];
      if (rows.length === 0) continue;
      const cols = await columnsOf(db, name);
      const m = mappedRows(t, cols);
      const json = JSON.stringify(rows);
      const strict = Object.keys(t.fks ?? {}).filter((c) => !t.soft?.includes(c));
      if (strict.length) {
        const where = strict.map((c) => `(raw."${c}" IS NOT NULL AND j_${c}.target_id IS NULL)`).join(" OR ");
        const [bad] = await query<{ n: number }>(db, `WITH cfg AS (SELECT $1::text AS source) SELECT count(*)::int AS n FROM jsonb_populate_recordset(NULL::${name}, $2::jsonb) raw CROSS JOIN cfg ${m.joins} WHERE ${where}`, [source, json]);
        if (bad.n > 0) throw new TransferError(422, `${bad.n} rows in ${name} point at a row that was not copied before them; nothing in ${name} was copied`);
      }
      const list = cols.filter((c) => c !== "id").map((c) => `"${c}"`).join(", ");
      const fresh = t.match ? `WHERE NOT EXISTS (SELECT 1 FROM ${name} t WHERE ${sameRow(t, "t", "mapped")})` : "";
      const conflict = t.key.join() === "id" ? "ON CONFLICT DO NOTHING" : `ON CONFLICT (${t.key.join(", ")}) DO NOTHING`;
      const [ins] = await query<{ n: number }>(
        db,
        `WITH ${m.cte}, ins AS (INSERT INTO ${name} (${list}) SELECT ${cols.filter((c) => c !== "id").map((c) => `mapped."${c}"`).join(", ")} FROM mapped ${fresh} ORDER BY mapped.src_id ${conflict} RETURNING 1) SELECT count(*)::int AS n FROM ins`,
        [source, json],
      );
      result.inserted[name] = ins.n;
      result.existing[name] = rows.length - ins.n;
      if (cols.includes("id") && t.match) {
        await query(
          db,
          `WITH ${m.cte} INSERT INTO import_map (source, tbl, source_id, target_id)
           SELECT DISTINCT ON (mapped.src_id) cfg.source, '${name}', mapped.src_id, t.id FROM mapped CROSS JOIN cfg JOIN ${name} t ON ${sameRow(t, "t", "mapped")}
           ORDER BY mapped.src_id, t.id ON CONFLICT (source, tbl, source_id) DO UPDATE SET target_id = EXCLUDED.target_id`,
          [source, json],
        );
      }
    }
    // A site that was already showing is hidden while rows are added to it, so a half-finished copy shows nothing new.
    if (names.includes("sites")) {
      await query(db, `UPDATE sites SET copying_since = NOW() WHERE copying_since IS NULL AND published_at IS NOT NULL AND id IN (SELECT target_id FROM import_map WHERE source = $1 AND tbl = 'sites')`, [source]);
    }
    if (req.publish) {
      await query(db, `UPDATE sites SET published_at = COALESCE(published_at, NOW()), copying_since = NULL WHERE id IN (SELECT target_id FROM import_map WHERE source = $1 AND tbl = 'sites')`, [source]);
    }
  } catch (e) {
    if (e instanceof TransferError) throw e;
    throw new TransferError(422, `the import was refused by the database: ${e instanceof Error ? e.message : String(e)}`);
  }
  // An export from before checks had their own table carries them on the clash rows only. A check the target already
  // holds stays, and is put back on a clash that arrived without it.
  if (names.includes("clashes") || names.includes("hand_checks")) {
    await backfillHandChecks(db);
    await reapplyHandChecks(db);
  }
  return result;
}
