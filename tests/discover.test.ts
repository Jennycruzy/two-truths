import { describe, expect, it } from "vitest";
import {
  canonicalKey, detectMdStyle, htmlUrlFor, isAllowed, mdTwinFor, parseLlmsTxt, parseRobots, parseSitemap, planPages, rulesFor,
} from "../src/core/discover.ts";

const LLMS = `# LLM documentation for Netlify

> Comprehensive documentation.

Learn more: https://docs.netlify.com/api-and-cli-guides/cli-guides/get-started-with-cli/ and [llms](https://docs.netlify.com/llms.txt).

## Serverless Functions
- [Netlify Functions Overview](https://docs.netlify.com/build/functions/overview.md): Use serverless functions to run code.
- [Background Functions](https://docs.netlify.com/build/functions/background-functions.md): Long-running functions.
- [Repeat](https://docs.netlify.com/build/functions/overview.md): same page again
- [Elsewhere](https://github.com/netlify/context-and-tools): not our host
- [Relative](/build/forms/setup.md#anchor)
- [Titled](https://docs.netlify.com/a/b.md "A title")
- https://docs.netlify.com/bare/link.md
`;

describe("parseLlmsTxt", () => {
  const f = parseLlmsTxt(LLMS, "https://docs.netlify.com/llms.txt");
  it("reads the title", () => expect(f.title).toBe("LLM documentation for Netlify"));
  it("lists the same-host links in order", () => {
    expect(f.entries.map((e) => e.url)).toEqual([
      "https://docs.netlify.com/build/functions/overview.md",
      "https://docs.netlify.com/build/functions/background-functions.md",
      "https://docs.netlify.com/build/forms/setup.md",
      "https://docs.netlify.com/a/b.md",
      "https://docs.netlify.com/bare/link.md",
    ]);
  });
  it("keeps the description after the colon", () => expect(f.entries[0].description).toBe("Use serverless functions to run code."));
  it("ignores links in prose and links to other hosts", () => {
    expect(f.entries.some((e) => e.url.includes("github.com") || e.url.endsWith("llms.txt"))).toBe(false);
  });
  it("drops duplicates", () => expect(f.entries.filter((e) => e.url.endsWith("overview.md"))).toHaveLength(1));
  it("resolves relative links and drops fragments", () => expect(f.entries[2].url).toBe("https://docs.netlify.com/build/forms/setup.md"));
  it("returns no entries for text without a list", () => expect(parseLlmsTxt("# T\n\nnothing", "https://a.dev/").entries).toEqual([]));
});

describe("parseSitemap", () => {
  it("reads a urlset", () => {
    const s = parseSitemap('<?xml version="1.0"?><urlset><url><loc>https://a.dev/x/</loc></url><url><loc> https://a.dev/y/ </loc></url></urlset>');
    expect(s).toEqual({ kind: "urlset", locs: ["https://a.dev/x/", "https://a.dev/y/"] });
  });
  it("recognises a sitemap index", () => {
    const s = parseSitemap("<sitemapindex><sitemap><loc>https://a.dev/sitemap-0.xml</loc></sitemap></sitemapindex>");
    expect(s.kind).toBe("index");
    expect(s.locs).toEqual(["https://a.dev/sitemap-0.xml"]);
  });
  it("decodes entities in addresses", () => {
    expect(parseSitemap("<urlset><url><loc>https://a.dev/?a=1&amp;b=2</loc></url></urlset>").locs).toEqual(["https://a.dev/?a=1&b=2"]);
  });
  it("reads CDATA addresses", () => {
    expect(parseSitemap("<urlset><url><loc><![CDATA[https://a.dev/c]]></loc></url></urlset>").locs).toEqual(["https://a.dev/c"]);
  });
  it("returns nothing for text that is not a sitemap", () => expect(parseSitemap("<html></html>").locs).toEqual([]));
});

describe("canonicalKey and planPages", () => {
  it("treats the HTML address and the .md twin as one page", () => {
    expect(canonicalKey("https://docs.netlify.com/build/functions/overview/")).toBe(canonicalKey("https://docs.netlify.com/build/functions/overview.md"));
  });
  it("treats /index.md as the folder address", () => {
    expect(canonicalKey("https://x.dev/a/index.md")).toBe(canonicalKey("https://x.dev/a/"));
  });
  it("ignores the query string and host case", () => {
    expect(canonicalKey("https://X.dev/a?b=1")).toBe("x.dev/a");
  });
  it("converts a twin address back to the HTML address", () => {
    expect(htmlUrlFor("https://x.dev/a/b.md")).toBe("https://x.dev/a/b");
    expect(htmlUrlFor("https://x.dev/a/index.md")).toBe("https://x.dev/a/");
  });
  it("merges llms.txt and sitemap pages and records where each came from", () => {
    const plan = planPages({
      llms: [{ title: "a", url: "https://x.dev/a.md" }, { title: "b", url: "https://x.dev/b.md" }],
      sitemapUrls: ["https://x.dev/a/", "https://x.dev/c/"],
    });
    expect(plan).toEqual([
      { url: "https://x.dev/a", mdUrl: "https://x.dev/a.md", origin: "both" },
      { url: "https://x.dev/b", mdUrl: "https://x.dev/b.md", origin: "llms" },
      { url: "https://x.dev/c/", origin: "sitemap" },
    ]);
  });
  it("returns an empty plan for nothing", () => expect(planPages({ llms: [], sitemapUrls: [] })).toEqual([]));
  it("guesses a .md twin address", () => expect(mdTwinFor("https://x.dev/a/b/", "dot-md")).toBe("https://x.dev/a/b.md"));
  it("guesses an index.md twin address", () => expect(mdTwinFor("https://x.dev/a/b/", "index-md")).toBe("https://x.dev/a/b/index.md"));
  it("detects the twin style from llms.txt entries", () => {
    expect(detectMdStyle([{ title: "", url: "https://x.dev/a.md" }])).toBe("dot-md");
    expect(detectMdStyle([{ title: "", url: "https://x.dev/a/index.md" }])).toBe("index-md");
    expect(detectMdStyle([{ title: "", url: "https://x.dev/a/" }])).toBeNull();
  });
});

const ROBOTS = `# robots for docs
User-agent: *
Allow: /
Disallow: /.netlify/
Disallow: /pagefind/

User-agent: TwoTruths
Disallow: /private/
Allow: /private/open/
Crawl-delay: 2

Sitemap: https://docs.netlify.com/sitemap.xml
`;

describe("robots.txt", () => {
  const robots = parseRobots(ROBOTS);
  it("collects sitemaps", () => expect(robots.sitemaps).toEqual(["https://docs.netlify.com/sitemap.xml"]));
  it("uses the star group for an unnamed agent", () => {
    const r = rulesFor(robots, "SomeBot/1.0");
    expect(isAllowed(r, "/build/")).toBe(true);
    expect(isAllowed(r, "/.netlify/functions/x")).toBe(false);
  });
  it("uses the group that names our agent", () => {
    const r = rulesFor(robots, "TwoTruths docs checker (+https://example.dev)");
    expect(isAllowed(r, "/private/page")).toBe(false);
    expect(isAllowed(r, "/.netlify/x")).toBe(true);
    expect(r.crawlDelay).toBe(2);
  });
  it("lets the longer Allow beat a shorter Disallow", () => {
    expect(isAllowed(rulesFor(robots, "TwoTruths"), "/private/open/page")).toBe(true);
  });
  it("allows everything when the file is empty", () => expect(isAllowed(rulesFor(parseRobots(""), "x"), "/a")).toBe(true));
  it("treats an empty Disallow as allow all", () => {
    expect(isAllowed(rulesFor(parseRobots("User-agent: *\nDisallow:"), "x"), "/a")).toBe(true);
  });
  it("blocks everything with Disallow: /", () => {
    expect(isAllowed(rulesFor(parseRobots("User-agent: *\nDisallow: /"), "x"), "/a/b")).toBe(false);
  });
  it("supports * and $ in patterns", () => {
    const r = rulesFor(parseRobots("User-agent: *\nDisallow: /*.pdf$\nDisallow: /tmp*/x"), "x");
    expect(isAllowed(r, "/a/file.pdf")).toBe(false);
    expect(isAllowed(r, "/a/file.pdf?x=1")).toBe(true);
    expect(isAllowed(r, "/tmp123/x")).toBe(false);
  });
  it("shares rules across stacked User-agent lines", () => {
    const r = parseRobots("User-agent: a\nUser-agent: b\nDisallow: /z");
    expect(isAllowed(rulesFor(r, "b"), "/z")).toBe(false);
  });
  it("ignores comments and unknown fields", () => {
    const r = parseRobots("User-agent: * # all\nDisallow: /x # hidden\nHost: y");
    expect(isAllowed(rulesFor(r, "q"), "/x")).toBe(false);
  });
});
