import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { testDb } from "./helpers/db.ts";
import { fakeFetch } from "./helpers/fakes.ts";
import { CHIP_POOL, CHIP_LABEL, pickChips, isChipHost } from "../src/lib/live-sites.ts";
import { startCheck } from "../src/lib/livecheck.ts";
import { closestPairs, type PairFact } from "../src/core/pair.ts";
import * as store from "../src/lib/store.ts";

describe("the suggestions", () => {
  it("are only the two sites proven to reach a three-provider vote, always shown", () => {
    expect(CHIP_POOL.map((c) => c.host).sort()).toEqual(["docs.e2b.dev", "docs.together.ai"]);
    expect(pickChips(CHIP_POOL, new Set(), 5)).toHaveLength(2);
    expect(CHIP_LABEL).toBe("Try one we know has numbers to compare");
    expect(readFileSync("src/pages/app/check.astro", "utf8")).toContain("CHIP_LABEL");
    expect(isChipHost("docs.exa.ai")).toBe(false);
  });
});

describe("a chip runs a fresh check", () => {
  const o = (input: string, chip: boolean | undefined, bucket = "b1") => ({ input, bucket, chip, now: () => Date.now(), fetchImpl: fakeFetch, resolve: async () => ["93.184.216.34"] });
  it("starts one even when the site was checked an hour ago, while a typed address reuses it", async () => {
    const d = await testDb();
    await d.sql`INSERT INTO sites (domain, source, base_url, published_at, last_scan_at) VALUES ('docs.together.ai', 'llms', 'https://docs.together.ai', NOW(), NOW())`;
    await d.sql`INSERT INTO scans (site_id, kind, pages_read) SELECT id, 'live', 5 FROM sites WHERE domain = 'docs.together.ai'`;
    expect(await startCheck(d, o("docs.together.ai", undefined))).toEqual({ kind: "saved", domain: "docs.together.ai" });
    expect(await startCheck(d, o("docs.together.ai", true))).toMatchObject({ kind: "started" });
    await d.close();
  }, 60000);
  it("is ignored for a site that is not a suggestion, and the visitor gap still applies", async () => {
    const d = await testDb();
    await d.sql`INSERT INTO sites (domain, source, base_url, published_at, last_scan_at) VALUES ('other.example.com', 'llms', 'https://other.example.com', NOW(), NOW())`;
    await d.sql`INSERT INTO scans (site_id, kind, pages_read) SELECT id, 'census', 5 FROM sites WHERE domain = 'other.example.com'`;
    expect(await startCheck(d, o("other.example.com", true))).toEqual({ kind: "saved", domain: "other.example.com" });
    expect((await startCheck(d, o("docs.e2b.dev", true))).kind).toBe("started");
    expect(await startCheck(d, o("docs.together.ai", true))).toMatchObject({ kind: "refused", reason: "visitor" });
    await d.close();
  }, 60000);
  it("updates the saved edition's scan instead of adding a second row", async () => {
    const d = await testDb();
    await d.sql`INSERT INTO sites (domain, source, base_url, published_at) VALUES ('docs.e2b.dev', 'llms', 'https://docs.e2b.dev', NOW())`;
    const [s] = await d.sql<{ id: number }>`SELECT id FROM sites WHERE domain = 'docs.e2b.dev'`;
    await store.saveScan(d, s.id, { pagesRead: 5, pagesSkipped: 0, facts: 1, reds: 0, greys: 0, credits: 0 }, "live");
    await store.saveScan(d, s.id, { pagesRead: 9, pagesSkipped: 1, facts: 2, reds: 1, greys: 0, credits: 1 }, "live");
    const rows = await d.sql<{ pages_read: number }>`SELECT pages_read FROM scans WHERE site_id = ${s.id}`;
    expect(rows).toEqual([{ pages_read: 9 }]);
    await d.close();
  }, 60000);
});

const fact = (id: number, page: string, subject: string, v: string, unit: string, heading: string[] = []): PairFact => ({
  id, pageKey: page, quoteOffset: id * 100, subject, attribute: subject, scope: "", valueText: v, unit, quote: `${subject} ${v} ${unit}`, norm: { kind: "duration", value: Number(v) * 86400, unit: "s" } as never, headingPath: heading,
});

describe("the wider fallback", () => {
  it("pairs facts on two sections of one page, but not two facts in the same section", () => {
    const out = closestPairs([fact(1, "p", "backup retention", "3", "days", ["Free"]), fact(2, "p", "backup retention", "7", "days", ["Pro"])], 3);
    expect(out).toHaveLength(1);
    expect(closestPairs([fact(1, "p", "backup retention", "3", "days", ["Free"]), fact(2, "p", "backup retention", "7", "days", ["Free"])], 3)).toHaveLength(0);
  });
  it("says plainly what happened when no two facts share attribute words", () => {
    expect(closestPairs([fact(1, "a", "backup retention", "3", "days"), fact(2, "b", "seat price", "7", "days")], 3)).toHaveLength(0);
    const s = readFileSync("src/scripts/livecheck.ts", "utf8");
    expect(s).toContain("facts read; no two of them give a number for the same thing, so there was nothing for the jury to compare.");
    expect(s).toContain("Try one of these: ");
    expect(s).not.toContain("none of them had a different number");
  });
});

describe("the page counts", () => {
  it("use one pair of numbers: pages read of pages chosen, and pages that could not be read", () => {
    const s = readFileSync("src/scripts/livecheck.ts", "utf8");
    expect(s).toContain("chosen pages read");
  });
});

describe("the wait is never a dead end", () => {
  const o = (input: string, bucket = "b1", chip = true) => ({ input, bucket, chip, now: () => Date.now(), fetchImpl: fakeFetch, resolve: async () => ["93.184.216.34"] });
  it("a visitor inside the wait gets the time left and the site's latest finished run", async () => {
    const d = await testDb();
    const first = await startCheck(d, o("docs.together.ai"));
    const id = (first as { id: number }).id;
    await d.sql`UPDATE live_checks SET status = 'done' WHERE id = ${id}`;
    await d.sql`INSERT INTO sites (domain, source, base_url, published_at) VALUES ('docs.together.ai', 'llms', 'https://docs.together.ai', NOW()) ON CONFLICT DO NOTHING`;
    const again = await startCheck(d, o("docs.together.ai"));
    expect(again).toMatchObject({ kind: "refused", reason: "visitor", replayId: id, edition: "/app/site/docs.together.ai" });
    const left = (again as { retryAfter: number }).retryAfter;
    expect(left).toBeGreaterThan(590);
    expect(left).toBeLessThanOrEqual(600);
    await d.close();
  }, 60000);
  it("the start route answers a wait with the run to open, never a bare 429, and the page counts down", () => {
    expect(readFileSync("src/pages/api/live/start.ts", "utf8")).toContain("wait: true");
    const page = readFileSync("src/scripts/livecheck.ts", "utf8");
    expect(page).toContain("Your next fresh check is ready in");
    expect(page).toContain("b.disabled = left > 0");
  });
  it("the header count is the sum of the rows of that run", async () => {
    const d = await testDb();
    const { savedInfo } = await import("../src/lib/live-sites.ts");
    const a = await startCheck(d, o("docs.e2b.dev"));
    const id = (a as { id: number }).id;
    await d.sql`UPDATE live_checks SET status = 'done', calls = 9 WHERE id = ${id}`;
    await d.sql`INSERT INTO sites (domain, source, base_url, published_at) VALUES ('docs.e2b.dev', 'llms', 'https://docs.e2b.dev', NOW()) ON CONFLICT DO NOTHING`;
    for (const m of ["claude-haiku-5-5", "gpt-5.4-nano", "gpt-5.4-nano"]) await d.sql`INSERT INTO live_events (check_id, kind, body) VALUES (${id}, 'gateway', ${JSON.stringify({ provider: "x", model: m, purpose: "p", verdict: "v" })}::jsonb)`;
    const info = (await savedInfo(d, "docs.e2b.dev"))!;
    expect(info.calls).toBe(3);
    expect(info.byModel.reduce((n, m) => n + m.calls, 0)).toBe(info.calls);
    await d.close();
  }, 60000);
});
