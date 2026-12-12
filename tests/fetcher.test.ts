import { describe, expect, it } from "vitest";
import { parseRobots, rulesFor } from "../src/core/discover.ts";
import { discoverSite, fetchText, readPage, type FetchOptions, type ReadContext } from "../src/lib/fetcher.ts";

type Route = (init?: RequestInit) => Promise<Response>;

/** A route that builds a fresh Response on every request, as a real server would. */
const reply = (body: string, status = 200, headers: Record<string, string> = {}): Route => () =>
  Promise.resolve(new Response(body, { status, headers }));

function mockFetch(routes: Record<string, Route>): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const r = routes[url];
    if (!r) return new Response("not found", { status: 404, headers: { "content-type": "text/html" } });
    return typeof r === "function" ? r(init) : r;
  }) as typeof fetch;
}

const md = (body: string, status = 200) => reply(body, status, { "content-type": "text/markdown; charset=utf-8" });
const html = (body: string, status = 200) => reply(body, status, { "content-type": "text/html; charset=utf-8" });

const baseOpts = (routes: Record<string, Route>, extra: Partial<FetchOptions> = {}): FetchOptions => ({
  userAgent: "TwoTruths docs checker (+https://example.test)",
  timeoutMs: 50,
  maxBytes: 5_000,
  fetchImpl: mockFetch(routes),
  ...extra,
});

const ctx = (routes: Record<string, Route>, extra: Partial<ReadContext> = {}, o: Partial<FetchOptions> = {}): ReadContext => ({
  opts: baseOpts(routes, o),
  robots: { rules: [] },
  mdStyle: null,
  ...extra,
});

describe("readPage reads a Markdown twin", () => {
  it("returns text, a hash and the content kind", async () => {
    const routes = { "https://x.test/a.md": md("# A\n\nIt allows 10 MB.") };
    const r = await readPage({ url: "https://x.test/a", mdUrl: "https://x.test/a.md", origin: "llms" }, ctx(routes));
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.contentKind).toBe("md");
      expect(r.page.text).toContain("It allows 10 MB.");
      expect(r.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it("gives the same hash for the same text", async () => {
    const routes = { "https://x.test/a.md": md("# A\n\nSame 5 MB.") };
    const plan = { url: "https://x.test/a", mdUrl: "https://x.test/a.md", origin: "llms" as const };
    const one = await readPage(plan, ctx(routes));
    const two = await readPage(plan, ctx(routes));
    expect(one.ok && two.ok && one.sha256 === two.sha256).toBe(true);
  });

  it("guesses the twin address from the site style", async () => {
    const routes = { "https://x.test/docs/a.md": md("# A\n\n5 days.") };
    const r = await readPage({ url: "https://x.test/docs/a/", origin: "sitemap" }, ctx(routes, { mdStyle: "dot-md" }));
    expect(r.ok && r.contentKind).toBe("md");
  });

  it("falls back to the HTML page when the twin is missing", async () => {
    const routes = { "https://x.test/a": html("<main><h1>A</h1><p>Up to 30 seconds.</p></main>") };
    const r = await readPage({ url: "https://x.test/a", mdUrl: "https://x.test/a.md", origin: "llms" }, ctx(routes));
    expect(r.ok && r.contentKind).toBe("html");
  });
});

describe("readPage not_read reasons", () => {
  it("reports a 404", async () => {
    const r = await readPage({ url: "https://x.test/gone", origin: "sitemap" }, ctx({ "https://x.test/gone": html("nope", 404) }));
    expect(r).toMatchObject({ ok: false, reasonCode: "not_found", httpStatus: 404 });
    if (!r.ok) expect(r.reason).toMatch(/404/);
  });

  it("reports other server errors with the code", async () => {
    const r = await readPage({ url: "https://x.test/e", origin: "sitemap" }, ctx({ "https://x.test/e": html("boom", 503) }));
    expect(r).toMatchObject({ ok: false, reasonCode: "http_error", httpStatus: 503 });
  });

  it("reports an HTML page with no text", async () => {
    const shell = '<html><body><div id="root"></div><script src="/app.js"></script></body></html>';
    const r = await readPage({ url: "https://x.test/spa", origin: "sitemap" }, ctx({ "https://x.test/spa": html(shell) }));
    expect(r).toMatchObject({ ok: false, reasonCode: "html_only" });
    if (!r.ok) expect(r.reason).toMatch(/HTML only/);
  });

  it("reports a timeout", async () => {
    const hang = (init?: RequestInit) =>
      new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
      });
    const r = await readPage({ url: "https://x.test/slow", origin: "sitemap" }, ctx({ "https://x.test/slow": hang }));
    expect(r).toMatchObject({ ok: false, reasonCode: "timeout" });
  });

  it("reports a page that is too large by its declared length", async () => {
    const big = reply("x", 200, { "content-type": "text/html", "content-length": "9000000" });
    const r = await readPage({ url: "https://x.test/big", origin: "sitemap" }, ctx({ "https://x.test/big": big }));
    expect(r).toMatchObject({ ok: false, reasonCode: "too_large" });
  });

  it("reports a page that is too large when it streams past the limit", async () => {
    const big = html("<main><p>" + "word ".repeat(5000) + "</p></main>");
    const r = await readPage({ url: "https://x.test/big2", origin: "sitemap" }, ctx({ "https://x.test/big2": big }));
    expect(r).toMatchObject({ ok: false, reasonCode: "too_large" });
  });

  it("reports a network error", async () => {
    const boom = () => Promise.reject(new Error("getaddrinfo ENOTFOUND x.test"));
    const r = await readPage({ url: "https://x.test/n", origin: "sitemap" }, ctx({ "https://x.test/n": boom }));
    expect(r).toMatchObject({ ok: false, reasonCode: "network" });
    if (!r.ok) expect(r.reason).toMatch(/ENOTFOUND/);
  });

  it("does not request a page that robots.txt blocks", async () => {
    let hits = 0;
    const counted = () => {
      hits++;
      return Promise.resolve(html("<p>1 day</p>"));
    };
    const rules = rulesFor(parseRobots("User-agent: *\nDisallow: /private/"), "TwoTruths");
    const r = await readPage({ url: "https://x.test/private/a", origin: "sitemap" }, ctx({ "https://x.test/private/a": counted }, { robots: rules }));
    expect(r).toMatchObject({ ok: false, reasonCode: "robots" });
    expect(hits).toBe(0);
  });

  it("reports a PDF as not a text page", async () => {
    const pdf = reply("%PDF", 200, { "content-type": "application/pdf" });
    const r = await readPage({ url: "https://x.test/a.pdf", origin: "sitemap" }, ctx({ "https://x.test/a.pdf": pdf }));
    expect(r).toMatchObject({ ok: false, reasonCode: "not_text" });
  });

  it("reports an empty page", async () => {
    const r = await readPage({ url: "https://x.test/e", origin: "sitemap" }, ctx({ "https://x.test/e": html("<html><body></body></html>") }));
    expect(r).toMatchObject({ ok: false, reasonCode: "empty" });
  });
});

describe("fetchText", () => {
  it("sends the checker's user agent", async () => {
    let seen = "";
    const spy = (init?: RequestInit) => {
      seen = String((init?.headers as Record<string, string>)["user-agent"]);
      return Promise.resolve(md("ok"));
    };
    await fetchText("https://x.test/u", baseOpts({ "https://x.test/u": spy }));
    expect(seen).toBe("TwoTruths docs checker (+https://example.test)");
  });
});

describe("discoverSite", () => {
  const routes: Record<string, Route> = {
    "https://x.test/robots.txt": reply("User-agent: *\nDisallow: /secret/\nSitemap: https://x.test/sitemap.xml", 200, { "content-type": "text/plain" }),
    "https://x.test/llms.txt": md("# X\n\n- [One](https://x.test/one.md): first\n- [Two](https://x.test/two.md)\n"),
    "https://x.test/sitemap.xml": reply("<sitemapindex><sitemap><loc>https://x.test/s0.xml</loc></sitemap></sitemapindex>", 200, { "content-type": "application/xml" }),
    "https://x.test/s0.xml": reply("<urlset><url><loc>https://x.test/one/</loc></url><url><loc>https://x.test/three/</loc></url><url><loc>https://other.test/z</loc></url></urlset>", 200, { "content-type": "application/xml" }),
  };

  it("merges llms.txt and sitemap pages and follows a sitemap index", async () => {
    const d = await discoverSite("https://x.test/docs", baseOpts(routes, { maxBytes: 100_000 }));
    expect(d.source).toBe("both");
    expect(d.listedByLlms).toBe(2);
    expect(d.listedBySitemap).toBe(2);
    expect(d.plan.map((p) => p.url)).toEqual(["https://x.test/one", "https://x.test/two", "https://x.test/three/"]);
    expect(d.mdStyle).toBe("dot-md");
  });

  it("applies the robots rules for our agent", async () => {
    const d = await discoverSite("https://x.test", baseOpts(routes, { maxBytes: 100_000 }));
    expect(d.robots.rules).toEqual([{ allow: false, path: "/secret/" }]);
  });

  it("falls back to the sitemap when there is no llms.txt", async () => {
    const only: Record<string, Route> = { "https://y.test/sitemap.xml": reply("<urlset><url><loc>https://y.test/a/</loc></url></urlset>") };
    const d = await discoverSite("https://y.test", baseOpts(only, { maxBytes: 100_000 }));
    expect(d.source).toBe("sitemap");
    expect(d.notes).toContain("No llms.txt list was found.");
    expect(d.plan).toHaveLength(1);
  });

  it("reports an empty plan when nothing is listed", async () => {
    const d = await discoverSite("https://z.test", baseOpts({}, { maxBytes: 100_000 }));
    expect(d.plan).toEqual([]);
    expect(d.notes.length).toBeGreaterThan(0);
  });
});
