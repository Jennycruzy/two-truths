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
      return html("<p>1 day</p>")();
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
      return md("ok")(init);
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

import { isPrivateAddress, refusal, sameSite } from "../src/lib/fetcher.ts";

const redirect = (to: string, status = 302): Route => () => Promise.resolve(new Response(null, { status, headers: { location: to } }));
const publicDns = async () => ["93.184.216.34"];

describe("which addresses may be fetched", () => {
  it("calls loopback, private, link-local, metadata and reserved addresses private", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "0.0.0.0", "100.64.0.1", "198.18.0.1", "224.0.0.1", "::1", "::", "fc00::1", "fd12:3456::1", "fe80::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:a9fe:a9fe"]) {
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
  });
  it("calls ordinary public addresses public", () => {
    for (const ip of ["93.184.216.34", "8.8.8.8", "172.32.0.1", "172.15.0.1", "100.63.0.1", "2606:4700::1111", "::ffff:5db8:d822"]) expect(isPrivateAddress(ip), ip).toBe(false);
  });
  it("refuses literal private addresses, local names, other schemes and logins, without looking anything up", async () => {
    const o = { fetchImpl: (async () => new Response("x")) as typeof fetch, resolve: async () => { throw new Error("must not be called"); } };
    for (const u of ["http://127.0.0.1/", "http://169.254.169.254/latest/meta-data/", "http://[::1]/", "http://localhost/", "http://db.internal/", "file:///etc/passwd", "ftp://x.test/", "https://user:pw@x.test/"]) {
      expect(await refusal(u, o), u).not.toBeNull();
    }
  });
  it("refuses a host that resolves to a private address, even when one of its addresses is public", async () => {
    expect(await refusal("https://docs.test/", { fetchImpl: fetch, resolve: async () => ["93.184.216.34", "10.0.0.5"] })).toBe("host resolves to a private address");
    expect(await refusal("https://docs.test/", { fetchImpl: fetch, resolve: async () => ["93.184.216.34"] })).toBeNull();
    expect(await refusal("https://docs.test/", { fetchImpl: fetch, resolve: async () => { throw new Error("nx"); } })).toBe("host does not resolve");
  });
  it("sameSite: the same host or one registered domain, not a look-alike", () => {
    expect(sameSite("https://docs.example.com/a", "https://example.com/b")).toBe(true);
    expect(sameSite("https://a.example.co.uk/", "https://b.example.co.uk/")).toBe(true);
    expect(sameSite("https://example.com/", "https://example.com.evil.test/")).toBe(false);
    expect(sameSite("https://example.com/", "https://other.com/")).toBe(false);
    expect(sameSite("http://1.2.3.4/", "http://1.2.3.4:81/")).toBe(true);
    expect(sameSite("not a url", "https://x.test")).toBe(false);
  });
});

describe("fetchText redirects", () => {
  const opts = (routes: Record<string, Route>): FetchOptions => baseOpts(routes, { resolve: publicDns, timeoutMs: 1000 });
  it("follows a redirect that stays on the site", async () => {
    const r = await fetchText("https://docs.test/a", opts({ "https://docs.test/a": redirect("/b"), "https://docs.test/b": md("hello") }));
    expect(r).toMatchObject({ kind: "response", status: 200, text: "hello", finalUrl: "https://docs.test/b" });
  });
  it("follows a redirect to another host of the same registered domain", async () => {
    const r = await fetchText("https://docs.test/a", opts({ "https://docs.test/a": redirect("https://www.docs.test/a"), "https://www.docs.test/a": md("ok") }));
    expect(r).toMatchObject({ kind: "response", text: "ok" });
  });
  it("refuses a redirect to another site", async () => {
    const r = await fetchText("https://docs.test/a", opts({ "https://docs.test/a": redirect("https://other.test/x"), "https://other.test/x": md("secret") }));
    expect(r).toEqual({ kind: "network", message: "refused: redirect to another site" });
  });
  it("refuses a redirect to a private address, and never requests it", async () => {
    const seen: string[] = [];
    const f = (async (input: RequestInfo | URL) => {
      seen.push(String(input));
      return String(input).includes("docs.test") ? new Response(null, { status: 301, headers: { location: "http://169.254.169.254/latest/meta-data/" } }) : new Response("metadata");
    }) as typeof fetch;
    const r = await fetchText("https://docs.test/a", { ...opts({}), fetchImpl: f });
    expect(r.kind).toBe("network");
    expect(seen).toEqual(["https://docs.test/a"]);
  });
  it("refuses a same-site name that resolves to a private address on the next hop", async () => {
    const resolve = async (h: string) => (h === "internal.docs.test" ? ["10.0.0.9"] : ["93.184.216.34"]);
    const r = await fetchText("https://docs.test/a", { ...opts({ "https://docs.test/a": redirect("https://internal.docs.test/x"), "https://internal.docs.test/x": md("secret") }), resolve });
    expect(r).toEqual({ kind: "network", message: "refused: host resolves to a private address" });
  });
  it("stops after 5 redirects", async () => {
    const routes: Record<string, Route> = {};
    for (let i = 0; i < 9; i++) routes[`https://docs.test/${i}`] = redirect(`/${i + 1}`);
    expect(await fetchText("https://docs.test/0", opts(routes))).toEqual({ kind: "network", message: "refused: too many redirects" });
    const ok: Record<string, Route> = {};
    for (let i = 0; i < 5; i++) ok[`https://docs.test/${i}`] = redirect(`/${i + 1}`);
    ok["https://docs.test/5"] = md("end");
    expect(await fetchText("https://docs.test/0", opts(ok))).toMatchObject({ kind: "response", text: "end" });
  });
  it("asks for redirects by hand", async () => {
    let seen: RequestInit | undefined;
    await fetchText("https://docs.test/a", opts({ "https://docs.test/a": (init) => { seen = init; return Promise.resolve(new Response("x")); } }));
    expect(seen?.redirect).toBe("manual");
  });
});

describe("discoverSite stays on the site", () => {
  const robots = (lines: string) => reply(lines, 200, { "content-type": "text/plain" });
  const xml = (body: string) => reply(body, 200, { "content-type": "application/xml" });
  it("ignores Sitemap lines and sitemap-index entries on another site, and never requests them", async () => {
    const seen: string[] = [];
    const routes: Record<string, Route> = {
      "https://docs.test/robots.txt": robots("User-agent: *\nSitemap: https://evil.test/sitemap.xml\nSitemap: https://docs.test/sitemap.xml\n"),
      "https://docs.test/sitemap.xml": xml("<sitemapindex><sitemap><loc>https://evil.test/inner.xml</loc></sitemap><sitemap><loc>https://docs.test/inner.xml</loc></sitemap></sitemapindex>"),
      "https://docs.test/inner.xml": xml("<urlset><url><loc>https://docs.test/a</loc></url></urlset>"),
    };
    const base = mockFetch(routes);
    const o = baseOpts(routes, { resolve: publicDns, fetchImpl: (async (i: RequestInfo | URL, init?: RequestInit) => { seen.push(String(i)); return base(i, init); }) as typeof fetch });
    const d = await discoverSite("https://docs.test", o);
    expect(d.plan.map((p) => p.url)).toEqual(["https://docs.test/a"]);
    expect(seen.some((u) => u.includes("evil.test"))).toBe(false);
    expect(d.notes.join(" ")).toContain("another site were ignored");
  });
  it("survives a malformed address in a sitemap and keeps the good ones", async () => {
    const routes: Record<string, Route> = {
      "https://docs.test/robots.txt": robots("User-agent: *\n"),
      "https://docs.test/sitemap.xml": xml("<urlset><url><loc>http://[bad</loc></url><url><loc>not a url</loc></url><url><loc>https://docs.test/ok</loc></url><url><loc>https://other.test/x</loc></url></urlset>"),
    };
    const d = await discoverSite("https://docs.test", baseOpts(routes, { resolve: publicDns }));
    expect(d.plan.map((p) => p.url)).toEqual(["https://docs.test/ok"]);
  });
});

describe("hosts that share a public suffix are different sites", () => {
  it("treats a.netlify.app and evil.netlify.app as two sites, and the same for github.io, vercel.app, pages.dev", () => {
    for (const suffix of ["netlify.app", "github.io", "vercel.app", "pages.dev", "web.app"]) {
      expect(sameSite(`https://a.${suffix}/`, `https://evil.${suffix}/`), suffix).toBe(false);
      expect(sameSite(`https://docs.a.${suffix}/`, `https://a.${suffix}/x`), suffix).toBe(true);
    }
    expect(sameSite("https://a.example.co.uk/", "https://b.example.co.uk/")).toBe(true);
    expect(sameSite("https://a.co.uk/", "https://b.co.uk/")).toBe(false);
    expect(sameSite("https://a.com.au/", "https://b.com.au/")).toBe(false);
  });
});

describe("addresses that wrap an IPv4 address", () => {
  it("refuses IPv4-compatible, mapped, NAT64 and 6to4 forms of a private address", () => {
    for (const ip of [
      "::127.0.0.1", "::10.0.0.1", "::ffff:127.0.0.1", "::ffff:7f00:1", "0:0:0:0:0:ffff:192.168.0.1",
      "64:ff9b::7f00:1", "64:ff9b::127.0.0.1", "64:ff9b::a9fe:a9fe", "2002:7f00:1::1", "2002:0a00:0001::", "2002:c0a8:1::", "2002:a9fe:a9fe::1",
      "[::ffff:10.1.2.3]", "::2", "fe80::1%eth0",
    ]) expect(isPrivateAddress(ip), ip).toBe(true);
  });
  it("lets the same wrappers through when the embedded address is public", () => {
    for (const ip of ["::ffff:8.8.8.8", "64:ff9b::808:808", "64:ff9b::8.8.8.8", "2002:808:808::1", "::8.8.8.8"]) expect(isPrivateAddress(ip), ip).toBe(false);
  });
});

describe("rule: an address is judged in its canonical form, whatever way it is written", () => {
  const none = { fetchImpl: (() => undefined) as never, resolve: async () => ["93.184.216.34"] };
  it("refuses private hosts written as decimal, hex, octal, short, bracketed-IPv6 or trailing-dot forms", async () => {
    for (const url of [
      "http://2130706433/", "http://0x7f000001/", "http://0x7f.1/", "http://017700000001/", "http://127.1/", "http://10.1/",
      "http://[::ffff:7f00:1]/", "http://[::127.0.0.1]/", "http://[64:ff9b::7f00:1]/", "http://[2002:7f00:1::]/", "http://[::1]/",
      "http://localhost./", "http://LOCALHOST/", "http://a.localhost./", "http://metadata.internal./", "http://printer.local./",
    ]) expect(await refusal(url, none), url).not.toBeNull();
  });
  it("lets a public host through, with or without a trailing dot", async () => {
    expect(await refusal("https://docs.example.com./a", none)).toBeNull();
    expect(await refusal("https://93.184.216.34/", none)).toBeNull();
  });
});

describe("SIIT and local-use NAT64 addresses", () => {
  it("refuses ::ffff:0:a.b.c.d of a private address and the whole of 64:ff9b:1::/48", () => {
    for (const ip of ["::ffff:0:127.0.0.1", "::ffff:0:7f00:1", "::ffff:0:10.0.0.1", "0:0:0:0:ffff:0:c0a8:1", "64:ff9b:1::1", "64:ff9b:1::8.8.8.8", "64:ff9b:1:ffff:ffff:ffff:ffff:ffff", "[64:ff9b:1::7f00:1]"]) {
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
  });
  it("lets SIIT of a public address through", () => {
    for (const ip of ["::ffff:0:8.8.8.8", "::ffff:0:808:808", "64:ff9b::8.8.8.8"]) expect(isPrivateAddress(ip), ip).toBe(false);
  });
  it("refuses a private host through refusal() in these forms too", async () => {
    const none = { fetchImpl: (() => undefined) as never, resolve: async () => ["93.184.216.34"] };
    for (const url of ["http://[::ffff:0:7f00:1]/", "http://[64:ff9b:1::1]/"]) expect(await refusal(url, none), url).not.toBeNull();
  });
});
