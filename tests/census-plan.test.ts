import { describe, expect, it } from "vitest";
import { planCensusPages, underPrefix } from "../src/core/census-plan.ts";
import type { PagePlan } from "../src/core/discover.ts";

const page = (url: string): PagePlan => ({ url, origin: "sitemap" });
const site = [
  "https://x.test/blog/pricing-news",
  "https://x.test/docs/intro",
  "https://x.test/docs/guides/setup",
  "https://x.test/docs/platform/limits",
  "https://x.test/docs/billing/pricing",
  "https://x.test/docsx/limits",
  "https://x.test/docs/about",
].map(page);

describe("planCensusPages", () => {
  it("keeps only the docs path and counts it as the listed pages", () => {
    const r = planCensusPages(site, { cap: 10, prefix: "/docs" });
    expect(r.listed).toBe(5);
    expect(r.pages.map((p) => p.url)).not.toContain("https://x.test/blog/pricing-news");
    expect(r.pages.map((p) => p.url)).not.toContain("https://x.test/docsx/limits");
  });

  it("picks the pricing and limits pages first when the cap is small", () => {
    const r = planCensusPages(site, { cap: 2, prefix: "/docs" });
    expect(r.pages.map((p) => p.url).sort()).toEqual(["https://x.test/docs/billing/pricing", "https://x.test/docs/platform/limits"]);
  });

  it("always reads the named pages, on top of the cap, once each", () => {
    const r = planCensusPages(site, { cap: 1, prefix: "/docs", must: ["https://x.test/docs/about/", "https://x.test/docs/about"] });
    expect(r.pages[0].url).toBe("https://x.test/docs/about");
    expect(r.pages).toHaveLength(2);
    expect(r.mustListed).toBe(1);
    expect(r.mustAdded).toBe(0);
  });

  it("adds a named page that the site does not list, and counts it as listed", () => {
    const r = planCensusPages(site, { cap: 0, prefix: "/docs", must: ["https://x.test/docs/old/page"] });
    expect(r.pages.map((p) => p.url)).toEqual(["https://x.test/docs/old/page"]);
    expect(r.listed).toBe(6);
    expect(r.mustAdded).toBe(1);
  });

  it("handles a site with no pages and a cap bigger than the site", () => {
    expect(planCensusPages([], { cap: 5 })).toMatchObject({ pages: [], listed: 0 });
    expect(planCensusPages(site, { cap: 500 }).pages).toHaveLength(site.length);
  });

  it("ignores a named address that is not a link", () => {
    expect(planCensusPages(site, { cap: 0, must: ["not a url"] }).pages).toEqual([]);
  });
});

describe("underPrefix", () => {
  it("matches whole path segments", () => {
    expect(underPrefix("https://x.test/docs", "/docs")).toBe(true);
    expect(underPrefix("https://x.test/docs/a", "/docs/")).toBe(true);
    expect(underPrefix("https://x.test/docsx", "/docs")).toBe(false);
    expect(underPrefix("https://x.test/anything", "/")).toBe(true);
    expect(underPrefix("https://x.test/anything")).toBe(true);
  });
});
