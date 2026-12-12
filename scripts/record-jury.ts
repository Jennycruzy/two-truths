// Records the jury's votes for the answer-key pairs, once, through a deploy preview. The votes are then
// replayed offline by the recall test.
//
//   DEPLOY_URL=https://<preview> PROBE_TOKEN=... node scripts/record-jury.ts [--budget 0.2] [--gpt gpt-5.4-nano]
import { writeFileSync } from "node:fs";
import { findPairs } from "../src/core/pair.ts";
import { juryCandidates, juryRecordingPath, loadKey, replayAll, toJuryPair } from "./answer-key.ts";
import { pairHash } from "../src/core/jury.ts";

const base = process.env.DEPLOY_URL;
const token = process.env.PROBE_TOKEN;
if (!base || !token) {
  console.error("Set DEPLOY_URL and PROBE_TOKEN.");
  process.exit(1);
}
const args = process.argv.slice(2);
const arg = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const budget = Number(arg("--budget") ?? 0.2);
const gpt = arg("--gpt");
const name = arg("--name") ?? "jury-key";

const replay = await replayAll(loadKey());
const pairs = juryCandidates(findPairs(replay.facts, { levels: ["strict", "loose", "candidate"] })).map(toJuryPair);
console.log(`${pairs.length} pairs to put to the jury`);

const res = await fetch(`${base}/api/engine/run`, {
  method: "POST",
  headers: { "content-type": "application/json", "x-probe-token": token },
  body: JSON.stringify({ stage: "jury-record", name, juryPairs: pairs, budgetUsd: budget, ...(gpt ? { gpt } : {}) }),
});
if (res.status !== 202) {
  console.error(`the function answered ${res.status}`);
  process.exit(1);
}
const wanted = new Set(pairs.map(pairHash));
const deadline = Date.now() + 12 * 60_000;
const started = Date.now();
while (Date.now() < deadline) {
  await new Promise((r) => setTimeout(r, 5000));
  const r = await fetch(`${base}/api/engine/status?recording=${name}`);
  if (!r.ok) continue;
  const j = await r.json();
  if (new Date(j.recordedAt).getTime() < started - 60_000) continue;
  const have = Object.keys(j.entries ?? {}).filter((h) => wanted.has(h)).length;
  console.log(`recording has ${have}/${wanted.size} pairs`);
  writeFileSync(juryRecordingPath(), `${JSON.stringify(j, null, 1)}\n`);
  process.exit(0);
}
console.error("no recording came back in time");
process.exit(1);
