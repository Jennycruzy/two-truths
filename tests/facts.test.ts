import { describe, expect, it } from "vitest";
import { FactSchema, buildUserPrompt, parseExtractionOutput, uncoveredFigures, verifyFact, SYSTEM_PROMPT } from "../src/core/facts.ts";

const good = { subject: "Netlify Database", attribute: "backup retention", scope: "Free plan", value: "3", unit: "days", quote: "Free | 3 days" };

describe("FactSchema", () => {
  it("accepts a complete fact", () => expect(FactSchema.safeParse(good).success).toBe(true));
  it("turns a numeric value into text", () => expect(FactSchema.parse({ ...good, value: 3 }).value).toBe("3"));
  it("turns a missing scope into an empty string", () => {
    const { scope: _scope, ...rest } = good;
    expect(FactSchema.parse(rest).scope).toBe("");
  });
  it("turns a null unit into an empty string", () => expect(FactSchema.parse({ ...good, unit: null }).unit).toBe(""));
  it("trims whitespace", () => expect(FactSchema.parse({ ...good, subject: "  X  " }).subject).toBe("X"));
  it("rejects a fact with no quote", () => expect(FactSchema.safeParse({ ...good, quote: "" }).success).toBe(false));
  it("rejects a fact with no attribute", () => expect(FactSchema.safeParse({ ...good, attribute: undefined }).success).toBe(false));
  it("rejects a value that is an object", () => expect(FactSchema.safeParse({ ...good, value: { n: 3 } }).success).toBe(false));
});

describe("parseExtractionOutput", () => {
  const reply = JSON.stringify({ snippets: [{ id: 1, facts: [good] }, { id: 2, facts: [] }] });

  it("parses the expected shape", () => {
    const r = parseExtractionOutput(reply);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.bySnippet.get(1)?.facts).toHaveLength(1);
      expect(r.bySnippet.get(2)?.facts).toEqual([]);
    }
  });
  it("reads JSON wrapped in a code fence", () => expect(parseExtractionOutput("```json\n" + reply + "\n```").ok).toBe(true));
  it("reads JSON with text around it", () => expect(parseExtractionOutput(`Here you go: ${reply} Done.`).ok).toBe(true));
  it("reports text that is not JSON", () => {
    const r = parseExtractionOutput("I could not find any facts.");
    expect(r.ok).toBe(false);
  });
  it("reports truncated JSON", () => expect(parseExtractionOutput(reply.slice(0, 40)).ok).toBe(false));
  it("reports JSON of the wrong shape", () => {
    const r = parseExtractionOutput('{"facts":[]}');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/wrong shape/);
  });
  it("counts a single bad fact without failing the whole reply", () => {
    const r = parseExtractionOutput(JSON.stringify({ snippets: [{ id: 1, facts: [good, { subject: "x" }] }] }));
    expect(r.ok && r.bySnippet.get(1)).toMatchObject({ invalid: 1 });
    expect(r.ok && r.bySnippet.get(1)?.facts).toHaveLength(1);
  });
  it("rejects a snippet id that is not a whole number", () => {
    expect(parseExtractionOutput('{"snippets":[{"id":"one","facts":[]}]}').ok).toBe(false);
  });
});

describe("verifyFact", () => {
  const snippet = { text: "Free | 3 days | Backup of the most recently published deploy only", offset: 100 };

  it("accepts a quote that is on the page and records where it starts", () => {
    const r = verifyFact(FactSchema.parse(good), snippet);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.fact.quoteOffset).toBe(100);
      expect(r.fact.norm).toMatchObject({ dimension: "seconds", lo: 3 * 86400 });
    }
  });
  it("reports where a quote that starts mid-snippet begins", () => {
    const r = verifyFact(FactSchema.parse({ ...good, quote: "3 days" }), snippet);
    expect(r.ok && r.fact.quoteOffset).toBe(107);
  });
  it("rejects a quote that is not on the page", () => {
    const r = verifyFact(FactSchema.parse({ ...good, quote: "Free | 4 days" }), snippet);
    expect(r).toEqual({ ok: false, reason: "quote_not_on_page" });
  });
  it("rejects a paraphrased quote", () => {
    const r = verifyFact(FactSchema.parse({ ...good, quote: "free plans keep backups three days" }), snippet);
    expect(r).toEqual({ ok: false, reason: "quote_not_on_page" });
  });
  it("rejects a fact whose value is not in its quote", () => {
    const r = verifyFact(FactSchema.parse({ ...good, value: "7" }), snippet);
    expect(r).toEqual({ ok: false, reason: "value_not_in_quote" });
  });
  it("accepts a thousands separator the quote does not have", () => {
    const r = verifyFact(FactSchema.parse({ ...good, value: "1,000", unit: "requests", quote: "up to 1000 requests" }), { text: "It allows up to 1000 requests.", offset: 0 });
    expect(r.ok).toBe(true);
  });
  it("accepts a range whose end points are both in the quote", () => {
    const r = verifyFact(FactSchema.parse({ ...good, value: "1-90", unit: "days", quote: "1–90 days" }), { text: "Retention is 1–90 days.", offset: 0 });
    expect(r.ok).toBe(true);
  });
  it("accepts unlimited, which has no digits", () => {
    const r = verifyFact(FactSchema.parse({ ...good, value: "unlimited", unit: "", quote: "no limit" }), { text: "There is no limit on open pull requests.", offset: 0 });
    expect(r.ok).toBe(true);
  });
  it("keeps the fact but leaves norm empty when the value cannot be read", () => {
    const r = verifyFact(FactSchema.parse({ ...good, value: "a few", quote: "3 days" }), snippet);
    expect(r.ok && r.fact.norm).toBeNull();
  });
  it("returns the quote as written on the page, not as the model wrote it", () => {
    const r = verifyFact(FactSchema.parse({ ...good, quote: "free  |  3 days".replace("free", "Free") }), snippet);
    expect(r.ok && r.fact.quote).toBe("Free | 3 days");
  });
});

describe("prompt", () => {
  it("lists each snippet with its id, heading path and table header", () => {
    const p = buildUserPrompt({ url: "https://x.test/a", title: "A" }, [
      { id: 1, text: "Free | 3 days", headingPath: ["A", "Retention"], tableHeader: "Plan | Days" },
      { id: 2, text: "Up to 10 MB.", headingPath: [] },
    ]);
    expect(p).toContain("Page: A (https://x.test/a)");
    expect(p).toContain("[1] Heading: A > Retention\nTable header: Plan | Days\nText: Free | 3 days");
    expect(p).toContain("[2] Heading: (none)\nText: Up to 10 MB.");
  });
  it("tells the model to reply with JSON only and to include every id", () => {
    expect(SYSTEM_PROMPT).toMatch(/one JSON object and nothing else/);
    expect(SYSTEM_PROMPT).toMatch(/Include every snippet id/);
  });
});

describe("uncoveredFigures", () => {
  const text = "3 databases, 20 active branches, 7-day backup retention";
  it("lists the figure that no fact accounts for", () => {
    expect(uncoveredFigures(text, [{ value: "3" }, { value: "20" }])).toEqual(["7-day"]);
  });
  it("lists nothing when every figure is covered", () => {
    expect(uncoveredFigures(text, [{ value: "3" }, { value: "20" }, { value: "7" }])).toEqual([]);
  });
  it("reads thousands separators and ranges in a value", () => {
    expect(uncoveredFigures("Up to 1,000 requests per minute", [{ value: "1,000" }])).toEqual([]);
    expect(uncoveredFigures("Between 5 and 10 MB", [{ value: "5-10" }])).toEqual([]);
  });
  it("treats a price and a percentage as figures", () => {
    expect(uncoveredFigures("Costs $19 a month, 20% off", [])).toEqual(["19 a month", "20%"]);
  });
  it("asks about an unlimited claim only when the snippet got no fact at all", () => {
    expect(uncoveredFigures("There is no limit on forms", [])).toEqual(["unlimited"]);
    expect(uncoveredFigures("There is no limit on forms", [{ value: "unlimited" }])).toEqual([]);
  });
  it("ignores versions, years and plain prose", () => {
    expect(uncoveredFigures("Released in 2024 as v1.2.3 with Node 20", [])).toEqual([]);
  });
});

describe("buildUserPrompt follow-up line", () => {
  it("adds the figures that were not listed", () => {
    const p = buildUserPrompt({ url: "https://x.test", title: "T" }, [{ id: 1, text: "7-day backups", headingPath: [], notListed: ["7-day"] }]);
    expect(p).toContain("Not listed yet: 7-day");
  });
});
