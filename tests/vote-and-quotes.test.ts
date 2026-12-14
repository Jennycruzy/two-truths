import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { decide, parseVote, JURY_MEMBERS } from "../src/core/jury.ts";
import { judgePair } from "../src/lib/jury.ts";
import { clip, unescapeMd } from "../src/lib/quote-view.ts";
import { oneFact, valueText } from "../src/lib/clash-view.ts";

const good = '{"same_fact":true,"same_scope":true,"conflict":true,"reason":"Same plan, different days."}';
// answers a small model returned that were cut, dressed up or padded
const recorded: [string, string][] = [
  ["fenced with prose before and after", `Here is my answer:\n\`\`\`json\n${good}\n\`\`\`\nHope that helps.`],
  ["trailing comma", good.replace('."}', '.",}')],
  ["typographic quotes", good.replace(/"/g, "“").replace(/“(same_fact|same_scope|conflict|reason)“/g, '"$1"')],
  ["cut off inside the reason", '{"same_fact":true,"same_scope":true,"conflict":true,"reason":"Same plan, differ'],
  ["cut off after the last flag", '{"same_fact":true,"same_scope":true,"conflict":true'],
  ["long reason and an extra key", JSON.stringify({ same_fact: true, same_scope: true, conflict: true, confidence: 0.9, reason: Array.from({ length: 40 }, (_, i) => `word${i}`).join(" ") })],
];

describe("Haiku's recorded awkward answers", () => {
  for (const [name, text] of recorded) {
    it(`reads: ${name}`, () => {
      const r = parseVote(text);
      expect(r.ok, name).toBe(true);
      if (r.ok) expect(r.vote.conflict).toBe(true);
    });
  }
  it("still refuses an answer with no verdict in it", () => {
    expect(parseVote("I think they conflict.").ok).toBe(false);
    expect(parseVote('{"same_fact":true').ok).toBe(false);
  });
});

describe("a vote that never arrives", () => {
  const member = JURY_MEMBERS[0];
  const pair: any = { a: { url: "https://a/", title: "A", headingPath: [], quote: "3 days", subject: "s", attribute: "a", scope: "", value: "3", unit: "days" }, b: { url: "https://b/", title: "B", headingPath: [], quote: "7 days", subject: "s", attribute: "a", scope: "", value: "7", unit: "days" } };
  const deps = (first: string) => ({
    cache: { get: async () => null, put: async () => undefined },
    sleep: async () => undefined,
    call: async (m: any) => ({ ok: true, text: m.id === member.id ? first : good, tokensIn: 1, tokensOut: 1, ms: 1 }),
  });
  it("asks once more, then the other two decide", async () => {
    let asked = 0;
    const d: any = deps("garbage");
    const inner = d.call;
    d.call = async (m: any, ...rest: any[]) => { if (m.id === member.id) asked++; return inner(m, ...rest); };
    const recs = await judgePair(d, JURY_MEMBERS, pair);
    expect(asked).toBe(2);
    expect(recs.filter((r) => r.vote)).toHaveLength(JURY_MEMBERS.length - 1);
    const v = decide(recs.map((r) => r.vote));
    expect(v).toMatchObject({ verdict: "red", strength: "2of3", voted: 2 });
  });
  it("never shows the words no usable answer, and says who did not answer", () => {
    for (const f of ["src/lib/livecheck.ts", "src/scripts/livecheck.ts", "src/lib/engine.ts"]) expect(readFileSync(f, "utf8")).not.toContain("no usable answer");
    expect(readFileSync("src/scripts/livecheck.ts", "utf8")).toContain("did not answer in time; the vote is decided by the other");
  });
});

describe("markdown escapes and cut quotes", () => {
  it("shows escaped characters as themselves, and the stored quote is untouched", () => {
    expect(unescapeMd("\\$15 and \\$72-per-hour and 1\\.5")).toBe("$15 and $72-per-hour and 1.5");
    const stored = "Cost: \\$288 a month";
    expect(oneFact(stored, null, "$288", null).line).toBe("Cost: $288 a month");
    expect(stored).toBe("Cost: \\$288 a month");
    expect(valueText({ value: "\\$15", unit: null })).toBe("$15");
  });
  it("cuts at a word boundary with an ellipsis and keeps the number in view", () => {
    const q = "A bucket holds objects and the same resource without a getter and then a long tail of further words that goes on and on until the very end of the sentence where the value 42 GB is finally named";
    const c = clip(q, 60);
    expect(c.endsWith("…")).toBe(true);
    expect(c.slice(0, -1).trimEnd().split(" ").every((w) => q.includes(w))).toBe(true);
    expect(c).not.toMatch(/\bge…$/);
    const k = clip(q, 60, "42 GB");
    expect(k).toContain("42 GB");
    expect(k.startsWith("…")).toBe(true);
    expect(clip("short", 60)).toBe("short");
  });
});
