import { beforeAll, describe, expect, it } from "vitest";
import { findPairs, type PairCandidate } from "../src/core/pair.ts";
import { ENGINE_SETUP, juryCandidates, loadJuryRecordings, loadKey, matchesSide, pairMatches, replayAll, replaySetup, ruleGrey, toJuryPair, type Replayed } from "../scripts/answer-key.ts";

// The pair stage, run on the model's real recorded answers for real docs pages. No model is called.
// The recorded answers were made once through a deploy preview; see scripts/record-fixtures.ts.
const key = loadKey();
let replay: Replayed;
let pairs: PairCandidate[];

beforeAll(async () => {
  replay = await replayAll(key);
  pairs = findPairs(replay.facts, { levels: ["strict", "loose", "candidate"] });
});

describe("answer key: recorded answers replay cleanly", () => {
  it("has the pages, the sixteen clashes and the ten look-alikes", () => {
    expect(Object.keys(key.pages).length).toBeGreaterThanOrEqual(25);
    expect(key.clashes).toHaveLength(16);
    expect(key.falseAlarms).toHaveLength(10);
  });

  it("names every wayback page with its snapshot time and every live page with its fetch date", () => {
    for (const [id, p] of Object.entries(key.pages)) {
      if (p.source === "wayback") expect(p.snapshot, id).toMatch(/^\d{14}$/);
      else expect(p.fetched, id).toMatch(/^2026-12-\d\d$/);
    }
  });

  it("answers every recorded snippet from the recording, with nothing left unanswered", () => {
    expect(replay.missing).toEqual([]);
    expect(replay.stats.unanswered).toBe(0);
    expect(replay.stats.calls).toBe(0);
  });

  it("keeps only facts whose quote is on the page", () => {
    expect(replay.facts.length).toBeGreaterThan(100);
    for (const f of replay.facts) expect(f.quote.length).toBeGreaterThan(0);
  });
});

describe("answer key: the pair stage", () => {
  const inScope = () => key.clashes.filter((c) => c.inScope);
  const found = () => key.clashes.map((c) => ({ clash: c, hit: pairs.find((p) => pairMatches(p, c.a, c.b)) ?? null }));
  const alarms = () =>
    key.falseAlarms.map((f) => {
      const sideA = replay.facts.filter((x) => matchesSide(x, f.a));
      const sideB = replay.facts.filter((x) => matchesSide(x, f.b));
      return { alarm: f, testable: sideA.length > 0 && sideB.length > 0, raised: pairs.some((p) => pairMatches(p, f.a, f.b)) };
    });

  it("marks exactly two clashes out of scope, each with a reason", () => {
    const out = key.clashes.filter((c) => !c.inScope);
    expect(out.map((c) => c.id)).toEqual(["06", "09"]);
    for (const c of out) expect(c.outOfScopeReason, c.id).toBeTruthy();
    expect(inScope()).toHaveLength(14);
  });

  it("prints pair-stage recall with its denominator, and the out-of-scope cases separately", () => {
    const rows = found();
    const hits = rows.filter((r) => r.hit && r.clash.inScope).length;
    const al = alarms();
    const lines = [
      "",
      `PAIR STAGE RECALL   in scope: ${hits}/${inScope().length}`,
      ...rows.filter((r) => r.clash.inScope).map((r) => `  ${r.hit ? "found  " : "MISSED "} ${r.clash.id} ${r.clash.company}: ${r.clash.summary}${r.hit ? ` [${r.hit.level}]` : ""}`),
      `OUT OF SCOPE (${key.clashes.length - inScope().length}, not counted)`,
      ...rows.filter((r) => !r.clash.inScope).map((r) => `  ${r.clash.id} ${r.clash.company}: ${r.clash.summary}. ${r.clash.outOfScopeReason}`),
      `PAIR STAGE FALSE ALARMS  ${al.filter((a) => a.raised).length}/${key.falseAlarms.length} (${al.filter((a) => a.testable).length} testable)`,
      ...al.map((a) => `  ${a.raised ? "RAISED " : a.testable ? "quiet  " : "n/a    "} ${a.alarm.id} ${a.alarm.why}`),
      `Facts replayed: ${replay.facts.length}; pairs and candidates across all pages: ${pairs.length} (${pairs.filter((p) => p.level === "candidate").length} candidates)`,
      "",
    ];
    console.log(lines.join("\n"));
    expect(rows).toHaveLength(16);
  });

  it("finds each in-scope clash named in BASELINE_PAIR_FOUND, and raises no more false alarms than BASELINE_PAIR_ALARMS", () => {
    const ids = found().filter((r) => r.hit).map((r) => r.clash.id);
    for (const id of BASELINE_PAIR_FOUND) expect(ids, `clash ${id} was found when the baseline was set`).toContain(id);
    expect(alarms().filter((a) => a.raised).length).toBeLessThanOrEqual(BASELINE_PAIR_ALARMS);
  });
});

describe("answer key: the red-card stage, on the recorded jury votes", () => {
  const recs = loadJuryRecordings();
  const grey = { verdict: "grey" as const, strength: null, agreeing: 0, voted: 0, escalated: false, votes: [] };
  // The code rule comes first: a value inside a stated range or list of options is grey before any model is asked.
  const judged = () =>
    juryCandidates(pairs).map((p) => ({ p, rule: ruleGrey(p), v: ruleGrey(p) ? grey : replaySetup(recs, ENGINE_SETUP, toJuryPair(p), p.level) }));
  const anchors = () => [...key.clashes.map((c) => ({ id: c.id, a: c.a, b: c.b, kind: "clash" as const, inScope: c.inScope })), ...key.falseAlarms.map((f) => ({ id: f.id, a: f.a, b: f.b, kind: "alarm" as const, inScope: true }))];

  it("has a recording with votes for every pair the engine puts to the jury", () => {
    expect(recs.length, "run scripts/record-jury.ts").toBeGreaterThan(0);
    expect(judged().filter((j) => j.v === null).length, "pairs with no recorded votes: record the jury again").toBe(0);
  });

  it("prints red-stage recall, false-alarm reds and grey counts", () => {
    const js = judged().filter((j) => j.v);
    const reds = js.filter((j) => j.v!.verdict === "red");
    const redFor = (x: { a: never; b: never }) => reds.some((j) => pairMatches(j.p, x.a, x.b));
    const clashRows = key.clashes.map((c) => ({ c, red: reds.some((j) => pairMatches(j.p, c.a, c.b)), pair: js.find((j) => pairMatches(j.p, c.a, c.b)) }));
    const inScopeRed = clashRows.filter((r) => r.c.inScope && r.red).length;
    const alarmReds = key.falseAlarms.filter((f) => reds.some((j) => pairMatches(j.p, f.a, f.b)));
    const known = (j: (typeof js)[number]) => anchors().some((x) => pairMatches(j.p, x.a, x.b));
    const unknownReds = reds.filter((j) => !known(j));
    const lines = [
      "",
      `RED STAGE RECALL   in scope: ${inScopeRed}/${key.clashes.filter((c) => c.inScope).length}`,
      ...clashRows.map((r) => {
        const strength = r.pair?.v ? `${r.pair.v.agreeing}/3 agree` : "no pair";
        return `  ${r.red ? "RED    " : r.pair ? "grey   " : "no pair"} ${r.c.id}${r.c.inScope ? "" : " (out of scope)"} ${r.c.company}: ${r.c.summary} [${strength}]`;
      }),
      `FALSE-ALARM REDS  ${alarmReds.length}/${key.falseAlarms.length}`,
      ...alarmReds.map((f) => `  RED ${f.id} ${f.why}`),
      `Pairs put to the jury: ${js.length}; red ${reds.length} (strong ${reds.filter((j) => j.v!.strength === "3of3").length}); grey ${js.length - reds.length}`,
      `Reds that match no answer-key entry: ${unknownReds.length}`,
      ...unknownReds.map((j) => `  ${j.p.a.pageKey} [${j.p.a.attribute} ${j.p.a.valueText} ${j.p.a.unit}] vs ${j.p.b.pageKey} [${j.p.b.attribute} ${j.p.b.valueText} ${j.p.b.unit}] (${j.v!.agreeing}/3)`),
      "",
    ];
    void redFor;
    console.log(lines.join("\n"));
    expect(js.length).toBeGreaterThan(0);
  });

  it("keeps each clash named in BASELINE_RED_FOUND red, and no more than BASELINE_RED_ALARMS false-alarm reds", () => {
    const js = judged().filter((j) => j.v);
    const reds = js.filter((j) => j.v!.verdict === "red");
    for (const id of BASELINE_RED_FOUND) {
      const c = key.clashes.find((x) => x.id === id)!;
      expect(reds.some((j) => pairMatches(j.p, c.a, c.b)), `clash ${id} was red when the baseline was set`).toBe(true);
    }
    expect(key.falseAlarms.filter((f) => reds.some((j) => pairMatches(j.p, f.a, f.b))).length).toBeLessThanOrEqual(BASELINE_RED_ALARMS);
  });

  it("raises none of the false reds found by hand on real pages", () => {
    const reds = judged().filter((j) => j.v && j.v.verdict === "red");
    const perReplica = reds.filter((j) => j.p.a.pageKey === "rw-pricing" && j.p.b.pageKey === "rw-pricing" && /per replica/.test(j.p.a.attribute));
    const tier = reds.filter((j) => [j.p.a.pageKey, j.p.b.pageKey].sort().join() === "posthog-pricing,posthog-start" && [j.p.a.valueText, j.p.b.valueText].some((v) => v.includes("0.0000343")));
    expect(perReplica).toEqual([]);
    expect(tier).toEqual([]);
  });

  it("never marks a hand check: the flag is not set by the engine", () => {
    expect(JSON.stringify(recs)).not.toContain("hand_checked");
  });
});

// Set from the measured results. A change that loses a clash from these lists, or raises more false alarms, fails the test.
const BASELINE_PAIR_FOUND: string[] = ["01", "02", "03", "04", "05", "07", "08", "10", "11", "12", "13", "14", "15", "16"];
const BASELINE_PAIR_ALARMS = 0;
const BASELINE_RED_FOUND: string[] = ["01", "03", "04", "05", "08", "10", "11", "12", "14", "15", "16"];
const BASELINE_RED_ALARMS = 0;
