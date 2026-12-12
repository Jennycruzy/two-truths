// Records the model's answers for the answer-key pages, once, through a deploy preview of this
// site. The recordings are then replayed offline by the recall test.
//
//   DEPLOY_URL=https://<preview> PROBE_TOKEN=... node scripts/record-fixtures.ts [page-id ...] [--budget 0.39]
//
// Only the snippets that pass the page's focus are sent. A snippet already answered is never asked again.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { loadKey, loadPage, recordingPath } from "./answer-key.ts";

const base = process.env.DEPLOY_URL;
const token = process.env.PROBE_TOKEN;
if (!base || !token) {
  console.error("Set DEPLOY_URL and PROBE_TOKEN.");
  process.exit(1);
}
const args = process.argv.slice(2);
const budgetAt = args.indexOf("--budget");
const budget = budgetAt >= 0 ? Number(args[budgetAt + 1]) : 0.39;
const ids = args.filter((a, i) => !a.startsWith("--") && (budgetAt < 0 || i !== budgetAt + 1));
const key = loadKey();
const pages = ids.length > 0 ? ids : Object.keys(key.pages);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

for (const id of pages) {
  const page = loadPage(id, key);
  if (page.snippets.length === 0) {
    console.log(`${id}: no snippets after the focus, skipped`);
    continue;
  }
  const body = { stage: "record", budgetUsd: budget, pages: [{ name: id, url: page.url, title: page.title, sha: page.sha, snippets: page.snippets }] };
  const res = await fetch(`${base}/api/engine/run`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-probe-token": token },
    body: JSON.stringify(body),
  });
  if (res.status !== 202) {
    console.error(`${id}: the function answered ${res.status}`);
    process.exit(1);
  }
  const deadline = Date.now() + 8 * 60_000;
  let got: { sha?: string; entries?: Record<string, unknown>; stats?: { tokensIn: number; tokensOut: number; calls: number } } | null = null;
  while (Date.now() < deadline) {
    await sleep(4000);
    const r = await fetch(`${base}/api/engine/status?recording=${encodeURIComponent(id)}`, { headers: { "x-probe-token": token } });
    if (r.ok) {
      const j = await r.json();
      if (j.sha === page.sha && Object.keys(j.entries ?? {}).length >= page.snippets.length) {
        got = j;
        break;
      }
    }
  }
  if (!got) {
    console.error(`${id}: no complete recording came back in time`);
    continue;
  }
  mkdirSync(dirname(recordingPath(id)), { recursive: true });
  writeFileSync(recordingPath(id), `${JSON.stringify(got, null, 1)}\n`);
  console.log(`${id}: ${page.snippets.length} snippets, ${got.stats?.calls ?? 0} calls, ${got.stats?.tokensIn ?? 0} in / ${got.stats?.tokensOut ?? 0} out`);
}
const status = await (await fetch(`${base}/api/engine/status`)).json();
console.log("model totals so far:", JSON.stringify(status.model));
