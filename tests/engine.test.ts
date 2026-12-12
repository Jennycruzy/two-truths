import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MODEL_KEY } from "../src/lib/extract.ts";
import { pageCapFrom, runCrawl, runExtract, runPair, runRecord, userAgent } from "../src/lib/engine.ts";
import * as store from "../src/lib/store.ts";
import { testDb } from "./helpers/db.ts";

const pages: Record<string, { body: string; type: string; status?: number }> = {
  "https://x.test/robots.txt": { body: "User-agent: *\nDisallow: /private/\n", type: "text/plain" },
  "https://x.test/llms.txt": { body: "# X docs\n\n- [Backups](https://x.test/docs/backups.md)\n- [Plans](https://x.test/docs/plans.md)\n- [Gone](https://x.test/docs/gone.md)\n- [App](https://x.test/docs/app.md)\n- [Secret](https://x.test/private/s.md)\n", type: "text/markdown" },
  "https://x.test/sitemap.xml": { body: "<urlset><url><loc>https://x.test/docs/plans/</loc></url><url><loc>https://x.test/docs/extra/</loc></url></urlset>", type: "application/xml" },
  "https://x.test/docs/backups.md": { body: "# Backups\n\n| Plan | Retention |\n|---|---|\n| Free | 3 days |", type: "text/markdown" },
  "https://x.test/docs/plans.md": { body: "# Plans\n\n| Feature | Free |\n|---|---|\n| Netlify Database | 7-day backup retention |", type: "text/markdown" },
  "https://x.test/docs/app.md": { body: "x", type: "text/markdown", status: 404 },
  "https://x.test/docs/app": { body: '<html><body><div id="root"></div><script src="/a.js"></script></body></html>', type: "text/html" },
  "https://x.test/docs/extra/": { body: "<main><h1>Extra</h1><p>Files up to 10 MB.</p></main>", type: "text/html" },
};

const fakeFetch = (async (input: RequestInfo | URL) => {
  const hit = pages[String(input)];
  if (!hit) return new Response("nope", { status: 404, headers: { "content-type": "text/html" } });
  return new Response(hit.body, { status: hit.status ?? 200, headers: { "content-type": hit.type } });
}) as typeof fetch;

// A stand-in model: reads the snippets out of the prompt and answers for the ones it knows.
let modelCalls = 0;
const fakeModel = async (_system: string, user: string) => {
  modelCalls++;
  const snippets = [...user.matchAll(/\[(\d+)\] Heading: .*\n(?:Table header: .*\n)?Text: (.*)/g)];
  const out = snippets.map((m) => {
    const text = m[2];
    const facts: unknown[] = [];
    if (text.includes("3 days")) facts.push({ subject: "Netlify Database", attribute: "backup retention", scope: "Free plan", value: "3", unit: "days", quote: "Free | 3 days" });
    if (text.includes("7-day")) facts.push({ subject: "Netlify Database", attribute: "backup retention", scope: "Free plan", value: "7", unit: "days", quote: "7-day backup retention" });
    if (text.includes("10 MB")) facts.push({ subject: "uploads", attribute: "maximum file size", scope: "", value: "up to 10", unit: "MB", quote: "up to 10 MB" });
    return { id: Number(m[1]), facts };
  });
  return { ok: true, text: JSON.stringify({ snippets: out }), tokensIn: 1000, tokensOut: 100, ms: 3 };
};

let db: Awaited<ReturnType<typeof testDb>>;
beforeAll(async () => {
  db = await testDb();
});
afterAll(async () => {
  await db.close();
});

const noSleep = async () => undefined;
let siteId = 0;

describe("crawl", () => {
  it("lists pages from llms.txt and the sitemap, reads them and records why some were not read", async () => {
    const r = await runCrawl(db, { baseUrl: "https://x.test", census: true, cap: 60, userAgent: userAgent("https://example.test"), fetchImpl: fakeFetch, sleep: noSleep, delayMs: 0 });
    siteId = r.siteId;
    expect(r).toMatchObject({ listed: 6, attempted: 6, listedByLlms: 5, listedBySitemap: 2, source: "both", stoppedEarly: false });
    const s = await store.crawlSummary(db, siteId);
    expect(s).toMatchObject({ listed: 6, read: 3, notRead: 3 });
    expect(s.notReadByReason).toEqual({ robots: 1, not_found: 1, html_only: 1 });
  });

  it("keeps the crawl numbers in the run log", async () => {
    const [run] = await db.sql<{ stats: { summary: { read: number } } }>`SELECT stats FROM runs WHERE stage = 'crawl' ORDER BY id DESC LIMIT 1`;
    expect(run.stats.summary.read).toBe(3);
  });

  it("does not process unchanged pages on a second crawl", async () => {
    const r = await runCrawl(db, { baseUrl: "https://x.test", census: true, cap: 60, userAgent: "ua", fetchImpl: fakeFetch, sleep: noSleep, delayMs: 0 });
    expect(r.unchangedPages).toBe(3);
  });

  it("applies the page cap on a live scan but not on a census run", async () => {
    const db2 = await testDb();
    const capped = await runCrawl(db2, { baseUrl: "https://x.test", census: false, cap: 2, userAgent: "ua", fetchImpl: fakeFetch, sleep: noSleep, delayMs: 0 });
    expect(capped).toMatchObject({ listed: 6, attempted: 2, skippedByCap: 4, stoppedEarly: false });
    await db2.close();
  });

  it("reads the page cap from the environment, defaulting to 60", () => {
    expect(pageCapFrom({})).toBe(60);
    expect(pageCapFrom({ LIVE_PAGE_CAP: "25" })).toBe(25);
    expect(pageCapFrom({ LIVE_PAGE_CAP: "abc" })).toBe(60);
    expect(pageCapFrom({ LIVE_PAGE_CAP: "0" })).toBe(60);
  });

  it("names the checker and the site in the user agent", () => {
    expect(userAgent("https://example.test")).toBe("TwoTruths docs checker (+https://example.test)");
  });
});

describe("extract and pair", () => {
  const model = "claude-haiku-5-5";

  it("extracts facts, rejects nothing that is on the page, and logs tokens", async () => {
    const r = await runExtract(db, { siteId, model, call: fakeModel, budgetUsd: 1, sleep: noSleep });
    expect(r.pagesProcessed).toBe(3);
    expect(r.factsStored).toBe(3);
    expect(r.stats.rejected).toEqual({ quote_not_on_page: 0, value_not_in_quote: 0 });
    expect(r.stoppedBecause).toBe("done");
    expect(r.stats.tokensIn).toBe(3000);
    const totals = await store.callTotals(db, MODEL_KEY(model));
    expect(totals).toMatchObject({ calls: 3, tokensIn: 3000, tokensOut: 300 });
  });

  it("does not call the model again for pages it has already read", async () => {
    const before = modelCalls;
    const r = await runExtract(db, { siteId, model, call: fakeModel, budgetUsd: 1, sleep: noSleep });
    expect(modelCalls).toBe(before);
    expect(r.pagesProcessed).toBe(0);
  });

  it("pairs 3 days with 7 days", async () => {
    const r = await runPair(db, siteId, model);
    expect(r).toMatchObject({ facts: 3, pairs: 1, strict: 1 });
    const listed = await store.listPairs(db, siteId);
    expect(listed[0]).toMatchObject({ aUrl: "https://x.test/docs/backups", aValue: "3", bValue: "7", bUrl: "https://x.test/docs/plans" });
  });

  it("running the pair stage again does not duplicate pairs", async () => {
    await runPair(db, siteId, model);
    expect(await store.listPairs(db, siteId)).toHaveLength(1);
  });

  it("stops when the budget is spent and says so", async () => {
    const db2 = await testDb();
    const crawl = await runCrawl(db2, { baseUrl: "https://x.test", census: true, cap: 60, userAgent: "ua", fetchImpl: fakeFetch, sleep: noSleep, delayMs: 0 });
    const r = await runExtract(db2, { siteId: crawl.siteId, model, call: fakeModel, budgetUsd: 0, sleep: noSleep });
    expect(r.pagesProcessed).toBe(0);
    expect(r.stoppedBecause).toBe("budget");
    expect(r.pagesPending).toBe(3);
    await db2.close();
  });
});

describe("record", () => {
  const model = "claude-haiku-5-5";
  const snippet = { idx: 0, text: "Free | 3 days", offset: 10, kind: "row" as const, headingPath: ["Backups"], tableHeader: "Plan | Retention", hash: "hh1" };
  const page = { name: "x-backups", url: "https://x.test/docs/backups", title: "Backups", sha: "shaX", snippets: [snippet] };

  it("keeps the answers for a page as a recording and logs the call", async () => {
    const db3 = await testDb();
    const r = await runRecord(db3, [page], { model, call: fakeModel, budgetUsd: 1, sleep: noSleep });
    expect(r).toMatchObject({ pages: 1, stoppedBecause: "done", tokensIn: 1000, tokensOut: 100 });
    const raw = await store.cacheGet(db3, "rec:x-backups", "recording", MODEL_KEY(model));
    const rec = JSON.parse(raw ?? "{}");
    expect(rec.entries.hh1).toHaveLength(1);
    expect(rec.entries.hh1[0]).toMatchObject({ value: "3", unit: "days" });
    expect(rec.sha).toBe("shaX");
    const [{ n }] = await db3.sql<{ n: number }>`SELECT count(*)::int AS n FROM model_calls WHERE note = 'x-backups'`;
    expect(n).toBe(1);
    await db3.close();
  });

  it("does not ask the model again for a snippet it has already answered", async () => {
    const db3 = await testDb();
    await runRecord(db3, [page], { model, call: fakeModel, budgetUsd: 1, sleep: noSleep });
    const before = modelCalls;
    const again = await runRecord(db3, [page], { model, call: fakeModel, budgetUsd: 1, sleep: noSleep });
    expect(modelCalls).toBe(before);
    expect(again.tokensIn).toBe(0);
    await db3.close();
  });

  it("stops at the budget and says so", async () => {
    const db3 = await testDb();
    const r = await runRecord(db3, [page], { model, call: fakeModel, budgetUsd: 0, sleep: noSleep });
    expect(r.stoppedBecause).toBe("budget");
    expect(r.tokensIn).toBe(0);
    await db3.close();
  });
});

describe("extract with force", () => {
  it("reads every page again when asked, and the cache keeps it free", async () => {
    const dbf = await testDb();
    const crawl = await runCrawl(dbf, { baseUrl: "https://x.test", census: true, cap: 60, userAgent: "t", fetchImpl: fakeFetch, delayMs: 0 });
    const model = "claude-haiku-5-5";
    await runExtract(dbf, { siteId: crawl.siteId, model, call: fakeModel, budgetUsd: 1, sleep: noSleep });
    const none = await runExtract(dbf, { siteId: crawl.siteId, model, call: fakeModel, budgetUsd: 1, sleep: noSleep });
    expect(none.pagesProcessed).toBe(0);
    const before = modelCalls;
    const again = await runExtract(dbf, { siteId: crawl.siteId, model, call: fakeModel, budgetUsd: 1, sleep: noSleep, force: true });
    expect(again.pagesProcessed).toBeGreaterThan(0);
    expect(modelCalls).toBe(before);
    await dbf.close();
  });
});
