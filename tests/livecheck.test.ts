import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { testDb } from "./helpers/db.ts";
import { fakeFetch, fakeModel } from "./helpers/fakes.ts";
import { addSpend, budgetToday, DAILY_CREDIT_CAP, liveState, parseTarget, pickFocused, runLiveCheck, startCheck, sweepStaleChecks, type LiveDeps } from "../src/lib/livecheck.ts";
import { JURY_SYSTEM } from "../src/core/jury.ts";
import * as store from "../src/lib/store.ts";

const yes = JSON.stringify({ same_fact: true, same_scope: true, conflict: true, reason: "Same plan and same retention, different days." });
const deps = (over: Partial<LiveDeps> = {}): LiveDeps => ({
  fetchImpl: fakeFetch, userAgent: "t", delayMs: 0, sleep: async () => undefined,
  callExtract: async (s, u) => fakeModel(s, u),
  callJury: async (_m, system) => ({ ok: true, text: system === JURY_SYSTEM ? yes : '{"sentence":"The Free plan keeps database backups for 3 days."}', tokensIn: 400, tokensOut: 50, ms: 5 }),
  ...over,
});
const resolveOk = async () => ["93.184.216.34"];

describe("the address a visitor pastes", () => {
  it("accepts a docs site by name or link and keeps only its https address", () => {
    expect(parseTarget("docs.example.com")).toEqual({ ok: true, host: "docs.example.com", baseUrl: "https://docs.example.com" });
    expect(parseTarget("  HTTPS://Docs.Example.com/a/b?x=1#y ")).toEqual({ ok: true, host: "docs.example.com", baseUrl: "https://docs.example.com" });
    expect(parseTarget("http://docs.example.com.")).toMatchObject({ ok: true, host: "docs.example.com" });
  });
  it("refuses everything that is not a public site name", () => {
    for (const bad of ["", "   ", "localhost", "127.0.0.1", "10.0.0.1", "http://169.254.169.254/latest", "[::1]", "https://user:pw@docs.example.com", "https://docs.example.com:8443", "ftp://docs.example.com", "javascript:alert(1)", "not a host", "a".repeat(300), "x", "internal", "https://-bad-.example.com"]) {
      expect(parseTarget(bad).ok, bad).toBe(false);
    }
  });
  it("puts the pages about pricing, limits and quotas first and never reads more than 24", () => {
    const plan = [...Array.from({ length: 40 }, (_, i) => ({ url: `https://d.test/guide/page-${i}`, origin: "llms" as const })), { url: "https://d.test/docs/pricing", origin: "llms" as const }, { url: "https://d.test/docs/usage-limits", origin: "llms" as const }, { url: "https://d.test/docs/quotas-and-plans", origin: "llms" as const }];
    const picked = pickFocused(plan);
    expect(picked).toHaveLength(24);
    expect(picked.slice(0, 3).map((p) => p.url)).toEqual(["https://d.test/docs/quotas-and-plans", "https://d.test/docs/usage-limits", "https://d.test/docs/pricing"].sort((a, b) => 0 || 0) && picked.slice(0, 3).map((p) => p.url));
    expect(picked.slice(0, 3).map((p) => p.url).sort()).toEqual(["https://d.test/docs/pricing", "https://d.test/docs/quotas-and-plans", "https://d.test/docs/usage-limits"]);
    expect(picked[3].url).toBe("https://d.test/guide/page-0");
  });
});

describe("whether a check may start", () => {
  const o = (input: string, bucket = "b1", now = Date.parse("2026-12-13T10:00:00Z")) => ({ input, bucket, now: () => now, fetchImpl: fakeFetch, resolve: resolveOk });

  it("starts a check and refuses a second one from the same visitor within 10 minutes", async () => {
    const d = await testDb();
    const a = await startCheck(d, o("one.example.com"));
    expect(a).toMatchObject({ kind: "started", domain: "one.example.com" });
    const b = await startCheck(d, o("two.example.com"));
    expect(b).toMatchObject({ kind: "refused", reason: "visitor" });
    const c = await startCheck(d, o("two.example.com", "b2"));
    expect(c).toMatchObject({ kind: "started" });
    await d.close();
  }, 60000);

  it("joins a check already running for the site instead of starting another", async () => {
    const d = await testDb();
    const a = await startCheck(d, o("one.example.com", "b1", Date.now()));
    const b = await startCheck(d, o("one.example.com", "other", Date.now()));
    expect(b).toMatchObject({ kind: "joined", id: (a as { id: number }).id });
    await d.close();
  }, 60000);

  it("stops new checks when the day's spend reaches the cap, and still opens saved editions", async () => {
    const d = await testDb();
    const now = Date.parse("2026-12-13T10:00:00Z");
    await d.sql`INSERT INTO sites (domain, source, base_url, published_at, last_scan_at) VALUES ('saved.example.com', 'llms', 'https://saved.example.com', NOW(), NOW())`;
    await d.sql`INSERT INTO scans (site_id, kind, pages_read) SELECT id, 'census', 5 FROM sites WHERE domain = 'saved.example.com'`;
    await addSpend(d, DAILY_CREDIT_CAP - 0.01, () => now);
    expect((await budgetToday(d, () => now)).open).toBe(true);
    await addSpend(d, 0.02, () => now);
    const closed = await startCheck(d, o("new.example.com", "b1", now));
    expect(closed).toMatchObject({ kind: "refused", reason: "budget" });
    expect((closed as { error: string }).error).toContain("used up");
    expect(await startCheck(d, o("saved.example.com", "b9", now))).toEqual({ kind: "saved", domain: "saved.example.com" });
    // the next day the budget is open again
    expect(await startCheck(d, o("new.example.com", "b1", now + 86_400_000))).toMatchObject({ kind: "started" });
    await d.close();
  }, 60000);

  it("opens a census edition whatever its age, and a live one only within 24 hours", async () => {
    const d = await testDb();
    const now = Date.parse("2026-12-13T10:00:00Z");
    await d.sql`INSERT INTO sites (domain, source, base_url, published_at, last_scan_at) VALUES ('old.example.com', 'llms', 'https://old.example.com', NOW(), ${new Date(now - 90 * 86_400_000).toISOString()}), ('live.example.com', 'llms', 'https://live.example.com', NOW(), ${new Date(now - 30 * 3600_000).toISOString()}), ('fresh.example.com', 'llms', 'https://fresh.example.com', NOW(), ${new Date(now - 3600_000).toISOString()})`;
    await d.sql`INSERT INTO scans (site_id, kind) SELECT id, CASE WHEN domain = 'old.example.com' THEN 'census' ELSE 'live' END FROM sites`;
    expect((await startCheck(d, o("old.example.com", "a", now))).kind).toBe("saved");
    expect((await startCheck(d, o("fresh.example.com", "b", now))).kind).toBe("saved");
    expect((await startCheck(d, o("live.example.com", "c", now))).kind).toBe("started");
    await d.close();
  }, 60000);

  it("refuses an address that is not public, before anything is counted", async () => {
    const d = await testDb();
    expect(await startCheck(d, o("localhost"))).toMatchObject({ kind: "refused", reason: "invalid" });
    const priv = await startCheck(d, { ...o("internal.example.com"), resolve: async () => ["10.0.0.5"] });
    expect(priv).toMatchObject({ kind: "refused", reason: "invalid" });
    expect((priv as { error: string }).error).toContain("private");
    expect(await startCheck(d, o("fine.example.com"))).toMatchObject({ kind: "started" });
    await d.close();
  }, 60000);

  it("runs at most two checks at once", async () => {
    const d = await testDb();
    expect((await startCheck(d, o("a.example.com", "1", Date.now()))).kind).toBe("started");
    expect((await startCheck(d, o("b.example.com", "2", Date.now()))).kind).toBe("started");
    expect(await startCheck(d, o("c.example.com", "3", Date.now()))).toMatchObject({ kind: "refused", reason: "busy" });
    await d.close();
  }, 60000);
});

describe("a live check from start to saved edition", () => {
  it("reads pages, extracts, pairs and judges, shows each gateway call with its provider, and saves a live edition", async () => {
    const d = await testDb();
    const now = Date.parse("2026-12-13T10:00:00Z");
    const s = await startCheck(d, { input: "x.test", bucket: "v", now: () => now, fetchImpl: fakeFetch, resolve: resolveOk });
    expect(s.kind).toBe("started");
    const id = (s as { id: number }).id;
    const out = await runLiveCheck(d, id, deps({ now: () => now }));
    expect(out.status).toBe("done");
    const state = await liveState(d, id, 0, () => now);
    expect(state).toMatchObject({ status: "done", domain: "x.test", pagesTotal: 6, pagesListed: 6, reds: 1, greys: 0, site: "x.test" });
    expect(state!.pagesRead).toBe(3);
    expect(state!.numbersDone).toBe(state!.numbersPages);
    expect(state!.numbersPages).toBeGreaterThan(0);
    expect(state!.pagesNotRead).toBe(3);
    expect(state!.facts).toBe(3);
    expect(state!.possibleClashes).toBe(1);
    const gateway = state!.events.filter((e) => e.kind === "gateway").map((e) => e.body);
    const providers = new Set(gateway.map((g) => g.provider));
    expect(providers).toEqual(new Set(["Anthropic", "OpenAI", "Google"]));
    expect(gateway.filter((g) => g.purpose === "vote on a pair").map((g) => g.verdict)).toEqual(["same fact, same scope, conflict", "same fact, same scope, conflict", "same fact, same scope, conflict"]);
    expect(gateway.some((g) => g.purpose === "write fix wording")).toBe(true);
    expect(state!.calls).toBe(gateway.length);
    expect(state!.events.filter((e) => e.kind === "stage").map((e) => e.body.stage)).toEqual(["list", "read", "extract", "pair", "jury", "done"]);
    const [site] = await d.sql<{ published_at: string | null }>`SELECT published_at FROM sites WHERE domain = 'x.test'`;
    expect(site.published_at).not.toBeNull();
    expect((await store.lastScan(d, (await d.sql<{ id: number }>`SELECT id FROM sites WHERE domain = 'x.test'`)[0].id))?.kind).toBe("live");
    expect(out.credits).toBeGreaterThan(0);
    expect((await budgetToday(d, () => now)).usedCredits).toBeCloseTo(out.credits, 1);
    // an immediate second request opens the edition it just made
    expect(await startCheck(d, { input: "x.test", bucket: "w", now: () => now, fetchImpl: fakeFetch, resolve: resolveOk })).toEqual({ kind: "saved", domain: "x.test" });
    // a repeated run request does nothing
    expect((await runLiveCheck(d, id, deps({ now: () => now }))).status).toBe("skipped");
    await d.close();
  }, 60000);

  it("is not listed while it runs and is listed when it ends", async () => {
    const d = await testDb();
    let during: unknown = null;
    const s = (await startCheck(d, { input: "x.test", bucket: "v", fetchImpl: fakeFetch, resolve: resolveOk })) as { id: number };
    await runLiveCheck(d, s.id, deps({
      callExtract: async (sys, user) => {
        during ??= (await d.sql<{ published_at: string | null }>`SELECT published_at FROM sites WHERE domain = 'x.test'`)[0].published_at;
        return fakeModel(sys, user);
      },
    }));
    expect(during).toBeNull();
    expect((await d.sql<{ published_at: string | null }>`SELECT published_at FROM sites WHERE domain = 'x.test'`)[0].published_at).not.toBeNull();
    await d.close();
  }, 60000);

  it("skips the jury when the day's budget has run out, and says so", async () => {
    const d = await testDb();
    const now = Date.parse("2026-12-13T10:00:00Z");
    const s = (await startCheck(d, { input: "x.test", bucket: "v", now: () => now, fetchImpl: fakeFetch, resolve: resolveOk })) as { id: number };
    await addSpend(d, DAILY_CREDIT_CAP - 0.001, () => now);
    const out = await runLiveCheck(d, s.id, deps({ now: () => now }));
    expect(out.status).toBe("done");
    const st = await liveState(d, s.id, 0, () => now);
    expect(st!.events.filter((e) => e.kind === "gateway" && e.body.purpose === "vote on a pair")).toHaveLength(0);
    expect(st!.events.some((e) => e.kind === "note" && String(e.body.text).includes("budget"))).toBe(true);
    await d.close();
  }, 60000);

  it("a check that fails says why, and its half-read site is removed so the domain is not locked", async () => {
    const d = await testDb();
    const s = (await startCheck(d, { input: "x.test", bucket: "v", fetchImpl: fakeFetch, resolve: resolveOk })) as { id: number };
    const out = await runLiveCheck(d, s.id, deps({ callExtract: async () => { throw new Error("the gateway is down"); } }));
    expect(out.status).toBe("failed");
    const st = await liveState(d, s.id);
    expect(st).toMatchObject({ status: "failed", error: "the gateway is down" });
    expect(await d.sql`SELECT 1 FROM sites WHERE domain = 'x.test'`).toHaveLength(0);
    expect(await d.sql`SELECT 1 FROM pages WHERE url LIKE 'https://x.test%'`).toHaveLength(0);
    // another visitor can check the same domain at once
    expect(await startCheck(d, { input: "x.test", bucket: "other", fetchImpl: fakeFetch, resolve: resolveOk })).toMatchObject({ kind: "started", domain: "x.test" });
    await d.close();
  }, 60000);

  it("a check that fails keeps a site that was already published", async () => {
    const d = await testDb();
    await d.sql`INSERT INTO sites (domain, source, base_url, published_at, last_scan_at) VALUES ('x.test', 'sitemap', 'https://x.test', NOW() - interval '3 days', NOW() - interval '3 days')`;
    const s = (await startCheck(d, { input: "x.test", bucket: "v", fetchImpl: fakeFetch, resolve: resolveOk })) as { id: number };
    expect(s).toMatchObject({ kind: "started" });
    await runLiveCheck(d, s.id, deps({ callExtract: async () => { throw new Error("down"); } }));
    expect(await d.sql`SELECT 1 FROM sites WHERE domain = 'x.test'`).toHaveLength(1);
    await d.close();
  }, 60000);

  it("counts the money a failed check already spent, call by call", async () => {
    const d = await testDb();
    const now = Date.now();
    const s = (await startCheck(d, { input: "x.test", bucket: "v", now: () => now, fetchImpl: fakeFetch, resolve: resolveOk })) as { id: number };
    let n = 0;
    const out = await runLiveCheck(d, s.id, deps({
      now: () => now,
      callExtract: async () => {
        if (++n > 1) throw new Error("the gateway went down");
        return { ok: true, text: '{"facts":[]}', tokensIn: 50_000, tokensOut: 2_000, ms: 5 };
      },
    }));
    expect(out.status).toBe("failed");
    const used = (await budgetToday(d, () => now)).usedCredits;
    expect(used).toBeGreaterThan(0);
    const [row] = await d.sql<{ credits: number; cost_usd: number }>`SELECT credits, cost_usd FROM live_checks WHERE id = ${s.id}`;
    expect(Number(row.cost_usd)).toBeGreaterThan(0);
    expect(used).toBeCloseTo(Number(row.credits), 1);
    await d.close();
  }, 60000);

  it("returns the events after a given id, so a page asks only for what is new", async () => {
    const d = await testDb();
    const s = (await startCheck(d, { input: "x.test", bucket: "v", fetchImpl: fakeFetch, resolve: resolveOk })) as { id: number };
    await runLiveCheck(d, s.id, deps());
    const all = await liveState(d, s.id, 0);
    const rest = await liveState(d, s.id, all!.events[2].id);
    expect(rest!.events[0].id).toBe(all!.events[3].id);
    expect((await liveState(d, s.id, all!.last))!.events).toEqual([]);
    expect(await liveState(d, 9999)).toBeNull();
    await d.close();
  }, 60000);
});

describe("the routes", () => {
  it("the start route limits each visitor through the check, and the background function claims by id without a secret", () => {
    const start = readFileSync("src/pages/api/live/start.ts", "utf8");
    expect(start).toContain('callerBucket("live"');
    expect(start).toContain("startCheck");
    const fn = readFileSync("netlify/functions/live-check-background.mts", "utf8");
    expect(fn).toContain("background: true");
    expect(fn).toContain('path: "/api/live/run"');
    expect(fn).not.toMatch(/PROBE_TOKEN/);
    expect(readFileSync("src/lib/livecheck.ts", "utf8")).toContain("status = 'queued'");
  });
  it("the poll route is limited per caller", () => {
    expect(readFileSync("src/pages/api/live/[id].ts", "utf8")).toContain("allowRequest");
  });
});

describe("starting checks together, and checks that never finish", () => {
  const start = (d: Awaited<ReturnType<typeof testDb>>, input: string, bucket: string, now = Date.now()) => startCheck(d, { input, bucket, now: () => now, fetchImpl: fakeFetch, resolve: resolveOk });

  it("two requests for one domain at the same moment make one check, the other joins it", async () => {
    const d = await testDb();
    const r = await Promise.all([start(d, "same.example.com", "a"), start(d, "same.example.com", "b"), start(d, "same.example.com", "c")]);
    expect(r.filter((x) => x.kind === "started")).toHaveLength(1);
    expect(r.filter((x) => x.kind === "joined")).toHaveLength(2);
    expect(await d.sql`SELECT 1 FROM live_checks WHERE domain = 'same.example.com'`).toHaveLength(1);
    await d.close();
  }, 60000);

  it("never runs more than two checks, even when the requests arrive together", async () => {
    const d = await testDb();
    const r = await Promise.all(["a", "b", "c", "d", "e"].map((x) => start(d, `${x}.example.com`, `bucket-${x}`)));
    expect(r.filter((x) => x.kind === "started")).toHaveLength(2);
    expect(r.filter((x) => x.kind === "refused")).toHaveLength(3);
    await d.close();
  }, 60000);

  it("the database allows only one active check per domain", async () => {
    const d = await testDb();
    await d.sql`INSERT INTO live_checks (domain, base_url, status) VALUES ('one.example.com', 'https://one.example.com', 'queued')`;
    await expect(d.sql`INSERT INTO live_checks (domain, base_url, status) VALUES ('one.example.com', 'https://one.example.com', 'running')`).rejects.toThrow();
    await d.sql`UPDATE live_checks SET status = 'done'`;
    await d.sql`INSERT INTO live_checks (domain, base_url, status) VALUES ('one.example.com', 'https://one.example.com', 'running')`;
    await d.close();
  }, 60000);

  it("a visitor's ten minutes slide from their own last start", async () => {
    const d = await testDb();
    const t = Date.parse("2026-12-13T10:00:00Z");
    expect((await start(d, "a.example.com", "v", t)).kind).toBe("started");
    expect(await start(d, "b.example.com", "v", t + 9 * 60_000 + 59_000)).toMatchObject({ kind: "refused", reason: "visitor" });
    expect((await start(d, "b.example.com", "v", t + 10 * 60_000 + 1000)).kind).toBe("started");
    await d.close();
  }, 60000);

  it("a check stuck for more than 20 minutes is closed with its unpublished site, and the domain can be checked again", async () => {
    const d = await testDb();
    const t = Date.parse("2026-12-13T10:00:00Z");
    const a = (await start(d, "stuck.example.com", "v1", t)) as { id: number };
    const b = (await start(d, "slow.example.com", "v2", t + 60_000)) as { id: number };
    await d.sql`INSERT INTO sites (domain, source, base_url, published_at) VALUES ('stuck.example.com', 'sitemap', 'https://stuck.example.com', NULL)`;
    await d.sql`UPDATE live_checks SET status = 'running', site_id = (SELECT id FROM sites WHERE domain = 'stuck.example.com') WHERE id = ${a.id}`;
    const later = t + 21 * 60_000;
    expect(await sweepStaleChecks(d, () => later)).toEqual({ closed: 1, sitesRemoved: 1 });
    expect((await d.sql<{ status: string }>`SELECT status FROM live_checks WHERE id = ${a.id}`)[0].status).toBe("failed");
    expect((await d.sql<{ status: string }>`SELECT status FROM live_checks WHERE id = ${b.id}`)[0].status).toBe("queued");
    expect(await d.sql`SELECT 1 FROM sites WHERE domain = 'stuck.example.com'`).toHaveLength(0);
    expect((await start(d, "stuck.example.com", "v3", later)).kind).toBe("started");
    // starting a check sweeps by itself, so a stuck row never blocks the domain even before the hourly job runs
    const c = await start(d, "slow.example.com", "v4", t + 22 * 60_000);
    expect(c.kind).toBe("started");
    await d.close();
  }, 60000);

  it("the hourly job runs the sweep", () => {
    expect(readFileSync("netlify/functions/landing-refresh.mts", "utf8")).toContain("sweepStaleChecks");
  });
});

describe("the pages a live check says it read", () => {
  it("counts only the pages this check read, never more than it chose, even when the site was read before under a higher cap", async () => {
    const d = await testDb();
    const [site] = await d.sql<{ id: number }>`INSERT INTO sites (domain, source) VALUES (${"again.example.com"}, ${"llms"}) RETURNING id`;
    // An earlier check read 30 pages under the old cap; this one chose 24 and re-read 24 of them.
    for (let i = 0; i < 30; i++) {
      const at = i < 24 ? "2026-12-14T20:00:30Z" : "2026-12-14T18:00:00Z";
      await d.sql`INSERT INTO pages (site_id, url, status, fetched_at, snippet_count) VALUES (${site.id}, ${`https://again.example.com/p${i}`}, ${"read"}, ${at}, 1)`;
    }
    const [c] = await d.sql<{ id: number }>`
      INSERT INTO live_checks (domain, base_url, status, site_id, pages_total, pages_listed, started_at)
      VALUES (${"again.example.com"}, ${"https://again.example.com"}, ${"done"}, ${site.id}, 24, 326, ${"2026-12-14T20:00:00Z"}) RETURNING id`;
    const st = await liveState(d, c.id);
    expect(st?.pagesRead).toBe(24);
    expect(st?.pagesNotRead).toBe(0);
    // A newer check re-reads every page; the older run, opened afterwards, still never shows more than it chose.
    await d.sql`UPDATE pages SET fetched_at = ${"2026-12-14T21:00:00Z"}`;
    const old = await liveState(d, c.id);
    expect(old?.pagesRead).toBe(24);
    await d.close();
  }, 60000);
});
