import { describe, expect, it } from "vitest";
import { buildFixPrompt, buildJuryPrompt, decide, JURY_MEMBERS, pairHash, parseFix, parseVote, type JuryPair, type JurySide, type Vote } from "../src/core/jury.ts";
import { judgePair, writeFix, type JuryCache, type JuryDeps } from "../src/lib/jury.ts";

const side = (over: Partial<JurySide> = {}): JurySide => ({
  url: "https://docs.test/a", title: "Backups", headingPath: ["Limits", "Free"], tableHeader: "Plan | Retention", quote: "Free | 3 days",
  subject: "Netlify Database", attribute: "backup retention", scope: "Free plan", value: "3", unit: "days", ...over,
});
const pair = (): JuryPair => ({ a: side(), b: side({ url: "https://docs.test/b", title: "Plans", quote: "7-day backup retention", value: "7" }) });
const yes: Vote = { same_fact: true, same_scope: true, conflict: true, reason: "Same plan, same retention, different days." };
const no: Vote = { same_fact: true, same_scope: false, conflict: false, reason: "Different plans." };

describe("parseVote", () => {
  it("reads one strict JSON object", () => {
    expect(parseVote(JSON.stringify(yes))).toEqual({ ok: true, vote: yes });
  });
  it("reads a JSON object inside a code fence", () => {
    expect(parseVote("```json\n" + JSON.stringify(no) + "\n```")).toEqual({ ok: true, vote: no });
  });
  it("cuts a reason over 20 words to its first 20 instead of asking again", () => {
    const long = { ...yes, reason: Array.from({ length: 21 }, (_, i) => `w${i}`).join(" ") };
    const r = parseVote(JSON.stringify(long));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.vote.reason.split(/\s+/)).toHaveLength(20);
  });
  it("accepts a reason of exactly 20 words", () => {
    const ok = { ...yes, reason: Array.from({ length: 20 }, (_, i) => `w${i}`).join(" ") };
    expect(parseVote(JSON.stringify(ok)).ok).toBe(true);
  });
  it("ignores extra keys and reads yes and true as words, but a missing verdict key is not a vote", () => {
    expect(parseVote(JSON.stringify({ ...yes, extra: 1 })).ok).toBe(true);
    expect(parseVote(JSON.stringify({ same_fact: true, conflict: true, reason: "x" })).ok).toBe(false);
    expect(parseVote(JSON.stringify({ ...yes, conflict: "maybe" })).ok).toBe(false);
  });
  it("rejects text with no JSON", () => {
    expect(parseVote("I think they conflict.").ok).toBe(false);
  });
});

describe("decide: the red-card rule", () => {
  it("is red and strong when all three agree", () => {
    expect(decide([yes, yes, yes])).toMatchObject({ verdict: "red", strength: "3of3", agreeing: 3 });
  });
  it("is red when two of three agree", () => {
    expect(decide([yes, no, yes])).toMatchObject({ verdict: "red", strength: "2of3", agreeing: 2 });
  });
  it("is grey when only one agrees", () => {
    expect(decide([yes, no, no])).toMatchObject({ verdict: "grey", strength: null, agreeing: 1 });
  });
  it("needs same fact, same scope and conflict together: a vote with one of them false does not count", () => {
    const notSameFact = { ...yes, same_fact: false };
    const notSameScope = { ...yes, same_scope: false };
    const noConflict = { ...yes, conflict: false };
    expect(decide([yes, notSameFact, notSameScope]).verdict).toBe("grey");
    expect(decide([yes, noConflict, yes]).verdict).toBe("red");
    expect(decide([noConflict, noConflict, yes]).verdict).toBe("grey");
  });
  it("is red with two valid votes that both agree, and the strength stays 2of3 because one model did not answer", () => {
    expect(decide([yes, yes, null])).toMatchObject({ verdict: "red", strength: "2of3", voted: 2 });
  });
  it("is grey when only one model answered", () => {
    expect(decide([yes, null, null]).verdict).toBe("grey");
  });
});

describe("pairHash", () => {
  it("is the same in either order and changes with the context", () => {
    const p = pair();
    expect(pairHash(p)).toBe(pairHash({ a: p.b, b: p.a }));
    expect(pairHash(p)).not.toBe(pairHash({ ...p, a: { ...p.a, headingPath: ["Other"] } }));
  });
});

describe("prompts", () => {
  it("gives the jury both quotes with page, heading and table header", () => {
    const text = buildJuryPrompt(pair());
    expect(text).toContain("Quote A: Free | 3 days");
    expect(text).toContain("Quote B: 7-day backup retention");
    expect(text).toContain("Heading: Limits > Free");
    expect(text).toContain("Table header: Plan | Retention");
    expect(text).toContain("https://docs.test/b");
  });
  it("asks for a sentence for the chosen side", () => {
    expect(buildFixPrompt(pair(), "b")).toContain("Quote to reword: 7-day backup retention");
  });
});

describe("parseFix", () => {
  it("takes one short sentence", () => {
    expect(parseFix('{"sentence":"Free plan keeps backups for 3 days."}')).toEqual({ ok: true, sentence: "Free plan keeps backups for 3 days." });
  });
  it("refuses wording that calls a side wrong", () => {
    expect(parseFix('{"sentence":"The 7-day figure is wrong and should say 3 days."}').ok).toBe(false);
    expect(parseFix('{"sentence":"This page is outdated: use 3 days."}').ok).toBe(false);
  });
});

function fakeDeps(answers: Record<string, string>, over: Partial<JuryDeps> = {}) {
  const store = new Map<string, string>();
  const calls: string[] = [];
  const cache: JuryCache = {
    get: async (h, k) => store.get(`${h}|${k}`) ?? null,
    put: async (h, k, t) => void store.set(`${h}|${k}`, t),
  };
  const deps: JuryDeps = {
    cache,
    sleep: async () => undefined,
    call: async (m) => {
      calls.push(m.id);
      return { ok: true, text: answers[m.id] ?? "", tokensIn: 300, tokensOut: 40, ms: 100 };
    },
    ...over,
  };
  return { deps, calls, store };
}

describe("judgePair", () => {
  it("asks each of the three models once and returns three checked votes", async () => {
    const { deps, calls } = fakeDeps({ claude: JSON.stringify(yes), gpt: JSON.stringify(yes), gemini: JSON.stringify(no) });
    const recs = await judgePair(deps, JURY_MEMBERS, pair());
    expect(calls.sort()).toEqual(["claude", "gemini", "gpt"]);
    expect(recs.map((r) => r.vote)).toEqual([yes, yes, no]);
    expect(decide(recs.map((r) => r.vote)).verdict).toBe("red");
    expect(recs.every((r) => r.tokensIn === 300 && !r.cached)).toBe(true);
  });

  it("never asks twice: a second pass is answered from the cache with the stored tokens", async () => {
    const { deps, calls } = fakeDeps({ claude: JSON.stringify(yes), gpt: JSON.stringify(yes), gemini: JSON.stringify(yes) });
    await judgePair(deps, JURY_MEMBERS, pair());
    const again = await judgePair(deps, JURY_MEMBERS, { a: pair().b, b: pair().a });
    expect(calls).toHaveLength(3);
    expect(again.every((r) => r.cached && r.tokensIn === 300)).toBe(true);
  });

  it("retries once on a bad answer and gives the model no vote if it is still bad", async () => {
    const { deps, calls } = fakeDeps({ claude: JSON.stringify(yes), gpt: "not json", gemini: JSON.stringify(yes) });
    const recs = await judgePair(deps, JURY_MEMBERS, pair());
    expect(calls.filter((c) => c === "gpt")).toHaveLength(2);
    expect(recs[1].vote).toBeNull();
    expect(recs[1].error).toBeTruthy();
    expect(decide(recs.map((r) => r.vote))).toMatchObject({ verdict: "red", voted: 2 });
  });

  it("does not cache a failed vote", async () => {
    const { deps, store } = fakeDeps({ claude: JSON.stringify(yes), gpt: "nope", gemini: JSON.stringify(yes) });
    await judgePair(deps, JURY_MEMBERS, pair());
    expect([...store.keys()].filter((k) => k.includes("gpt"))).toEqual([]);
  });

  it("stops asking when the budget gate closes", async () => {
    let n = 0;
    const { deps, calls } = fakeDeps({ claude: JSON.stringify(yes), gpt: JSON.stringify(yes), gemini: JSON.stringify(yes) }, { allowCall: () => n++ < 1 });
    const recs = await judgePair(deps, JURY_MEMBERS, pair());
    expect(calls).toHaveLength(1);
    expect(recs.filter((r) => r.vote === null)).toHaveLength(2);
  });
});

describe("writeFix", () => {
  it("writes a sentence once and caches it", async () => {
    const { deps, calls } = fakeDeps({ claude: '{"sentence":"Free plan keeps backups for 3 days."}' });
    const first = await writeFix(deps, JURY_MEMBERS[0], pair(), "b");
    const second = await writeFix(deps, JURY_MEMBERS[0], pair(), "b");
    expect(first.sentence).toBe("Free plan keeps backups for 3 days.");
    expect(second.cached).toBe(true);
    expect(calls).toHaveLength(1);
  });
  it("returns no sentence when the model calls a side wrong twice", async () => {
    const { deps, calls } = fakeDeps({ claude: '{"sentence":"The old number is wrong, use 3 days."}' });
    const r = await writeFix(deps, JURY_MEMBERS[0], pair(), "a");
    expect(r.sentence).toBeNull();
    expect(calls).toHaveLength(2);
  });
});

import { decideWithEscalation, needsEscalation } from "../src/core/jury.ts";

describe("escalation edge cases", () => {
  it("escalates a split cheap jury at every level, and only a candidate that is not unanimous", () => {
    for (const level of ["strict", "loose", "candidate"]) {
      expect(needsEscalation(level, 1)).toBe(true);
      expect(needsEscalation(level, 2)).toBe(true);
      expect(needsEscalation(level, 3)).toBe(false);
    }
    expect(needsEscalation("candidate", 0)).toBe(true);
    expect(needsEscalation("strict", 0)).toBe(false);
    expect(needsEscalation("loose", 0)).toBe(false);
  });
  it("lets a unanimous cheap answer stand even when a strong jury is supplied", () => {
    const v = decideWithEscalation("strict", [yes, yes, yes], [no, no, no]);
    expect(v).toMatchObject({ verdict: "red", strength: "3of3", escalated: false });
  });
  it("uses the strong jury when the cheap one split, in either direction", () => {
    expect(decideWithEscalation("strict", [yes, no, no], [yes, yes, no])).toMatchObject({ verdict: "red", escalated: true, agreeing: 2 });
    expect(decideWithEscalation("strict", [yes, yes, no], [no, no, yes])).toMatchObject({ verdict: "grey", escalated: true });
  });
  it("keeps the cheap verdict when the pair needs escalation but no strong votes exist", () => {
    expect(decideWithEscalation("strict", [yes, yes, no], null)).toMatchObject({ verdict: "red", escalated: false });
  });
  it("treats a missing vote as not agreeing, so two cheap yes votes plus a failure still escalate to the strong jury", () => {
    expect(decideWithEscalation("strict", [yes, yes, null], [no, no, no])).toMatchObject({ verdict: "grey", escalated: true });
  });
  it("a candidate pair that no cheap model agreed on is still sent up", () => {
    expect(decideWithEscalation("candidate", [no, no, no], [yes, yes, yes])).toMatchObject({ verdict: "red", strength: "3of3", escalated: true });
  });
});
