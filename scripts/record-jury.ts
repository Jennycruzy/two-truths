// Records jury votes for the answer-key pairs, once, through a deploy preview. The votes are then replayed
// offline by the recall test and by scripts/compare-jury.ts.
//
//   DEPLOY_URL=https://<preview> PROBE_TOKEN=... node scripts/record-jury.ts --label cheap
//   DEPLOY_URL=... PROBE_TOKEN=... node scripts/record-jury.ts --label strong --members claude-sonnet-5-5,gpt-5.4-mini,gemini-3.8-flash --subset needed
//
// --members  models to ask (default: the cheap jury). --subset needed asks only about pairs the cheap jury did not
// settle with a no, pairs the answer key names, and candidates. --budget caps the dollars spent.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { findPairs } from "../src/core/pair.ts";
import { juryCandidates, juryDir, loadJuryRecordings, loadKey, pairMatches, replayAll, replaySetup, ruleGrey, toJuryPair } from "./answer-key.ts";
import { decide, JURY_MEMBERS, pairHash, STRONG_MEMBERS, type JuryMember } from "../src/core/jury.ts";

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
const label = arg("--label") ?? "cheap";
const budget = Number(arg("--budget") ?? 0.2);
const known = [...JURY_MEMBERS, ...STRONG_MEMBERS];
const wanted: JuryMember[] = (arg("--members") ?? JURY_MEMBERS.map((m) => m.model).join(",")).split(",").map((m) => {
  const found = known.find((k) => k.model === m);
  if (!found) throw new Error(`unknown model ${m}`);
  return found;
});

const key = loadKey();
const replay = await replayAll(key);
let candidates = juryCandidates(findPairs(replay.facts, { levels: ["strict", "loose", "candidate"] })).filter((p) => !ruleGrey(p));
if (args.includes("--missing")) {
  // Only pairs the recordings made so far have no vote for, from the models being asked.
  const recs = loadJuryRecordings();
  candidates = candidates.filter((p) => replaySetup(recs, { name: "x", cheap: wanted.map((m) => m.model) }, toJuryPair(p), p.level) === null);
}
if (arg("--subset") === "needed") {
  const recs = loadJuryRecordings();
  const cheapModels = JURY_MEMBERS.map((m) => m.model);
  candidates = candidates.filter((p) => {
    const named = key.clashes.some((c) => pairMatches(p, c.a, c.b)) || key.falseAlarms.some((f) => pairMatches(p, f.a, f.b));
    const v = replaySetup(recs, { name: "cheap", cheap: cheapModels }, toJuryPair(p), p.level);
    return named || p.level === "candidate" || !v || decide(v.votes).agreeing >= 1;
  });
}
const pairs = candidates.map(toJuryPair);
console.log(`${pairs.length} pairs, models ${wanted.map((m) => m.model).join(", ")}`);

const res = await fetch(`${base}/api/engine/run`, {
  method: "POST",
  headers: { "content-type": "application/json", "x-probe-token": token },
  body: JSON.stringify({ stage: "jury-record", name: `jury-${label}`, juryPairs: pairs, budgetUsd: budget, members: wanted }),
});
if (res.status !== 202) {
  console.error(`the function answered ${res.status}`);
  process.exit(1);
}
const want = new Set(pairs.map(pairHash));
const started = Date.now();
while (Date.now() < started + 12 * 60_000) {
  await new Promise((r) => setTimeout(r, 5000));
  const r = await fetch(`${base}/api/engine/status?recording=jury-${label}`, { headers: { "x-probe-token": token } });
  if (!r.ok) continue;
  const j = await r.json();
  if (new Date(j.recordedAt).getTime() < started - 60_000) continue;
  const have = Object.keys(j.entries ?? {}).filter((h) => want.has(h)).length;
  console.log(`recording has ${have}/${want.size} pairs`);
  mkdirSync(juryDir(), { recursive: true });
  writeFileSync(join(juryDir(), `${label}.json`), `${JSON.stringify({ label, promptVersion: j.model, recordedAt: j.recordedAt, members: j.members, entries: j.entries }, null, 1)}\n`);
  process.exit(0);
}
console.error("no recording came back in time");
process.exit(1);
