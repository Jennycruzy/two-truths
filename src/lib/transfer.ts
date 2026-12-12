// Moving an edition between two databases: the engine tables out as JSON, and back in with ids kept.
// Visitor data (plays, flags) and the daily budget are not part of an edition and are never moved.
import type { Db } from "./db.ts";
import { backfillHandChecks } from "./store.ts";

export interface TableSpec {
  name: string;
  /** Columns that identify a row; the import upserts on them. */
  key: string[];
  /** What the row is, apart from its id: a row with this id in the target must be the same thing as the one in the export. */
  natural?: string[];
}

/** Parents before children, so every foreign key points at a row that is already there. */
export const TABLES: TableSpec[] = [
  { name: "sites", key: ["id"], natural: ["domain"] },
  { name: "hand_checks", key: ["id"], natural: ["site_id", "pair_key"] },
  { name: "pages", key: ["id"], natural: ["site_id", "url"] },
  { name: "snippets", key: ["id"], natural: ["page_id", "idx"] },
  { name: "facts", key: ["id"], natural: ["page_id", "page_sha", "model", "quote", "attribute", "COALESCE({t}.scope, '')", "COALESCE({t}.value_text, '')"] },
  { name: "pairs", key: ["id"], natural: ["fact_a", "fact_b"] },
  { name: "votes", key: ["id"], natural: ["pair_id", "model"] },
  { name: "clashes", key: ["id"], natural: ["pair_id"] },
  { name: "fixes", key: ["id"], natural: ["clash_id", "url"] },
  { name: "witness", key: ["id"], natural: ["clash_id", "model"] },
  { name: "scans", key: ["id"], natural: ["site_id", "kind", "started"] },
  { name: "runs", key: ["id"], natural: ["stage", "started"] },
  { name: "model_cache", key: ["page_sha", "snippet_hash", "model"] },
  { name: "model_calls", key: ["id"], natural: ["model", "purpose", "at"] },
  { name: "featured", key: ["slot"] },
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
  /** The newest scan start in the whole export, not only in this request. */
  newestScan: string | null;
  tables: Record<string, Record<string, unknown>[]>;
}

export interface ImportResult {
  inserted: Record<string, number>;
  updated: Record<string, number>;
}

/**
 * Upserts the given rows, parents first, in one statement, so a failure leaves nothing half done. A row whose columns
 * all match what is stored is not touched, so a second run changes nothing. Refuses when the target already holds a
 * scan newer than the export, or when an id in the target belongs to a different site or page.
 */
export async function importRows(db: Db, req: ImportRequest): Promise<ImportResult> {
  const names = TABLES.map((t) => t.name).filter((n) => (req.tables[n]?.length ?? 0) > 0);
  for (const n of Object.keys(req.tables)) spec(n);
  if (names.length === 0) return { inserted: {}, updated: {} };
  const total = names.reduce((n, t) => n + req.tables[t].length, 0);
  if (total > MAX_ROWS_PER_REQUEST) throw new TransferError(413, `${total} rows in one request; the most is ${MAX_ROWS_PER_REQUEST}`);

  const [s] = await query<{ newest: Date | string | null }>(db, "SELECT max(started) AS newest FROM scans");
  if (s?.newest && (!req.newestScan || new Date(s.newest).getTime() > new Date(req.newestScan).getTime())) {
    throw new TransferError(409, `the target holds a scan from ${new Date(s.newest).toISOString()}, newer than this export`);
  }
  // Every table: a row in the target with the same id as a row in the export must be the same thing, or the upsert
  // would overwrite a row that belongs to the target.
  for (const name of names) {
    const t = spec(name);
    if (!t.natural) continue;
    const expr = (alias: string) => t.natural!.map((c) => (c.includes("{t}") ? c.split("{t}").join(alias) : `${alias}.${c}`)).join(", ");
    const [clash] = await query<{ n: number }>(
      db,
      `SELECT count(*)::int AS n FROM ${name} t JOIN jsonb_populate_recordset(NULL::${name}, $1::jsonb) x ON x.id = t.id WHERE ROW(${expr("t")}) IS DISTINCT FROM ROW(${expr("x")})`,
      [JSON.stringify(req.tables[name])],
    );
    if (clash.n > 0) throw new TransferError(409, `${clash.n} rows in ${name} in the target use an id that belongs to a different row in the export, so nothing was copied`);
  }

  const params: string[] = [];
  const ctes: string[] = [];
  const out: string[] = [];
  for (const [i, name] of names.entries()) {
    const t = spec(name);
    const cols = await columnsOf(db, name);
    const list = cols.map((c) => `"${c}"`).join(", ");
    const set = cols.filter((c) => !t.key.includes(c)).map((c) => `"${c}" = EXCLUDED."${c}"`).join(", ");
    params.push(JSON.stringify(req.tables[name]));
    const conflict = set.length ? `DO UPDATE SET ${set} WHERE (${name}.*) IS DISTINCT FROM (EXCLUDED.*)` : "DO NOTHING";
    ctes.push(`w${i} AS (INSERT INTO ${name} (${list}) SELECT ${list} FROM jsonb_populate_recordset(NULL::${name}, $${i + 1}::jsonb) ON CONFLICT (${t.key.join(", ")}) ${conflict} RETURNING (xmax = 0) AS ins)`);
    out.push(`(SELECT count(*) FILTER (WHERE ins)::int FROM w${i}) AS i${i}, (SELECT count(*) FILTER (WHERE NOT ins)::int FROM w${i}) AS u${i}`);
  }
  let row: Record<string, number>;
  try {
    [row] = await query<Record<string, number>>(db, `WITH ${ctes.join(", ")} SELECT ${out.join(", ")}`, params);
  } catch (e) {
    throw new TransferError(422, `the import was refused by the database and nothing was changed: ${e instanceof Error ? e.message : String(e)}`);
  }
  const result: ImportResult = { inserted: {}, updated: {} };
  names.forEach((name, i) => {
    result.inserted[name] = row[`i${i}`] ?? 0;
    result.updated[name] = row[`u${i}`] ?? 0;
  });
  // New rows were inserted with their own ids, so the counters must move past them.
  for (const name of names) {
    if (spec(name).key.join() !== "id") continue;
    await query(db, `SELECT setval(pg_get_serial_sequence('${name}', 'id'), GREATEST((SELECT max(id) FROM ${name}), 1))`);
  }
  // An export from before checks had their own table carries them on the clash rows only.
  if (names.includes("clashes")) await backfillHandChecks(db);
  return result;
}
