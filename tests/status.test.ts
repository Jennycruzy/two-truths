import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { engineStatus } from "../src/lib/status.ts";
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
    expect(await engineStatus(db)).toEqual({ sites: [], model: { calls: 0, tokensIn: 0, tokensOut: 0, costUsd: 0, credits: 0, unpriced: [], byModel: [] } });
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
