import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { fixesOf, pagesLabel, sortSites } from "../src/lib/census-view.ts";
import type { FixRow } from "../src/lib/fix-view.ts";

describe("pagesLabel", () => {
  it("says how many pages were read of how many are listed, with the plan", () => {
    expect(pagesLabel({ edition: "census", listed: 4812, read: 120, plan: "limits, pricing and quotas pages" })).toBe("120 pricing and limits pages read (of 4,812 listed)");
  });
  it("says all pages for a site read in full, and a live check as such", () => {
    expect(pagesLabel({ edition: "census", listed: 450, read: 450, plan: null })).toBe("All 450 pages read");
    expect(pagesLabel({ edition: "live", listed: 30, read: 30, plan: null })).toBe("30 pages, live check");
  });
  it("is honest about a crawl that stopped half way and about a site with no pages", () => {
    expect(pagesLabel({ edition: "census", listed: 100, read: 40, plan: null })).toBe("40 pages read (of 100 listed)");
    expect(pagesLabel({ edition: "census", listed: 0, read: 0, plan: null })).toBe("All 0 pages read");
  });
});

describe("sortSites", () => {
  const site = (domain: string, red: number) => ({ domain, cards: { red } });
  it("puts the most red cards first, then names in order, and keeps clean sites", () => {
    const rows = sortSites([site("b.test", 0), site("c.test", 52), site("a.test", 0), site("d.test", 2)]);
    expect(rows.map((r) => r.domain)).toEqual(["c.test", "d.test", "a.test", "b.test"]);
  });
  it("does not change the list it was given", () => {
    const given = [site("b.test", 0), site("a.test", 1)];
    sortSites(given);
    expect(given.map((r) => r.domain)).toEqual(["b.test", "a.test"]);
  });
  it("handles no sites", () => expect(sortSites([])).toEqual([]));
});

describe("fixesOf", () => {
  const fix = (site: string, label: string): FixRow => ({ site, where: "w", what: "x", url: null, label, line: "Open", live: true, noticeUrl: null, values: null });
  it("keeps only the fixes of one site", () => {
    const all = [fix("a.test", "one"), fix("b.test", "two"), fix("a.test", "three")];
    expect(fixesOf("a.test", all).map((f) => f.label)).toEqual(["one", "three"]);
    expect(fixesOf("none.test", all)).toEqual([]);
  });
});

describe("the headline figures", () => {
  it("are read from the one engine status on the landing page, the census page, the status JSON and the clashes API", () => {
    for (const file of ["src/pages/index.astro", "src/pages/app/census.astro", "src/pages/api/clashes/index.ts"]) expect(readFileSync(file, "utf8"), file).toContain("totalFigures");
    expect(readFileSync("src/lib/status.ts", "utf8")).toContain("totalFigures(totals)");
  });
});
