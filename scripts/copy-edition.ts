// Copies the engine tables from one deployment's database to another's: crawl, facts, pairs, votes, clashes, hand
// checks, model cache, scans and landing rows. Plays, flags and the daily budget stay where they are.
//
//   FROM_TOKEN=... TO_TOKEN=... node scripts/copy-edition.ts --from https://<source> --to https://<target>
//   add --dry-run to print the row counts on both sides and stop.
//   add --resume to continue a copy that stopped part way, from the last request the target accepted.
//
// Each token is the PROBE_TOKEN of that deployment (when both are the same value, PROBE_TOKEN alone is enough).
// Rows are matched by what they are (a site by its domain, a page by its address, a fact by its text and so on), never by id,
// so a target that has its own rows takes the copy without a clash. Rows the target already has, including a person's hand
// check, are left as they are; so running the copy twice changes nothing the second time. The target takes the rows table by
// table, parents first. A request that fails part way can be sent again with --resume and finishes the job.
import { readFileSync, writeFileSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
const arg = (n: string) => {
  const i = args.indexOf(n);
  return i >= 0 ? args[i + 1] : undefined;
};
const from = arg("--from")?.replace(/\/$/, "");
const to = arg("--to")?.replace(/\/$/, "");
const fromToken = process.env.FROM_TOKEN ?? process.env.PROBE_TOKEN;
const toToken = process.env.TO_TOKEN ?? process.env.PROBE_TOKEN;
if (!from || !to || !fromToken || !toToken) {
  console.error("Usage: FROM_TOKEN=... TO_TOKEN=... node scripts/copy-edition.ts --from <url> --to <url> [--dry-run] [--resume]");
  process.exit(1);
}
if (from === to) {
  console.error("The source and the target are the same address.");
  process.exit(1);
}

type Manifest = { ok: boolean; order: string[]; tables: Record<string, number>; newestScan: string | null };
type Row = Record<string, unknown>;

async function call(url: string, token: string, init: RequestInit = {}) {
  const res = await fetch(url, { ...init, headers: { "x-probe-token": token, "content-type": "application/json" } });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new Error(`${init.method ?? "GET"} ${url.replace(/\?.*/, "")} answered ${res.status}: ${String(body.error ?? "")}`);
  return body;
}
const counts = async (base: string, token: string) => (await call(`${base}/api/engine/export`, token)) as unknown as Manifest;

function show(label: string, m: Manifest) {
  console.log(`\n${label}  (newest scan ${m.newestScan ?? "none"})`);
  for (const t of m.order) console.log(`  ${t.padEnd(14)} ${String(m.tables[t]).padStart(7)}`);
}

// Where the last accepted request ended, kept between runs so --resume can continue from there.
const stateFile = join(tmpdir(), `copy-edition-${createHash("sha256").update(`${from}|${to}`).digest("hex").slice(0, 12)}.json`);
type Progress = { table: string; offset: number; newestScan: string | null };
const readProgress = (): Progress | null => {
  try {
    return JSON.parse(readFileSync(stateFile, "utf8")) as Progress;
  } catch {
    return null;
  }
};

const sourceBefore = await counts(from, fromToken);
const targetBefore = await counts(to, toToken);
show(`Source ${from}`, sourceBefore);
show(`Target ${to} before`, targetBefore);
if (args.includes("--dry-run")) process.exit(0);

let start: Progress = { table: sourceBefore.order[0], offset: 0, newestScan: sourceBefore.newestScan };
if (args.includes("--resume")) {
  const saved = readProgress();
  if (!saved) console.log("\nNo earlier copy to resume; starting from the first table.");
  else if (saved.newestScan !== sourceBefore.newestScan) {
    console.error("\nThe source has changed since the earlier copy stopped (a newer scan), so it cannot be resumed. Run without --resume.");
    process.exit(1);
  } else {
    start = saved;
    console.log(`\nResuming at ${saved.table}, row ${saved.offset}.`);
  }
} else {
  rmSync(stateFile, { force: true });
}

const PAGE = 200;
const MAX_BYTES = 3_000_000;
const MAX_ROWS = Number(process.env.COPY_MAX_ROWS ?? 800);
let batch: Record<string, Row[]> = {};
let bytes = 0;
let rowsInBatch = 0;
let endsAt: Progress | null = null;
const sent: Record<string, { inserted: number; existing: number }> = {};
let firstRequest = !args.includes("--resume") || readProgress() === null;

async function flush(last = false) {
  if (rowsInBatch === 0 && !last) return;
  const r = (await call(`${to}/api/engine/import`, toToken, { method: "POST", body: JSON.stringify({ source: from, fresh: firstRequest, publish: last, tables: batch }) })) as unknown as {
    inserted: Record<string, number>;
    existing: Record<string, number>;
  };
  firstRequest = false;
  for (const t of Object.keys(r.inserted)) {
    sent[t] ??= { inserted: 0, existing: 0 };
    sent[t].inserted += r.inserted[t];
    sent[t].existing += r.existing[t];
  }
  if (endsAt) writeFileSync(stateFile, JSON.stringify(endsAt));
  batch = {};
  bytes = 0;
  rowsInBatch = 0;
}

async function copy() {
  const tables = sourceBefore.order.slice(sourceBefore.order.indexOf(start.table));
  for (const [i, table] of tables.entries()) {
    for (let offset = i === 0 ? start.offset : 0; offset < sourceBefore.tables[table]; offset += PAGE) {
      const page = (await call(`${from}/api/engine/export?table=${table}&offset=${offset}&limit=${PAGE}`, fromToken)) as unknown as { rows: Row[] };
      const size = Buffer.byteLength(JSON.stringify(page.rows));
      if (rowsInBatch > 0 && (bytes + size > MAX_BYTES || rowsInBatch + page.rows.length > MAX_ROWS)) await flush();
      (batch[table] ??= []).push(...page.rows);
      bytes += size;
      rowsInBatch += page.rows.length;
      // The next position once this page is in: the same table, or the first row of the next one.
      const next = offset + PAGE < sourceBefore.tables[table] ? { table, offset: offset + PAGE } : { table: tables[i + 1] ?? table, offset: 0 };
      endsAt = { ...next, newestScan: sourceBefore.newestScan };
    }
  }
  // The last request also publishes the sites the copy brought in; until it succeeds the public pages show none of them.
  await flush(true);
}

try {
  await copy();
} catch (e) {
  const done = readProgress();
  console.error(`\nThe copy stopped: ${e instanceof Error ? e.message : String(e)}`);
  console.error("The target holds every table the copy had finished; the table it stopped in may be partly copied, and sending it again adds only what is missing.");
  try {
    show(`Target ${to} now`, await counts(to, toToken));
  } catch {
    console.error("The target could not be read to show its counts.");
  }
  console.error(done ? `\nThe last request the target accepted ended before ${done.table}, row ${done.offset}. Run the same command with --resume to continue.` : "\nNo request was accepted. Fix the cause and run the same command again.");
  process.exit(3);
}
rmSync(stateFile, { force: true });

const targetAfter = await counts(to, toToken);
show(`Target ${to} after`, targetAfter);
console.log("\nRows written (new / already in the target):");
for (const t of sourceBefore.order) console.log(`  ${t.padEnd(14)} ${String(sent[t]?.inserted ?? 0).padStart(7)} new  ${String(sent[t]?.existing ?? 0).padStart(5)} already there`);
// A target with rows of its own holds at least what it held before plus what was new; a target that holds fewer rows than
// the source is only a problem when none of the shortfall is rows the target already had under the same name.
const short = sourceBefore.order.filter((t) => targetAfter.tables[t] < Math.min(sourceBefore.tables[t], (sent[t]?.inserted ?? 0) + (sent[t]?.existing ?? 0)));
if (short.length) {
  console.error(`\nThe target holds fewer rows than the copy handled in: ${short.join(", ")}`);
  process.exit(2);
}
console.log("\nEvery row of the source is now in the target, either copied or already there.");
