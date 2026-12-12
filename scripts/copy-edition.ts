// Copies the engine tables from one deployment's database to another's: crawl, facts, pairs, votes, clashes, hand
// checks, model cache, scans and landing rows. Plays, flags and the daily budget stay where they are.
//
//   FROM_TOKEN=... TO_TOKEN=... node scripts/copy-edition.ts --from https://<source> --to https://<target>
//   add --dry-run to print the row counts on both sides and stop.
//   add --resume to continue a copy that stopped part way; the target remembers where it got to, so this works from any machine.
//
// Each token is the PROBE_TOKEN of that deployment (when both are the same value, PROBE_TOKEN alone is enough).
// Rows are matched by what they are (a site by its domain, a page by its address, a fact by its text and so on), never by id,
// so a target that has its own rows takes the copy without a clash. Rows the target already has, including a person's hand
// check, are left as they are; so running the copy twice changes nothing the second time. The target takes the rows table by
// table, parents first. A request that fails part way can be sent again with --resume and finishes the job.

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

// Where the copy has got to is kept on the target, on the open batch for this source, so --resume works from any machine.
type Progress = { table: string; offset: number; newestScan: string | null };
type OpenBatch = { id: number; progress: Progress | null };
const openBatch = async (): Promise<OpenBatch | null> => {
  const r = (await call(`${to}/api/engine/import-batches`, toToken)) as unknown as { batches: { id: number; source: string; state: string; progress: Progress | null }[] };
  const b = r.batches.find((x) => x.source === from && (x.state === "open" || x.state === "stale"));
  return b ? { id: b.id, progress: b.progress } : null;
};

const sourceBefore = await counts(from, fromToken);
const targetBefore = await counts(to, toToken);
show(`Source ${from}`, sourceBefore);
show(`Target ${to} before`, targetBefore);
if (args.includes("--dry-run")) process.exit(0);

// The batch this run's copy lives in, taken from the first reply the target accepted (or from the open copy being resumed).
let myBatch: number | null = null;
let start: Progress = { table: sourceBefore.order[0], offset: 0, newestScan: sourceBefore.newestScan };
let resuming = false;
if (args.includes("--resume")) {
  const open = await openBatch();
  const saved = open?.progress ?? null;
  if (!open) console.log("\nThe target has no open copy from this source to resume; starting from the first table.");
  else if (!saved) {
    // The first request failed after it had written rows: the open copy has no place kept yet, so it goes on from the first table.
    resuming = true;
    myBatch = open.id;
    console.log("\nThe open copy on the target has not reported a place yet; resuming from the first table.");
  } else if (saved.newestScan !== sourceBefore.newestScan) {
    console.error(`\nThe source has changed since the earlier copy stopped (a newer scan), so it cannot be resumed. Abandon the open copy (POST ${to}/api/engine/import-batches with {"abandon": ${open!.id}}) and run without --resume.`);
    process.exit(1);
  } else {
    start = saved;
    resuming = true;
    myBatch = open.id;
    console.log(`\nResuming at ${saved.table}, row ${saved.offset}.`);
  }
}

const PAGE = 200;
const MAX_BYTES = 3_000_000;
const MAX_ROWS = Number(process.env.COPY_MAX_ROWS ?? 800);
let batch: Record<string, Row[]> = {};
let bytes = 0;
let rowsInBatch = 0;
let endsAt: Progress | null = null;
const sent: Record<string, { inserted: number; existing: number }> = {};
let firstRequest = !resuming;
let publishing = false;

async function flush(last = false) {
  if (rowsInBatch === 0 && !last) return;
  publishing = last;
  const r = (await call(`${to}/api/engine/import`, toToken, { method: "POST", body: JSON.stringify({ source: from, fresh: firstRequest, publish: last, progress: last ? undefined : endsAt, tables: batch }) })) as unknown as {
    inserted: Record<string, number>;
    existing: Record<string, number>;
    batch?: number;
  };
  firstRequest = false;
  myBatch ??= r.batch ?? null;
  for (const t of Object.keys(r.inserted)) {
    sent[t] ??= { inserted: 0, existing: 0 };
    sent[t].inserted += r.inserted[t];
    sent[t].existing += r.existing[t];
  }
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
  const msg = e instanceof Error ? e.message : String(e);
  // The answer to the publishing request may have been lost after the target published: ask the target before saying anything.
  if (publishing) {
    try {
      const r = (await call(`${to}/api/engine/import-batches`, toToken)) as unknown as { batches: { id: number; source: string; state: string }[] };
      // only the batch this run created counts: an older published copy from the same source says nothing about this one
      const latest = myBatch === null ? undefined : r.batches.find((x) => x.id === myBatch);
      if (latest?.state === "published") {
        console.log(`\nThe last answer did not arrive (${msg}), but the target reports the copy as published (batch ${latest.id}). Nothing more to run.`);
        show(`Target ${to} now`, await counts(to, toToken));
        process.exit(0);
      }
    } catch {
      // the target cannot be asked; the message below says what is known
    }
  }
  console.error(`\nThe copy stopped: ${msg}`);
  if (/answered 409/.test(msg)) {
    let mine: OpenBatch | null = null;
    try {
      mine = await openBatch();
    } catch {
      // the target cannot be asked; the plain text below still tells what to do
    }
    console.error(mine
      ? "\nThe target has an open copy from this source. Run the same command with --resume to continue it."
      : `\nAnother copy holds one of these sites on the target. Wait for it, or abandon it (POST ${to}/api/engine/import-batches with {"abandon": <batch id>}, ids from GET ${to}/api/engine/import-batches), then run the same command again.`);
  process.exit(3);
  }
  console.error("Nothing the copy brought in is shown on the public pages until its last request succeeds.");
  try {
    show(`Target ${to} now`, await counts(to, toToken));
  } catch {
    console.error("The target could not be read to show its counts.");
  }
  // Say what is true on the target now: an open copy can be resumed, and with none a plain rerun is the way.
  let open: OpenBatch | null = null;
  try {
    open = await openBatch();
  } catch {
    console.error("The target could not be asked whether it keeps an open copy; run the same command with --resume, which starts again if there is none.");
  }
  console.error(open
    ? "\nThe target kept the open copy. Run the same command with --resume to continue it."
    : "\nThe target keeps nothing of this copy. Fix the cause and run the same command again.");
  process.exit(3);
}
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
