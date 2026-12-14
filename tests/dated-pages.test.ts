import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { datedNote, datedReason, publishedFrom } from "../src/core/dated.ts";
import { datedPairNote } from "../src/lib/engine.ts";
import type { QueuedPair } from "../src/lib/store.ts";

const q = (a: { url: string; headingPath?: string[] }, b: { url: string; headingPath?: string[] }, extra: Partial<QueuedPair> = {}): QueuedPair =>
  ({ pairId: 1, level: "strict", factA: 1, factB: 2, judged: false, handChecked: false, pair: { a: { headingPath: [], ...a }, b: { headingPath: [], ...b } }, ...extra }) as unknown as QueuedPair;

describe("dated pages", () => {
  it("a blog post is dated, a reference page is not (the Neon case)", () => {
    expect(datedReason({ url: "https://neon.com/blog/new-usage-based-pricing" })?.why).toMatch(/blog/);
    expect(datedReason({ url: "https://neon.com/docs/introduction/plans" })).toBeNull();
    expect(datedReason({ url: "https://neon.com/pricing" })).toBeNull();
  });

  it("a changelog entry is dated by its address (the Cloudflare case)", () => {
    expect(datedReason({ url: "https://developers.cloudflare.com/changelog/post/2025-09-03-rate-limiting-improvement/" })).not.toBeNull();
    expect(datedReason({ url: "https://developers.cloudflare.com/workers/platform/limits/" })).toBeNull();
  });

  it("a section of llms-full.txt is dated by the heading it sits under (the Deno case)", () => {
    const file = "https://docs.deno.com/llms-full.txt";
    expect(datedReason({ url: file, headingPath: ["Deno Deploy changelog", "November 25th, 2025", "Features"] })?.why).toMatch(/November 25th, 2025/);
    expect(datedReason({ url: file, headingPath: ["Builds", "App configuration", "Configuration options"] })).toBeNull();
    // the same heading on an ordinary page is not enough: only a file that holds many pages in one is read this way
    expect(datedReason({ url: "https://docs.deno.com/deploy/builds", headingPath: ["Deno Deploy changelog", "November 25th, 2025"] })).toBeNull();
  });

  it("a published date in the page's metadata makes it dated", () => {
    expect(datedReason({ url: "https://d.test/guide", publishedOn: "2025-11-25" })?.why).toMatch(/2025-11-25/);
    expect(publishedFrom('<html><head><meta property="article:published_time" content="2025-03-04T10:00:00Z"></head>', "html")).toBe("2025-03-04");
    expect(publishedFrom('<script type="application/ld+json">{"datePublished":"2024-01-09"}</script>', "html")).toBe("2024-01-09");
    expect(publishedFrom('<meta property="article:modified_time" content="2025-03-04">', "html")).toBeNull();
    expect(publishedFrom("---\ntitle: X\ndate: 2025-06-01\n---\nBody", "md")).toBe("2025-06-01");
    expect(publishedFrom("# No front matter", "md")).toBeNull();
  });

  it("the Neon pair (blog post against the FAQ) and the Deno pair (changelog entry against the guide) become grey with the reason", () => {
    const neon = datedPairNote(q({ url: "https://neon.com/blog/new-usage-based-pricing" }, { url: "https://neon.com/docs/faq" }));
    expect(neon).toMatch(/^dated page: page A is dated/);
    const deno = datedPairNote(q({ url: "https://docs.deno.com/llms-full.txt", headingPath: ["Deno Deploy changelog", "November 25th, 2025", "Features"] }, { url: "https://docs.deno.com/llms-full.txt", headingPath: ["Builds", "App configuration"] }));
    expect(deno).toMatch(/dated heading/);
    expect(datedPairNote(q({ url: "https://neon.com/docs/a" }, { url: "https://neon.com/docs/b" }))).toBeNull();
    expect(datedPairNote(q({ url: "https://neon.com/docs/a" }, { url: "https://neon.com/blog/x" }, { publishedB: null }))).toMatch(/page B is dated/);
    expect(datedNote("both", { dated: true, why: "x" })).toContain("both pages are dated");
  });

  it("every dated page of the census is one a person would call dated, none is a reference page", () => {
    const cards = JSON.parse(readFileSync("tests/fixtures/census-cards.json", "utf8")) as { a: { url: string }; b: { url: string } }[];
    for (const c of cards) for (const s of [c.a, c.b]) {
      const d = datedReason({ url: s.url });
      if (d) expect(s.url).toMatch(/blog|changelog|release|news|announce|whats-new|llms-full/i);
    }
  });
});
