import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { engineStatus, STATUS_CACHE_MS } from "../src/lib/status.ts";
import { parseMarkdown } from "../src/core/markdown.ts";
import { layoutPage } from "../src/core/page.ts";
import { sha256Hex } from "../src/core/text.ts";
import * as store from "../src/lib/store.ts";
import { testDb } from "./helpers/db.ts";

let db: Awaited<ReturnType<typeof testDb>>;
beforeAll(async () => {
  db = await testDb();
});
afterAll(async () => {
  await db.close();
});

describe("engineStatus", () => {
  it("is empty on an empty database", async () => {
    expect(await engineStatus(db)).toEqual({ sites: [], totals: { sites: 0, pagesRead: 0, facts: 0, pairs: 0, redCardsCheckedByHand: 0 }, totalFigures: [], model: { calls: 0, tokensIn: 0, tokensOut: 0, costUsd: 0, credits: 0, unpriced: [], byModel: [] } });
  });

  it("reports pages, reasons, the reduction ratio and the cost of model calls", async () => {
    const siteId = await store.upsertSite(db, { domain: "z.test", source: "sitemap", baseUrl: "https://z.test", mdStyle: null, pageCount: 2 });
    const page = layoutPage(parseMarkdown("# T\n\nBackups last 7 days. Plenty of other words here to make the page longer than its snippet."));
    await store.savePage(db, siteId, { ok: true, url: "https://z.test/a", contentKind: "md", httpStatus: 200, sha256: sha256Hex(page.text), page }, "sitemap");
    await store.savePage(db, siteId, { ok: false, url: "https://z.test/b", reasonCode: "timeout", reason: "No answer within 15 seconds." }, "sitemap");
    await store.recordCall(db, null, "claude-haiku-5-5/p1", null, { purpose: "extract", snippets: 1, tokensIn: 1_000_000, tokensOut: 100_000, ms: 1, ok: true, retry: false });

    const s = await engineStatus(db);
    expect(s.sites).toHaveLength(1);
    expect(s.sites[0]).toMatchObject({ domain: "z.test", listed: 2, read: 1, notRead: 1, notReadByReason: { timeout: 1 }, snippets: 1, facts: 0 });
    expect(s.sites[0].reductionRatio).toBeGreaterThan(1);
    expect(s.model.calls).toBe(1);
    expect(s.model.costUsd).toBeCloseTo(0.15, 6);
    expect(s.model.credits).toBeCloseTo(27, 3);
  });
});

describe("the public status is worked out once a minute", () => {
  const counting = (db: Awaited<ReturnType<typeof testDb>>) => {
    let counts = 0;
    const wrapped = { sql: ((s: TemplateStringsArray, ...v: unknown[]) => {
      if (s.join("?").includes("FROM sites WHERE published_at")) counts++;
      return db.sql(s, ...v);
    }) as typeof db.sql };
    return { wrapped, counts: () => counts };
  };
  it("reuses one reading for a minute, however often it is asked, then reads again", async () => {
    const { cachedEngineStatus } = await import("../src/lib/status.ts");
    const db = await testDb();
    const c = counting(db);
    const t = 1_800_000_000_000;
    for (let i = 0; i < 50; i++) await cachedEngineStatus(c.wrapped, () => t + i * 1000);
    expect(c.counts()).toBe(1);
    await cachedEngineStatus(c.wrapped, () => t + STATUS_CACHE_MS + 1000);
    expect(c.counts()).toBe(2);
    await cachedEngineStatus(c.wrapped, () => t + STATUS_CACHE_MS + 1500);
    expect(c.counts()).toBe(2);
    await db.close();
  });
  it("returns what the uncached status returns", async () => {
    const { cachedEngineStatus } = await import("../src/lib/status.ts");
    const db = await testDb();
    expect(await cachedEngineStatus(db)).toEqual(await engineStatus(db));
    expect(await cachedEngineStatus(db)).toEqual(await engineStatus(db));
    await db.close();
  });
  it("is the only status the public routes and pages call, so a query string cannot reach the counting queries", async () => {
    const { readFileSync } = await import("node:fs");
    for (const f of ["src/pages/api/engine/status.ts", "src/pages/app/census.astro", "src/pages/app/check.astro"]) {
      const src = readFileSync(f, "utf8");
      expect(src, f).toContain("cachedEngineStatus(");
      expect(src.replace(/cachedEngineStatus/g, ""), f).not.toMatch(/\bengineStatus\(/);
    }
  });
});
