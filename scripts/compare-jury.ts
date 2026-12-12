// Compares jury setups on the recorded answer-key votes, offline: red recall, false-alarm reds, reds the key does not
// name, and what each model's votes cost.
//
//   node scripts/compare-jury.ts
import { findPairs } from "../src/core/pair.ts";
import { decide, decideWithEscalation, JURY_MEMBERS, STRONG_MEMBERS, type Vote } from "../src/core/jury.ts";
import { costUsd } from "../src/lib/extract.ts";
import { juryCandidates, loadJuryRecordings, loadKey, pairMatches, recordedVote, replayAll, ruleGrey, toJuryPair } from "./answer-key.ts";

const key = loadKey();
const replay = await replayAll(key);
const recs = loadJuryRecordings();
const pairs = juryCandidates(findPairs(replay.facts, { levels: ["strict", "loose", "candidate"] }));
const cheap = JURY_MEMBERS.map((m) => m.model);
const strong = STRONG_MEMBERS.map((m) => m.model);

// Pairs a person has judged false on the real pages, in the answer key's pages.
const knownFalse = (p: (typeof pairs)[number]) =>
  (p.a.pageKey === "rw-pricing" && p.b.pageKey === "rw-pricing" && /per replica/.test(p.a.attribute)) ||
  ([p.a.pageKey, p.b.pageKey].sort().join() === "posthog-pricing,posthog-start" && [p.a.valueText, p.b.valueText].some((v) => v.includes("0.0000343")));

type Mix = { name: string; pick: (seat: number, pair: ReturnType<typeof toJuryPair>) => Vote | null; escalate?: boolean };
const vote = (model: string, seatFallback: string, pair: ReturnType<typeof toJuryPair>) => recordedVote(recs, model, pair) ?? recordedVote(recs, seatFallback, pair) ?? null;

const seats = [0, 1, 2];
const mixes: Mix[] = [];
for (let mask = 0; mask < 8; mask++) {
  const names = seats.map((s) => ((mask >> s) & 1 ? strong[s] : cheap[s]));
  mixes.push({ name: names.join(" + "), pick: (s, p) => vote(names[s], cheap[s], p) });
}

function evaluate(verdictOf: (p: (typeof pairs)[number]) => "red" | "grey") {
  const reds = pairs.filter((p) => !ruleGrey(p) && verdictOf(p) === "red");
  const found = key.clashes.filter((c) => c.inScope && reds.some((p) => pairMatches(p, c.a, c.b)));
  const alarms = key.falseAlarms.filter((f) => reds.some((p) => pairMatches(p, f.a, f.b)));
  const unknown = reds.filter((p) => !key.clashes.some((c) => pairMatches(p, c.a, c.b)) && !key.falseAlarms.some((f) => pairMatches(p, f.a, f.b)));
  return { found: found.map((c) => c.id), alarms: alarms.length, knownFalse: reds.filter(knownFalse).length, unknown: unknown.length, reds: reds.length };
}

const rows: { name: string; r: ReturnType<typeof evaluate> }[] = [];
for (const m of mixes) {
  rows.push({ name: m.name, r: evaluate((p) => decide(seats.map((s) => m.pick(s, toJuryPair(p)))).verdict) });
}
rows.push({
  name: "ESCALATION: cheap trio, split or candidate -> strong trio",
  r: evaluate((p) => {
    const jp = toJuryPair(p);
    const c = cheap.map((m) => vote(m, m, jp));
    const s = strong.map((m, i) => vote(m, cheap[i], jp));
    return decideWithEscalation(p.level, c, s).verdict;
  }),
});

const inScope = key.clashes.filter((c) => c.inScope).length;
console.log(`\n${pairs.length} pairs, ${pairs.filter((p) => ruleGrey(p)).length} put to grey by the code rule`);
console.log("setup".padEnd(88), "red recall", "alarm reds", "known-false", "other reds");
for (const { name, r } of rows) console.log(name.padEnd(88), `${r.found.length}/${inScope}`.padEnd(10), `${r.alarms}/10`.padEnd(10), String(r.knownFalse).padEnd(11), r.unknown);
const best = rows.slice().sort((a, b) => b.r.found.length - a.r.found.length);
console.log("\nfound by the first mix:", best[0].r.found.join(" "));

console.log("\nPer model: votes recorded, tokens, dollars");
for (const model of [...cheap, ...strong]) {
  let n = 0, tin = 0, tout = 0;
  for (const rec of recs) for (const e of Object.values(rec.entries)) { const v = e.votes[model]; if (v) { n++; tin += v.tokensIn; tout += v.tokensOut; } }
  if (n) console.log(`${model.padEnd(26)} ${String(n).padStart(4)} votes  ${tin} in  ${tout} out  $${costUsd(model, tin, tout).toFixed(4)}  ($${(costUsd(model, tin, tout) / n).toFixed(5)} a vote)`);
}
// In-scope clashes each single model alone would call conflict.
console.log("\nPer model alone: in-scope clashes it votes conflict on (same fact, same scope, conflict)");
for (const model of [...cheap, ...strong]) {
  const ids = key.clashes.filter((c) => c.inScope && pairs.some((p) => pairMatches(p, c.a, c.b) && (() => { const v = recordedVote(recs, model, toJuryPair(p)); return !!v && v.same_fact && v.same_scope && v.conflict; })())).map((c) => c.id);
  const asked = pairs.filter((p) => recordedVote(recs, model, toJuryPair(p)) !== undefined).length;
  if (asked) console.log(`${model.padEnd(26)} ${ids.length}/${inScope}  (${asked} pairs asked)  ${ids.join(" ")}`);
}
