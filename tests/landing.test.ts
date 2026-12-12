import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildRound, dayValues, getCensusNumbers, getLandingCard, landingDue, lastLandingCheck, loadLandingCard, refreshLanding, refreshLandingIfDue, SOURCES } from "../src/lib/landing.ts";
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

  it("keeps the card when the figure is no longer on a page", async () => {
    await refreshLanding(db, opts());
    const before = JSON.stringify(await getLandingCard(db));
    const r = await refreshLanding(db, opts({ "https://docs.netlify.com/build/data-and-storage/netlify-database/backup-and-recovery.md": "# Backup\n\nNo table." }));
    expect(r.found).toBe(false);
    expect(JSON.stringify(await getLandingCard(db))).toBe(before);
  });

  it("keeps the card when the database write fails part way", async () => {
    await refreshLanding(db, opts());
    const quotes = async () => { const c = await getLandingCard(db); return JSON.stringify([c?.a.quote, c?.b.quote, c?.c?.quote]); };
    const before = await quotes();
    // A statement that fails after the pages were read: the stored card must not change and the run must be logged.
    const broken = { sql: ((s: TemplateStringsArray, ...v: unknown[]) => (s.join("?").includes("WITH input AS") ? Promise.reject(new Error("write failed")) : db.sql(s, ...v))) as typeof db.sql };
    const r = await refreshLanding(broken, opts());
    expect(r.found).toBe(false);
    expect(await quotes()).toBe(before);
    expect(before).toContain("7-day");
    const [run] = await db.sql<{ stats: { error?: string } }>`SELECT stats FROM runs WHERE stage = 'landing' ORDER BY id DESC LIMIT 1`;
    expect(run.stats.error).toBe("write failed");
  });

  it("replaces the rows in one write and leaves no old code facts behind", async () => {
    await refreshLanding(db, opts());
    const [n] = await db.sql<{ n: number }>`SELECT count(*)::int AS n FROM facts WHERE model = 'code'`;
    expect(n.n).toBe(3);
  });
});

describe("loadLandingCard", () => {
  it("only reads the database: no page is fetched for a view", async () => {
    const db = await testDb();
    let fetches = 0;
    await refreshLanding(db, { ...opts(), fetchImpl: ((...a: Parameters<typeof fetch>) => { fetches++; return routes()(...a); }) as typeof fetch });
    const afterRefresh = fetches;
    for (let i = 0; i < 3; i++) expect(await loadLandingCard(db)).not.toBeNull();
    expect(fetches).toBe(afterRefresh);
    await db.close();
  });

  it("returns null and does not throw when nothing is stored", async () => {
    const db = await testDb();
    expect(await loadLandingCard(db)).toBeNull();
    await db.close();
  });
});

describe("landingDue and the scheduled refresh", () => {
  const down = (over = {}) => opts({ "https://docs.netlify.com/manage/billing/billing-for-credit-based-plans/credit-based-pricing-plans.md": 503, ...over });
  it("is due on an empty database and not for a day after a good read", async () => {
    const db = await testDb();
    const t = Date.now();
    expect(await landingDue(db, () => t)).toBe(true);
    await refreshLandingIfDue(db, opts(), () => t);
    expect(await landingDue(db, () => t + 3600_000)).toBe(false);
    expect(await landingDue(db, () => t + 19 * 3600_000)).toBe(false);
    expect(await landingDue(db, () => t + 21 * 3600_000)).toBe(true);
    expect(await landingDue(db, () => t + 23 * 3600_000)).toBe(true);
    await db.close();
  });
  it("waits longer after each failed attempt in a row", async () => {
    const db = await testDb();
    const t = Date.now();
    await refreshLanding(db, down());
    expect(await landingDue(db, () => t + 30 * 60_000)).toBe(false);
    expect(await landingDue(db, () => t + 90 * 60_000)).toBe(true);
    await refreshLanding(db, down());
    expect(await landingDue(db, () => t + 90 * 60_000)).toBe(false);
    expect(await landingDue(db, () => t + 150 * 60_000)).toBe(true);
    await db.close();
  });
  it("does not fetch while backing off", async () => {
    const db = await testDb();
    await refreshLanding(db, down());
    let fetches = 0;
    const counting = { ...opts(), fetchImpl: ((...a: Parameters<typeof fetch>) => { fetches++; return routes()(...a); }) as typeof fetch };
    expect(await refreshLandingIfDue(db, counting, () => Date.now() + 60_000)).toBeNull();
    expect(fetches).toBe(0);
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

describe("the landing refresh schedule", () => {
  it("runs every hour, so a daily read is renewed after 20 hours and a back-off step of 1 hour can act", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("netlify/functions/landing-refresh.mts", "utf8");
    expect(src).toContain('schedule: "@hourly"');
    expect(src).not.toContain("@daily");
  });
  it("after three failures in a row waits 4 hours, then 8 hours after a fourth", async () => {
    const db = await testDb();
    const t = Date.now();
    const down = opts({ "https://docs.netlify.com/manage/billing/billing-for-credit-based-plans/credit-based-pricing-plans.md": 503 });
    for (let i = 0; i < 3; i++) await refreshLanding(db, down);
    expect(await landingDue(db, () => t + 3 * 3600_000)).toBe(false);
    expect(await landingDue(db, () => t + 5 * 3600_000)).toBe(true);
    await refreshLanding(db, down);
    expect(await landingDue(db, () => t + 7 * 3600_000)).toBe(false);
    expect(await landingDue(db, () => t + 9 * 3600_000)).toBe(true);
    await db.close();
  });
});

describe("rule: a schedule and its due-check are designed together", () => {
  it("every back-off step and the renewal age are whole numbers of the schedule's interval, and a step never waits less than one run", async () => {
    const { readFileSync } = await import("node:fs");
    const { REFRESH_AFTER_MS } = await import("../src/lib/landing.ts");
    const schedule = /schedule: "(@\w+)"/.exec(readFileSync("netlify/functions/landing-refresh.mts", "utf8"))?.[1];
    const interval = ({ "@hourly": 3600_000, "@daily": 86_400_000 } as Record<string, number>)[schedule ?? ""];
    expect(interval).toBeDefined();
    // The renewal age must be shorter than twice the interval times the cadence wanted (about a day): a daily read must not skip a day.
    expect(REFRESH_AFTER_MS).toBeLessThan(24 * 3600_000);
    expect(REFRESH_AFTER_MS).toBeGreaterThanOrEqual(interval);
    expect(REFRESH_AFTER_MS % interval).toBe(0);
    const db = await testDb();
    const down = opts({ "https://docs.netlify.com/manage/billing/billing-for-credit-based-plans/credit-based-pricing-plans.md": 503 });
    const expectedHours = [1, 2, 4, 8, 12, 12];
    for (const [i, hours] of expectedHours.entries()) {
      await refreshLanding(db, down);
      const t = Date.now();
      expect(hours * 3600_000 % interval, `step ${i + 1}`).toBe(0);
      expect(await landingDue(db, () => t + (hours * 3600_000 - 600_000)), `before step ${i + 1}`).toBe(false);
      expect(await landingDue(db, () => t + (hours * 3600_000 + interval)), `after step ${i + 1}`).toBe(true);
    }
    await db.close();
  });
});

describe("attack: hourly cron ticks with run end times a few seconds after the tick", () => {
  const insertRun = async (db: Awaited<ReturnType<typeof testDb>>, endedMs: number, failed: boolean) =>
    db.sql`INSERT INTO runs (stage, census, started, ended, stats) VALUES ('landing', FALSE, ${new Date(endedMs - 5000).toISOString()}, ${new Date(endedMs).toISOString()}, ${JSON.stringify(failed ? { error: "down" } : { found: true })}::jsonb)`;
  const HOUR = 3600_000;
  it("lands retries on ticks 1, 2, 4, 8, 12 and 12 hours apart when every read fails", async () => {
    const db = await testDb();
    const t0 = Date.UTC(2026, 11, 12, 0, 0, 0);
    const ran: number[] = [];
    for (let k = 0; k <= 45; k++) {
      const tick = t0 + k * HOUR;
      if (await landingDue(db, () => tick)) {
        ran.push(k);
        await insertRun(db, tick + 7000, true);
      }
    }
    expect(ran.slice(1).map((k, i) => k - ran[i])).toEqual([1, 2, 4, 8, 12, 12]);
    await db.close();
  });
  it("renews a good read at the first tick after 20 hours, and at no earlier tick", async () => {
    const db = await testDb();
    const t0 = Date.UTC(2026, 11, 12, 0, 0, 0);
    await insertRun(db, t0 + 9000, false);
    const ran: number[] = [];
    for (let k = 1; k <= 60; k++) {
      const tick = t0 + k * HOUR;
      if (await landingDue(db, () => tick)) {
        ran.push(k);
        await insertRun(db, tick + 9000, false);
      }
    }
    expect(ran.slice(0, 3)).toEqual([20, 40, 60]);
    await db.close();
  });
});

describe("a refresh leaves a fact that is still hidden in an open copy hidden", () => {
  it("does not clear its batch tag, and does not remove the page's other facts or the featured rows", async () => {
    const d = await testDb();
    await refreshLanding(d, opts());
    const [b] = await d.sql<{ id: number }>`INSERT INTO import_batches (source) VALUES ('x') RETURNING id`;
    await d.sql`UPDATE facts SET import_batch = ${b.id} WHERE id = (SELECT min(id) FROM facts WHERE model = 'code')`;
    const before = await d.sql<{ n: number }>`SELECT count(*)::int AS n FROM facts`;
    const feat = JSON.stringify(await d.sql`SELECT slot, fact_id FROM featured ORDER BY slot`);
    await refreshLanding(d, opts());
    expect((await d.sql<{ n: number }>`SELECT count(*)::int AS n FROM facts WHERE import_batch IS NOT NULL`)[0].n).toBe(1);
    expect((await d.sql<{ n: number }>`SELECT count(*)::int AS n FROM facts`)[0].n).toBe(before[0].n);
    expect(JSON.stringify(await d.sql`SELECT slot, fact_id FROM featured ORDER BY slot`)).toBe(feat);
    await d.close();
  }, 60000);
});
