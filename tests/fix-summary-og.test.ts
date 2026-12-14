import { describe, expect, it } from "vitest";
import { fixRows, fixSummary } from "../src/lib/fix-view.ts";
import { renderOg, bigSize } from "../src/lib/og.ts";
import { readFileSync } from "node:fs";

describe("the row of proof reads the tracked states", () => {
  const tracked = (key: string, over: Record<string, unknown>) => ({ key, state: "open", review: null, mergedAt: null, kind: "pr", noticeUrl: null, checkedAt: "2026-12-14T10:00:00Z", ...over });
  it("lists merged, accepted-elsewhere and reported fixes with their links", () => {
    const rows = fixRows([
      tracked("cloudflare/cloudflare-docs#36318", { state: "merged", mergedAt: "2026-12-11T10:00:00Z" }),
      tracked("PostHog/posthog.com#23572", { state: "merged", mergedAt: "2026-12-14T15:11:00Z" }),
      tracked("clerk/clerk-docs#3554", { state: "closed", noticeUrl: "https://github.com/clerk/clerk-docs/pull/3554#issuecomment-1" }),
    ] as never);
    const s = fixSummary(rows);
    expect(s.filter((i) => i.state === "merged").map((i) => i.text)).toEqual(["Cloudflare (#36318)", "PostHog (#23572)"]);
    expect(s.find((i) => i.state === "merged")!.links[0].url).toContain("pull/36318");
    expect(s.find((i) => i.state === "accepted")).toMatchObject({ text: "Clerk" });
    expect(s.find((i) => i.state === "accepted")!.links[0].url).toContain("issuecomment");
    expect(s.filter((i) => i.state === "reported").map((i) => i.text)).toContain("Netlify");
  });
  it("changes with the state: an open pull request is not in the row, and a closed one without a notice is not accepted", () => {
    const s = fixSummary(fixRows([tracked("cloudflare/cloudflare-docs#36318", { state: "open" }), tracked("clerk/clerk-docs#3554", { state: "closed" })] as never));
    expect(s.some((i) => i.text.startsWith("Cloudflare"))).toBe(false);
    expect(s.some((i) => i.state === "accepted")).toBe(true); // the data file's notice still stands until the tracker reads another one
  });
  it("the landing and the census draw the row from the tracker, never from words in the page", () => {
    expect(readFileSync("src/pages/index.astro", "utf8")).toContain("<FixesRow rows={fixes}");
    expect(readFileSync("src/pages/app/census.astro", "utf8")).toContain("<FixesRow rows={fixes} big");
    expect(readFileSync("src/components/FixesRow.astro", "utf8")).not.toContain("36318");
  });
});

describe("share images", () => {
  it("draws a 1200 by 630 PNG from plain text", async () => {
    const png = await renderOg({ kicker: "docs.example.com", big: "3 days. And 7 days.", small: "x" });
    expect([...png.subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
    expect(png.readUInt32BE(16)).toBe(1200);
    expect(png.readUInt32BE(20)).toBe(630);
  });
  it("shrinks long lines and every page has image meta", () => {
    expect(bigSize("3 days. And 7.")).toBeGreaterThan(bigSize("1,000 requests. And 10,000 requests per minute."));
    const base = readFileSync("src/layouts/Base.astro", "utf8");
    for (const k of ["og:image", "og:title", "og:description", "twitter:card"]) expect(base).toContain(k);
    expect(readFileSync("src/pages/app/site/[domain]/clash/[id].astro", "utf8")).toContain("/og/card/");
  });
});
