import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

describe("a site page has its own share picture", () => {
  it("the page names it and the route draws the domain, the red-card count and the headline clash", () => {
    expect(readFileSync("src/pages/app/site/[domain]/index.astro", "utf8")).toContain("/og/site/${site.domain}.png");
    const route = readFileSync("src/pages/og/site/[domain].png.ts", "utf8");
    expect(route).toContain("red card");
    expect(route).toContain("groupHeadline");
    expect(route).not.toMatch(/callJury|callExtract|gateway/i);
  });
});
