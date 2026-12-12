import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildRound, dayValues, getCensusNumbers, getLandingCard, lastLandingCheck, loadLandingCard, refreshLanding, SOURCES } from "../src/lib/landing.ts";
import { parseMarkdown } from "../src/core/markdown.ts";
import { layoutPage } from "../src/core/page.ts";
import { testDb } from "./helpers/db.ts";

const BACKUP = `---
title: "Backup and recovery"
---

## Backup retention

| Plan | On-schedule backup retention | On-publish backup retention |
|------|------------------------------|-----------------------------|
| Free | 3 days | Backup of the most recently published deploy only |
| Personal | 7 days | Backups of last 3 deploys |
`;

const BILLING = `---
title: "Billing and usage"
---

| Limit | Free   | Personal | Pro | Enterprise |
|-------|--------|----------|-----|------------|
| Databases per account        | 3 databases | 5 databases | 50 databases | 500 databases by default |
| On-schedule backup retention | 3 days | 7 days | 30 days | 30 days |
`;

const PLANS = `---
title: "Credit-based pricing plans"
---

| Feature | Free | Personal | Pro |
| --- | --- | --- | --- |
| [Netlify Database](/build/data-and-storage/netlify-database/) | 3 databases, 20 active branches, 7-day backup retention | 5 databases, 100 active branches, 7-day backup retention | 50 databases, 300 active branches, 30-day backup retention |
`;

const routes = (over: Record<string, string | number> = {}) => {
  const base: Record<string, string | number> = {
    "https://docs.netlify.com/build/data-and-storage/netlify-database/backup-and-recovery.md": BACKUP,
    "https://docs.netlify.com/build/data-and-storage/netlify-database/billing-and-usage.md": BILLING,
    "https://docs.netlify.com/manage/billing/billing-for-credit-based-plans/credit-based-pricing-plans.md": PLANS,
  };
  const all = { ...base, ...over };
  return (async (input: RequestInfo | URL) => {
    const hit = all[String(input)];
    if (hit === undefined) return new Response("no", { status: 404 });
    if (typeof hit === "number") return new Response("err", { status: hit });
    return new Response(hit, { status: 200, headers: { "content-type": "text/markdown" } });
  }) as typeof fetch;
};

const opts = (over: Record<string, string | number> = {}) => ({ userAgent: "ua", timeoutMs: 1000, maxBytes: 1_000_000, fetchImpl: routes(over) });

describe("SOURCES pick the free-plan retention from each page", () => {
  const pick = (slot: string, md: string) => SOURCES.find((s) => s.slot === slot)!.pick(layoutPage(parseMarkdown(md)));
  it("reads the Free row of the backup page", () => expect(pick("landing-a", BACKUP)).toEqual({ quote: "Free | 3 days | Backup of the most recently published deploy only", days: 3, shown: "Free plan · on-schedule backup retention: 3 days" }));
  it("reads the Free column of the billing table", () => expect(pick("round-c", BILLING)).toMatchObject({ days: 3, quote: expect.stringContaining("On-schedule backup retention | 3 days"), shown: "Free plan · on-schedule backup retention: 3 days" }));
  it("reads the Free cell of the plans table", () => {
    expect(pick("landing-b", PLANS)).toEqual({ quote: "3 databases, 20 active branches, 7-day backup retention", days: 7, shown: "Free plan · Netlify Database: 7-day backup retention" });
  });
  it("returns null when the figure is gone", () => expect(pick("landing-a", "# Nothing\n\nHere.")).toBeNull());
});

describe("refreshLanding", () => {
  let db: Awaited<ReturnType<typeof testDb>>;
  beforeAll(async () => {
    db = await testDb();
  });
  afterAll(async () => {
    await db.close();
  });

  it("stores the three quotes and the card reads them back from the database", async () => {
    const r = await refreshLanding(db, opts());
    expect(r).toMatchObject({ found: true });
    expect(r.slots.sort()).toEqual(["landing-a", "landing-b", "round-c"]);
    const card = await getLandingCard(db);
    expect(card).not.toBeNull();
    expect(card!.a).toMatchObject({ days: 3, quote: "Free | 3 days | Backup of the most recently published deploy only", url: "https://docs.netlify.com/build/data-and-storage/netlify-database/backup-and-recovery/", title: "Backup and recovery" });
    expect(card!.b).toMatchObject({ days: 7, quote: "3 databases, 20 active branches, 7-day backup retention", title: "Credit-based pricing plans" });
    expect(card!.c).toMatchObject({ days: 3 });
    expect(Date.now() - new Date(card!.seenAt).getTime()).toBeLessThan(60_000);
  });

  it("every card shows one fact: one day value, while the stored quote keeps the whole row", async () => {
    const card = (await getLandingCard(db))!;
    for (const q of [card.a, card.b, card.c!]) {
      expect(dayValues(q.shown)).toBe(1);
      expect(q.shown).toContain(String(q.days));
    }
    // The billing row holds several plan columns; the card must not show them.
    expect(dayValues(card.c!.quote)).toBeGreaterThan(1);
    expect(dayValues(card.c!.shown)).toBe(1);
  });

  it("builds a round of two agreeing cards and one odd card, and refuses any other shape", async () => {
    const card = (await getLandingCard(db))!;
    const round = buildRound(card);
    expect(round).toHaveLength(3);
    expect(round.filter((r) => r.odd)).toHaveLength(1);
    expect(round.find((r) => r.odd)!.q.days).toBe(7);
    expect(new Set(round.filter((r) => !r.odd).map((r) => r.q.days)).size).toBe(1);
    expect(buildRound({ ...card, c: { ...card.c!, days: 5 } })).toEqual([]);
    expect(buildRound({ ...card, c: null })).toEqual([]);
    expect(buildRound(null)).toEqual([]);
  });

  it("stores the quotes as pages and facts rows marked as found by code", async () => {
    const rows = await db.sql<{ model: string; quote: string }>`SELECT model, quote FROM facts ORDER BY id`;
    expect(rows.every((r) => r.model === "code")).toBe(true);
    expect(rows).toHaveLength(3);
  });

  it("is safe to run twice", async () => {
    await refreshLanding(db, opts());
    const [c] = await db.sql<{ n: number }>`SELECT count(*)::int AS n FROM featured`;
    expect(c.n).toBe(3);
  });

  it("keeps the last card when a page cannot be fetched", async () => {
    const r = await refreshLanding(db, opts({ "https://docs.netlify.com/manage/billing/billing-for-credit-based-plans/credit-based-pricing-plans.md": 503 }));
    expect(r.found).toBe(false);
    expect(await getLandingCard(db)).not.toBeNull();
  });

  it("does not count a failed check as a check", async () => {
    const t0 = await lastLandingCheck(db);
    await refreshLanding(db, opts({ "https://docs.netlify.com/manage/billing/billing-for-credit-based-plans/credit-based-pricing-plans.md": 503 }));
    expect((await lastLandingCheck(db))?.getTime()).toBe(t0?.getTime());
  });

  it("hides the card when the pages now agree", async () => {
    const fixed = PLANS.replace("7-day backup retention | 5 databases", "3-day backup retention | 5 databases");
    const r = await refreshLanding(db, opts({ "https://docs.netlify.com/manage/billing/billing-for-credit-based-plans/credit-based-pricing-plans.md": fixed }));
    expect(r.found).toBe(false);
    expect(await getLandingCard(db)).toBeNull();
  });

  it("hides the card when the figure is no longer on a page", async () => {
    await refreshLanding(db, opts());
    expect(await getLandingCard(db)).not.toBeNull();
    const r = await refreshLanding(db, opts({ "https://docs.netlify.com/build/data-and-storage/netlify-database/backup-and-recovery.md": "# Backup\n\nNo table." }));
    expect(r.found).toBe(false);
    expect(await getLandingCard(db)).toBeNull();
  });
});

describe("loadLandingCard", () => {
  it("reads the live pages only when the last check is older than a day", async () => {
    const db = await testDb();
    let fetches = 0;
    const counting = { ...opts(), fetchImpl: ((...a: Parameters<typeof fetch>) => {
      fetches++;
      return routes()(...a);
    }) as typeof fetch };
    const t = Date.now();
    await loadLandingCard(db, counting, () => t);
    const first = fetches;
    expect(first).toBeGreaterThan(0);
    await loadLandingCard(db, counting, () => t + 3600_000);
    expect(fetches).toBe(first);
    await loadLandingCard(db, counting, () => t + 25 * 3600_000);
    expect(fetches).toBeGreaterThan(first);
    await db.close();
  });

  it("returns null and does not throw when nothing can be read and nothing is stored", async () => {
    const db = await testDb();
    const dead = { ...opts(), fetchImpl: (async () => { throw new Error("offline"); }) as typeof fetch };
    expect(await loadLandingCard(db, dead)).toBeNull();
    await db.close();
  });
});

describe("getCensusNumbers", () => {
  it("is all zero on an empty database", async () => {
    const db = await testDb();
    expect(await getCensusNumbers(db)).toEqual({ sites: 0, pagesRead: 0, facts: 0, pairs: 0 });
    await db.close();
  });
  it("does not count the facts the landing card stores", async () => {
    const db = await testDb();
    await refreshLanding(db, opts());
    const n = await getCensusNumbers(db);
    expect(n.facts).toBe(0);
    expect(n.pagesRead).toBe(3);
    await db.close();
  });
});
