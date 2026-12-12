// Copies the engine tables from one deployment's database to another's: crawl, facts, pairs, votes, clashes, hand
// checks, model cache, scans and landing rows. Plays, flags and the daily budget stay where they are.
//
//   FROM_TOKEN=... TO_TOKEN=... node scripts/copy-edition.ts --from https://<source> --to https://<target>
//   add --dry-run to print the row counts on both sides and stop.
//
// Each token is the PROBE_TOKEN of that deployment (when both are the same value, PROBE_TOKEN alone is enough).
// Safe to run twice: rows are upserted by id and unchanged rows are not touched. The target refuses the copy if it
// already holds a scan newer than the source's.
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
  console.error("Usage: FROM_TOKEN=... TO_TOKEN=... node scripts/copy-edition.ts --from <url> --to <url> [--dry-run]");
  process.exit(1);
}
if (from === to) {
  console.error("The source and the target are the same address.");
  process.exit(1);
}

type Manifest = { ok: boolean; order: string[]; tables: Record<string, number>; newestScan: string | null; error?: string };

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

const sourceBefore = await counts(from, fromToken);
const targetBefore = await counts(to, toToken);
show(`Source ${from}`, sourceBefore);
show(`Target ${to} before`, targetBefore);
if (args.includes("--dry-run")) process.exit(0);

const MAX_BODY = 3_000_000;
let batch: Record<string, Record<string, unknown>[]> = {};
let size = 0;
const sent: Record<string, { inserted: number; updated: number }> = {};
async function flush() {
  if (size === 0) return;
  const r = (await call(`${to}/api/engine/import`, toToken, { method: "POST", body: JSON.stringify({ newestScan: sourceBefore.newestScan, tables: batch }) })) as unknown as {
    inserted: Record<string, number>;
    updated: Record<string, number>;
  };
  for (const t of Object.keys(r.inserted)) {
    sent[t] ??= { inserted: 0, updated: 0 };
    sent[t].inserted += r.inserted[t];
    sent[t].updated += r.updated[t];
  }
  batch = {};
  size = 0;
}

for (const table of sourceBefore.order) {
  for (let offset = 0; offset < sourceBefore.tables[table]; offset += 200) {
    const page = (await call(`${from}/api/engine/export?table=${table}&offset=${offset}&limit=200`, fromToken)) as unknown as { rows: Record<string, unknown>[] };
    const bytes = JSON.stringify(page.rows).length;
    if (size + bytes > MAX_BODY) await flush();
    (batch[table] ??= []).push(...page.rows);
    size += bytes;
  }
}
await flush();

const targetAfter = await counts(to, toToken);
show(`Target ${to} after`, targetAfter);
console.log("\nRows written (new / changed):");
for (const t of sourceBefore.order) console.log(`  ${t.padEnd(14)} ${String(sent[t]?.inserted ?? 0).padStart(7)} new  ${String(sent[t]?.updated ?? 0).padStart(5)} changed`);
const short = sourceBefore.order.filter((t) => targetAfter.tables[t] < sourceBefore.tables[t]);
if (short.length) {
  console.error(`\nThe target holds fewer rows than the source in: ${short.join(", ")}`);
  process.exit(2);
}
console.log("\nEvery table in the target holds at least the source's rows.");
