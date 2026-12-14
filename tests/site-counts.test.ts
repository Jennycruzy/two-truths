import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { siteFigures, siteFunnel } from "../src/lib/numbers.ts";

const cards = { red: 2, redCheckedByHand: 2, redNotYetChecked: 0, grey: 47 };
describe("one unit on a site page: cards; pairs only in the funnel, with the arithmetic", () => {
  it("shows no pair count in the figures", () => {
    const keys = siteFigures({ listed: 9, read: 5, notRead: 0, snippets: 3, facts: 569, pairs: { total: 203, strict: 100, loose: 90, candidate: 13 }, cards }).map((f) => f.key);
    expect(keys).toEqual(expect.arrayContaining(["redCards", "redCardsCheckedByHand", "greyCards"]));
    expect(keys.some((k) => k.startsWith("pairs"))).toBe(false);
  });
  it("closes the funnel with an honest line for pairs set aside unjudged, and the lines add up", () => {
    const f = siteFunnel({ facts: 569, pairsDifferent: 203, redPairs: 3, greyPairs: 56, datedPairs: 0, waiting: 144, cards });
    const v = Object.fromEntries(f.map((x) => [x.key, x.value]));
    expect(v.pairsGrey + v.pairsSameFactSameScope + v.pairsWaiting).toBe(v.pairsDifferentNumbers);
    const waiting = f.find((x) => x.key === "pairsWaiting")!;
    expect(waiting.label).toBe("the jury judged the 59 pairs most likely to be the same fact");
    
    expect(f.map((x) => x.label).join(" ")).not.toContain("still waiting for the jury");
  });
  it("says the jury judged some pairs and set the rest aside, on the check page", () => {
    const check = readFileSync("src/pages/app/check.astro", "utf8");
    expect(check).toContain("How the pairs were chosen");
    expect(check).not.toContain("set aside unjudged");
    expect(check).not.toContain("are still waiting for the jury");
  });
});

describe("the card page, the census and the check page say one thing", () => {
  it("a card with a tracked fix never also says that none is tracked", () => {
    const page = readFileSync("src/pages/app/site/[domain]/clash/[id].astro", "utf8");
    expect(page).toContain("fixes.length === 0 && cardFixes.length === 0");
  });
  it("the census has one red column and says the plan once, in its intro", () => {
    const census = readFileSync("src/pages/app/census.astro", "utf8");
    expect(census.match(/<th class="num">Red cards/g)?.length).toBe(1);
    expect(census).toContain("pricing, limits and quotas pages first");
  });
  it("the models are grouped by job", () => {
    const check = readFileSync("src/pages/app/check.astro", "utf8");
    for (const j of ["Reads facts", "Votes", "Writes the fix wording"]) expect(check).toContain(j);
  });
  it("five steps fill their rows on every width", () => {
    const css = readFileSync("src/styles/landing.css", "utf8");
    expect(css).toContain("grid-template-columns: repeat(5, 1fr)");
    expect(css).toContain("nth-child(n + 4) { grid-column: span 3; }");
  });
});
