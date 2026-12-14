import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { explain, explanationFits, isExampleList, pickDeck, stripFootnotes, type GameRound, type Truth } from "../src/lib/game.ts";
import { groupHeadline, groupReds, pageLabel, valueText } from "../src/lib/clash-view.ts";
import { sideLine } from "../src/lib/clash-view.ts";

const cards = JSON.parse(readFileSync("tests/fixtures/census-cards.json", "utf8")) as any[];
const full = (c: any) => ({ handChecked: true, votes: [], voted: 3, agreeing: c.verdict === "red" ? 3 : 0, strength: "3of3", ...c });

describe("labels and units", () => {
  it("never says Page and never shows a bare slug", () => {
    expect(pageLabel(null, "https://docs.example.com/guides/vercel-deployment")).toBe("Guides · Vercel Deployment");
    expect(pageLabel("vercel deployment", "https://docs.example.com/guides/vercel-deployment")).toBe("Guides · Vercel Deployment");
    expect(pageLabel("llms full", "https://docs.example.com/llms-full.txt")).toBe("example.com docs, full text");
    expect(pageLabel("Backup and recovery", "https://docs.example.com/x")).toBe("Backup and recovery");
    expect(pageLabel(null, "https://docs.example.com/")).not.toBe("Page");
  });
  it("writes money as money", () => {
    expect(valueText({ value: "100.00", unit: "USD" })).toBe("$100.00");
    expect(valueText({ value: "1 USD", unit: "USD" })).toBe("$1");
    expect(valueText({ value: "$1", unit: null })).toBe("$1");
    expect(valueText({ value: "3", unit: "days" })).toBe("3 days");
  });
  it("strips footnote markers after a number, and keeps real numbers", () => {
    expect(stripFootnotes("Pro | 10 GB 3 | 5 minutes[1]")).toBe("Pro | 10 GB | 5 minutes");
    expect(stripFootnotes("You get 10 GB and 3 projects")).toBe("You get 10 GB and 3 projects");
    expect(stripFootnotes("30 days¹")).toBe("30 days");
  });
  it("names lists of examples", () => {
    expect(isExampleList("Limits apply, e.g. 10 GB for files")).toBe(true);
    expect(isExampleList("Free plan: 3 days")).toBe(false);
  });
});

describe("an explanation fits its quotes", () => {
  it("every number it names is on a side, and a not-a-clash never says same fact", () => {
    const sides = [{ line: "Free | 3 days", value: "3" }, { line: "Pro | 7 days", value: "7" }];
    expect(explanationFits("not_clash", "3 days is the Free plan and 7 days the Pro plan.", sides)).toBe(true);
    expect(explanationFits("not_clash", "A 14 day window applies.", sides)).toBe(false);
    expect(explanationFits("not_clash", "Both give the same fact in the same scope.", sides)).toBe(false);
  });
});

describe("the deck pool recorded from the census", () => {
  const reds = groupReds(cards.filter((c) => c.verdict === "red").map(full)).map((g) => g.lead);
  it("every red card headline shows the fact's own two values, found in their own quotes", () => {
    const fold = (s: string) => s.replace(/[\s,\\]/g, "").toLowerCase();
    for (const g of groupReds(cards.filter((c) => c.verdict === "red").map(full))) {
      const h = groupHeadline(g);
      const num = (v: string | null) => (v ?? "").replace(/[^\d.]/g, "");
      for (const s of [g.lead.a, g.lead.b]) {
        if (num(s.value)) expect(fold(sideLine(s).line), `${g.lead.id}: ${h}`).toContain(num(s.value).replace(/,/g, ""));
      }
      expect(h, String(g.lead.id)).not.toMatch(/unlimited/i);
    }
  });
  it("the R2 card compares 1,000,000 with 100,000", () => {
    const g = groupReds(cards.filter((c) => c.verdict === "red").map(full)).find((x) => x.members.some((m) => m.id === 739));
    if (g) {
      expect([g.lead.a.value, g.lead.b.value].map((v) => (v ?? "").replace(/,/g, "")).sort()).toEqual(["100000", "1000000"]);
    }
  });
  it("no red card in the pool carries a stray footnote marker or Page label in a round", () => {
    for (const c of reds) {
      for (const s of [c.a, c.b]) {
        const line = stripFootnotes(sideLine(s).line);
        expect(line).not.toMatch(/\b(GB|MB|days?|hours?|minutes?)\s+\d{1,2}\s*(\||$)/);
        expect(pageLabel(s.title, s.url)).not.toBe("Page");
        expect(pageLabel(s.title, s.url)).not.toMatch(/^llms/i);
      }
      void explain;
    }
  });
});

describe("the deck always has Netlify rounds and ends on the Netlify clash", () => {
  const side = (u: string) => ({ title: "T", context: "", url: u, before: "", hit: "3", after: "" });
  const round = (id: number, site: string, url = `https://${site}/${id}`): GameRound => ({ id, site, question: "q", a: side(url + "a"), b: side(url + "b") });
  const pool = (): { round: GameRound; truth: Truth }[] => [
    ...Array.from({ length: 6 }, (_, i) => ({ round: round(i + 1, "other.com"), truth: (i % 2 ? "clash" : "not_clash") as Truth })),
    ...Array.from({ length: 6 }, (_, i) => ({ round: round(100 + i, "docs.netlify.com"), truth: (i % 2 ? "clash" : "not_clash") as Truth })),
    { round: round(999, "docs.netlify.com", "https://hook/"), truth: "clash" },
  ];
  it("holds for many random deals", () => {
    for (let s = 1; s <= 200; s++) {
      let seed = s * 7919;
      const rng = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
      const deck = pickDeck(pool(), 8, rng, () => false, { site: "docs.netlify.com", minFromSite: 3, last: (r) => r.id === 999 });
      expect(deck).toHaveLength(8);
      expect(deck.filter((r) => r.site === "docs.netlify.com").length).toBeGreaterThanOrEqual(3);
      expect(deck[deck.length - 1].id).toBe(999);
      expect(new Set(deck.map((r) => r.id)).size).toBe(8);
    }
  });
});
