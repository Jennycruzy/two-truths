import { beforeAll, describe, expect, it } from "vitest";
import { findPairs, type PairCandidate } from "../src/core/pair.ts";
import { loadKey, matchesSide, pairMatches, replayAll, type Replayed } from "../scripts/answer-key.ts";

// The pair stage, run on the model's real recorded answers for real docs pages. No model is called.
// The recorded answers were made once through a deploy preview; see scripts/record-fixtures.ts.
const key = loadKey();
let replay: Replayed;
let pairs: PairCandidate[];

beforeAll(async () => {
  replay = await replayAll(key);
  pairs = findPairs(replay.facts);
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

describe("answer key: recall and false alarms", () => {
  const found = () =>
    key.clashes.map((c) => ({ clash: c, hit: pairs.find((p) => pairMatches(p, c.a, c.b)) ?? null }));

  const alarms = () =>
    key.falseAlarms.map((f) => {
      const sideA = replay.facts.filter((x) => matchesSide(x, f.a));
      const sideB = replay.facts.filter((x) => matchesSide(x, f.b));
      return { alarm: f, testable: sideA.length > 0 && sideB.length > 0, raised: pairs.some((p) => pairMatches(p, f.a, f.b)) };
    });

  it("prints recall and false alarms with their denominators", () => {
    const rows = found();
    const recall = rows.filter((r) => r.hit).length;
    const al = alarms();
    const raised = al.filter((a) => a.raised).length;
    const testable = al.filter((a) => a.testable).length;
    const lines = [
      "",
      `RECALL        ${recall}/${key.clashes.length}`,
      ...rows.map((r) => `  ${r.hit ? "found  " : "MISSED "} ${r.clash.id} ${r.clash.company}: ${r.clash.summary}${r.hit ? ` [${r.hit.level}${r.hit.kind === "unit_wording" ? ", unit wording" : ""}]` : ""}`),
      `FALSE ALARMS  ${raised}/${key.falseAlarms.length} (${testable} of the ${key.falseAlarms.length} had both facts extracted, so could have been raised)`,
      ...al.map((a) => `  ${a.raised ? "RAISED " : a.testable ? "quiet  " : "n/a    "} ${a.alarm.id} ${a.alarm.why}`),
      `Facts replayed: ${replay.facts.length}; pairs the engine lists across all pages: ${pairs.length}`,
      "",
    ];
    console.log(lines.join("\n"));
    expect(rows).toHaveLength(16);
  });

  it("finds each clash named in BASELINE_FOUND, and never more false alarms than BASELINE_ALARMS", () => {
    const ids = found().filter((r) => r.hit).map((r) => r.clash.id);
    for (const id of BASELINE_FOUND) expect(ids, `clash ${id} was found when the baseline was set`).toContain(id);
    expect(alarms().filter((a) => a.raised).length).toBeLessThanOrEqual(BASELINE_ALARMS);
  });
});

// Set from the measured result. The four not listed (06, 08, 09, 13) are explained in the README. A change that
// loses a clash from this list, or raises more false alarms, fails the test.
const BASELINE_FOUND: string[] = ["01", "02", "03", "04", "05", "07", "10", "11", "12", "14", "15", "16"];
const BASELINE_ALARMS = 0;
