import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MODEL_KEY } from "../src/lib/extract.ts";
import { juryOrder, pageCapFrom, runCrawl, runExtract, runJury, runPair, runRecord, userAgent } from "../src/lib/engine.ts";
import { JURY_MEMBERS, STRONG_MEMBERS } from "../src/core/jury.ts";
import * as store from "../src/lib/store.ts";
import { testDb } from "./helpers/db.ts";
import { fakeFetch, fakeModel } from "./helpers/fakes.ts";
import { exportRows, importRows, manifest, TABLES } from "../src/lib/transfer.ts";

let modelCalls = 0;
const countedModel = async (system: string, user: string) => {
  modelCalls++;
  return fakeModel(system, user);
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
    const r = await runExtract(db, { siteId, model, call: countedModel, budgetUsd: 1, sleep: noSleep });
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
    const r = await runExtract(db, { siteId, model, call: countedModel, budgetUsd: 1, sleep: noSleep });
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
    const r = await runExtract(db2, { siteId: crawl.siteId, model, call: countedModel, budgetUsd: 0, sleep: noSleep });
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
    const r = await runRecord(db3, [page], { model, call: countedModel, budgetUsd: 1, sleep: noSleep });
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
    await runRecord(db3, [page], { model, call: countedModel, budgetUsd: 1, sleep: noSleep });
    const before = modelCalls;
    const again = await runRecord(db3, [page], { model, call: countedModel, budgetUsd: 1, sleep: noSleep });
    expect(modelCalls).toBe(before);
    expect(again.tokensIn).toBe(0);
    await db3.close();
  });

  it("stops at the budget and says so", async () => {
    const db3 = await testDb();
    const r = await runRecord(db3, [page], { model, call: countedModel, budgetUsd: 0, sleep: noSleep });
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
    await runExtract(dbf, { siteId: crawl.siteId, model, call: countedModel, budgetUsd: 1, sleep: noSleep });
    const none = await runExtract(dbf, { siteId: crawl.siteId, model, call: countedModel, budgetUsd: 1, sleep: noSleep });
    expect(none.pagesProcessed).toBe(0);
    const before = modelCalls;
    const again = await runExtract(dbf, { siteId: crawl.siteId, model, call: countedModel, budgetUsd: 1, sleep: noSleep, force: true });
    expect(again.pagesProcessed).toBeGreaterThan(0);
    expect(modelCalls).toBe(before);
    await dbf.close();
  });
});

describe("jury stage", () => {
  const model = "claude-haiku-5-5";
  const yes = JSON.stringify({ same_fact: true, same_scope: true, conflict: true, reason: "Same plan and same retention, different days." });
  const no = JSON.stringify({ same_fact: true, same_scope: false, conflict: false, reason: "Different plans." });
  let seen: string[] = [];
  const jurors = (answers: Record<string, string>) => async (member: { id: string }, system: string, user: string) => {
    seen.push(`${member.id}:${system.startsWith("You compare") ? "vote" : "fix"}`);
    const text = system.startsWith("You compare") ? answers[member.id] : '{"sentence":"The Free plan keeps database backups for 3 days."}';
    return { ok: true, text, tokensIn: 400, tokensOut: 50, ms: 5 };
  };
  const members = JURY_MEMBERS;

  it("turns a pair into a red card when two of three agree, with votes, a fix sentence and a scan", async () => {
    seen = [];
    const r = await runJury(db, siteId, model, { members, call: jurors({ claude: yes, gpt: yes, gemini: no }), budgetUsd: 1, sleep: noSleep });
    expect(r).toMatchObject({ pairsQueued: 1, pairsJudged: 1, pairsLeft: 0, reds: 1, strongReds: 0, greys: 0, fixes: 1, stoppedBecause: "done" });
    expect(seen.filter((s) => s.endsWith("vote"))).toHaveLength(3);
    const clashes = await store.listClashes(db, siteId);
    expect(clashes).toHaveLength(1);
    expect(clashes[0]).toMatchObject({ verdict: "red", strength: "2of3", agreeing: 2, voted: 3, handChecked: false, fixSide: "b" });
    expect(clashes[0].fixText).toContain("3 days");
    expect(clashes[0].votes.map((v) => v.model).sort()).toEqual(["claude-haiku-5-5", "gemini-3.8-flash", "gpt-5.4-nano"]);
    const scan = await store.lastScan(db, siteId);
    expect(scan).toMatchObject({ reds: 1, greys: 0 });
    expect(scan!.credits).toBeGreaterThan(0);
  });

  it("does not judge a pair twice and does not ask again", async () => {
    seen = [];
    const r = await runJury(db, siteId, model, { members, call: jurors({ claude: yes, gpt: yes, gemini: yes }), budgetUsd: 1, sleep: noSleep });
    expect(r.pairsQueued).toBe(0);
    expect(seen).toEqual([]);
  });

  it("marks a pair grey when fewer than two agree and writes no fix", async () => {
    const db2 = await testDb();
    const crawl = await runCrawl(db2, { baseUrl: "https://x.test", census: true, cap: 60, userAgent: "ua", fetchImpl: fakeFetch, sleep: noSleep, delayMs: 0 });
    await runExtract(db2, { siteId: crawl.siteId, model, call: countedModel, budgetUsd: 1, sleep: noSleep });
    await runPair(db2, crawl.siteId, model);
    const r = await runJury(db2, crawl.siteId, model, { members, call: jurors({ claude: yes, gpt: no, gemini: no }), budgetUsd: 1, sleep: noSleep });
    expect(r).toMatchObject({ reds: 0, greys: 1, fixes: 0 });
    const [c] = await store.listClashes(db2, crawl.siteId);
    expect(c).toMatchObject({ verdict: "grey", strength: null, fixText: null, handChecked: false });
    await db2.close();
  });

  it("leaves pairs waiting when the budget is spent, and says how many", async () => {
    const db2 = await testDb();
    const crawl = await runCrawl(db2, { baseUrl: "https://x.test", census: true, cap: 60, userAgent: "ua", fetchImpl: fakeFetch, sleep: noSleep, delayMs: 0 });
    await runExtract(db2, { siteId: crawl.siteId, model, call: countedModel, budgetUsd: 1, sleep: noSleep });
    await runPair(db2, crawl.siteId, model);
    const r = await runJury(db2, crawl.siteId, model, { members, call: jurors({ claude: yes, gpt: yes, gemini: yes }), budgetUsd: 0, sleep: noSleep });
    expect(r).toMatchObject({ pairsJudged: 0, pairsLeft: 1, stoppedBecause: "budget" });
    expect(await store.listClashes(db2, crawl.siteId)).toEqual([]);
    await db2.close();
  });

  it("orders strict pairs before candidates before loose pairs, and pairs across pages before one page", () => {
    const q = (pairId: number, level: string, same = false) => ({
      pairId, level, factA: 1, factB: 2, judged: false, handChecked: false,
      pair: { a: { url: "u1" }, b: { url: same ? "u1" : "u2" } } as never,
    });
    expect(juryOrder([q(1, "loose"), q(2, "candidate"), q(3, "strict", true), q(4, "strict")]).map((p) => p.pairId)).toEqual([4, 3, 2, 1]);
  });
});

describe("hand check gate and escalation", () => {
  const model = "claude-haiku-5-5";
  const yes = JSON.stringify({ same_fact: true, same_scope: true, conflict: true, reason: "Same plan and same retention, different days." });
  const no = JSON.stringify({ same_fact: true, same_scope: false, conflict: false, reason: "Different plans." });
  const byModel = (answers: Record<string, string>) => async (member: { model: string }, system: string) => ({
    ok: true,
    text: system.startsWith("You compare") ? answers[member.model] : '{"sentence":"The Free plan keeps database backups for 3 days."}',
    tokensIn: 400, tokensOut: 50, ms: 5,
  });
  const cheap = { "claude-haiku-5-5": yes, "gpt-5.4-nano": no, "gemini-3.8-flash": no };
  const BIG = [STRONG_MEMBERS[0], STRONG_MEMBERS[1], { id: "gemini" as const, provider: "gemini" as const, model: "gemini-3.5-flash-lite", label: "Gemini" }];
  const strongYes = { "claude-sonnet-5-5": yes, "gpt-5.4-mini": yes, "gemini-3.5-flash-lite": no };
  const setup = async () => {
    const d = await testDb();
    const crawl = await runCrawl(d, { baseUrl: "https://x.test", census: true, cap: 60, userAgent: "ua", fetchImpl: fakeFetch, sleep: noSleep, delayMs: 0 });
    await runExtract(d, { siteId: crawl.siteId, model, call: countedModel, budgetUsd: 1, sleep: noSleep });
    await runPair(d, crawl.siteId, model);
    return { d, id: crawl.siteId };
  };

  it("asks the stronger jury only when the cheap one split, and its verdict decides", async () => {
    const { d, id } = await setup();
    const r = await runJury(d, id, model, { members: JURY_MEMBERS, strong: BIG, call: byModel({ ...cheap, ...strongYes }), budgetUsd: 1, sleep: noSleep });
    expect(r).toMatchObject({ escalated: 1, reds: 1, greys: 0 });
    const [c] = await store.listClashes(d, id);
    expect(c).toMatchObject({ verdict: "red", escalated: true, agreeing: 2 });
    expect(c.votes.map((v) => v.model).sort()).toEqual(["claude-haiku-5-5", "claude-sonnet-5-5", "gemini-3.5-flash-lite", "gemini-3.8-flash", "gpt-5.4-mini", "gpt-5.4-nano"]);
    await d.close();
  });

  it("does not ask the stronger jury when the cheap one is unanimous", async () => {
    const { d, id } = await setup();
    const r = await runJury(d, id, model, { members: JURY_MEMBERS, strong: BIG, call: byModel({ "claude-haiku-5-5": yes, "gpt-5.4-nano": yes, "gemini-3.8-flash": yes, ...strongYes }), budgetUsd: 1, sleep: noSleep });
    expect(r).toMatchObject({ escalated: 0, reds: 1 });
    await d.close();
  });

  it("a re-judge without the strong jury removes the earlier escalation votes of that pair", async () => {
    const { d, id } = await setup();
    const split = { "claude-haiku-5-5": yes, "gpt-5.4-nano": yes, "gemini-3.8-flash": no };
    await runJury(d, id, model, { members: JURY_MEMBERS, strong: BIG, call: byModel({ ...split, ...strongYes }), budgetUsd: 1, sleep: noSleep });
    const names = async () => (await d.sql<{ model: string }>`SELECT model FROM votes ORDER BY model`).map((v) => v.model);
    expect(await names()).toEqual(expect.arrayContaining(["claude-sonnet-5-5", "gpt-5.4-mini"]));
    expect((await store.listClashes(d, id))[0].escalated).toBe(true);
    await runJury(d, id, model, { members: JURY_MEMBERS, rejudge: true, call: byModel(split), budgetUsd: 1, sleep: noSleep });
    expect(await names()).toEqual(JURY_MEMBERS.map((m) => m.model).sort());
    expect((await store.listClashes(d, id))[0].escalated).toBe(false);
    await d.close();
  });

  it("marks a card hand-checked with a date, and leaves it alone on a re-judge", async () => {
    const { d, id } = await setup();
    await runJury(d, id, model, { members: JURY_MEMBERS, call: byModel({ "claude-haiku-5-5": yes, "gpt-5.4-nano": yes, "gemini-3.8-flash": yes }), budgetUsd: 1, sleep: noSleep });
    const [c] = await store.listClashes(d, id);
    expect(c).toMatchObject({ verdict: "red", handChecked: false, handCheckedAt: null });
    const r = await store.handCheck(d, c.id, { action: "confirm" });
    expect(r).toMatchObject({ verdict: "red", handChecked: true });
    const [after] = await store.listClashes(d, id);
    expect(after.handChecked).toBe(true);
    expect(after.handCheckedAt).toMatch(/^\d{4}-\d\d-\d\dT/);
    const again = await runJury(d, id, model, { members: JURY_MEMBERS, rejudge: true, call: byModel({ "claude-haiku-5-5": no, "gpt-5.4-nano": no, "gemini-3.8-flash": no }), budgetUsd: 1, sleep: noSleep });
    expect(again.pairsQueued).toBe(0);
    expect((await store.listClashes(d, id))[0].verdict).toBe("red");
    await d.close();
  });

  it("moves a card to grey with the note when a person rules it out, and keeps it there on a re-judge", async () => {
    const { d, id } = await setup();
    await runJury(d, id, model, { members: JURY_MEMBERS, call: byModel({ "claude-haiku-5-5": yes, "gpt-5.4-nano": yes, "gemini-3.8-flash": yes }), budgetUsd: 1, sleep: noSleep });
    const [c] = await store.listClashes(d, id);
    const r = await store.handCheck(d, c.id, { action: "not_clash", note: "a base amount and its upgrade options" });
    expect(r).toMatchObject({ verdict: "grey", handChecked: false, checkedNotClash: true });
    const [after] = await store.listClashes(d, id);
    expect(after).toMatchObject({ verdict: "grey", checkedNotClash: true, checkNote: "a base amount and its upgrade options" });
    const again = await runJury(d, id, model, { members: JURY_MEMBERS, rejudge: true, call: byModel(cheap), budgetUsd: 1, sleep: noSleep });
    expect(again.pairsQueued).toBe(0);
    await d.close();
  });

  it("confirm only applies to a red card, and an unknown id changes nothing", async () => {
    const { d, id } = await setup();
    await runJury(d, id, model, { members: JURY_MEMBERS, call: byModel(cheap), budgetUsd: 1, sleep: noSleep });
    const [c] = await store.listClashes(d, id);
    expect(c.verdict).toBe("grey");
    expect(await store.handCheck(d, c.id, { action: "confirm" })).toBeNull();
    expect(await store.handCheck(d, 99999, { action: "not_clash", note: "x" })).toBeNull();
    await d.close();
  });

  it("puts a pair straight to grey when one side is a range or list of options holding the other, with no model asked", async () => {
    const d = await testDb();
    const sid = (await d.sql<{ id: number }>`INSERT INTO sites (domain, source, base_url) VALUES ('opt.test', 'llms', 'https://opt.test') RETURNING id`)[0].id;
    const pid = (await d.sql<{ id: number }>`INSERT INTO pages (site_id, url, status, sha256, title) VALUES (${sid}, 'https://opt.test/plans', 'read', 'sha1', 'Plans') RETURNING id`)[0].id;
    const mk = async (quote: string, value: string, unit: string, off: number) =>
      (await d.sql<{ id: number }>`INSERT INTO facts (page_id, page_sha, subject, attribute, scope, unit, quote, quote_offset, model, value_text, qualifier, dimension, value_norm, value_norm_hi, unit_norm, snippet_hash)
        VALUES (${pid}, 'sha1', 'Credit-based plans', 'monthly credits', 'Pro plan', ${unit}, ${quote}, ${off}, ${MODEL_KEY(model)}, ${value}, 'exact', 'count', 1, 1, 'credit', ${"h" + off}) RETURNING id`)[0].id;
    const a = await mk("offers other monthly credit options, from 5,000 to 20,000", "5,000 to 20,000", "credits/month", 10);
    const b = await mk("15,000 credits/month", "15,000", "credits/month", 9000);
    await d.sql`INSERT INTO pairs (fact_a, fact_b, values_differ, kind, match_level, site_id) VALUES (${a}, ${b}, TRUE, 'differs', 'strict', ${sid})`;
    let asked = 0;
    const r = await runJury(d, sid, model, { members: JURY_MEMBERS, call: async () => { asked++; return { ok: true, text: yes, tokensIn: 1, tokensOut: 1, ms: 1 }; }, budgetUsd: 1, sleep: noSleep });
    expect(asked).toBe(0);
    expect(r).toMatchObject({ ruleGreys: 1, reds: 0, greys: 1 });
    const [c] = await store.listClashes(d, sid);
    expect(c).toMatchObject({ verdict: "grey", greyNote: "one side is a list of options" });
    await d.close();
  });
});

describe("moving an edition between databases", { timeout: 30000 }, () => {
  const yes = JSON.stringify({ same_fact: true, same_scope: true, conflict: true, reason: "Same plan and same retention, different days." });
  const call = async (_m: unknown, system: string) => ({ ok: true, text: system.startsWith("You compare") ? yes : '{"sentence":"The Free plan keeps database backups for 3 days."}', tokensIn: 400, tokensOut: 50, ms: 5 });
  const model = "claude-haiku-5-5";
  const filled = async () => {
    const d = await testDb();
    const crawl = await runCrawl(d, { baseUrl: "https://x.test", census: true, cap: 60, userAgent: "ua", fetchImpl: fakeFetch, sleep: noSleep, delayMs: 0 });
    await runExtract(d, { siteId: crawl.siteId, model, call: countedModel, budgetUsd: 1, sleep: noSleep });
    await runPair(d, crawl.siteId, model);
    await runJury(d, crawl.siteId, model, { members: JURY_MEMBERS, call, budgetUsd: 1, sleep: noSleep });
    const [c] = await store.listClashes(d, crawl.siteId);
    await store.handCheck(d, c.id, { action: "confirm" });
    await store.saveScan(d, crawl.siteId, { pagesRead: 3, pagesSkipped: 3, facts: 4, reds: 1, greys: 0, credits: 1 });
    return d;
  };
  const pull = async (d: Awaited<ReturnType<typeof testDb>>) => {
    const tables: Record<string, Record<string, unknown>[]> = {};
    for (const t of TABLES) {
      tables[t.name] = [];
      for (let o = 0; ; o += 3) {
        const rows = await exportRows(d, t.name, o, 3);
        tables[t.name].push(...rows);
        if (rows.length < 3) break;
      }
    }
    return { source: "src", tables };
  };

  it("copies every engine table into an empty database, so the round trip equals the source", async () => {
    const src = await filled();
    const dst = await testDb();
    const payload = await pull(src);
    const r = await importRows(dst, { ...payload, publish: true });
    expect(r.inserted.clashes).toBe(1);
    expect((await manifest(dst)).tables).toEqual((await manifest(src)).tables);
    const back = await pull(dst);
    // ids are the target's own: rows with no gaps in the source come out the same, the history tables only without their ids
    const bare = (rows: Record<string, unknown>[]) => rows.map(({ id: _id, run_id: _r, ...rest }) => rest);
    const dropPublish = (rows: Record<string, unknown>[]) => rows.map(({ published_at: _p, ...rest }) => rest);
    for (const t of TABLES) {
      const hist = ['scans', 'runs', 'model_calls'].includes(t.name);
      const norm = (rows: Record<string, unknown>[]) => (hist ? bare(rows) : t.name === 'sites' ? dropPublish(rows) : rows);
      expect(norm(back.tables[t.name]), t.name).toEqual(norm(payload.tables[t.name]));
    }
    expect(JSON.stringify(await store.listClashes(dst, 1))).toBe(JSON.stringify(await store.listClashes(src, 1)));
    const [c] = await store.listClashes(dst, 1);
    expect(c).toMatchObject({ handChecked: true });
    await src.close();
    await dst.close();
  });

  it("changes nothing on a second import", async () => {
    const src = await filled();
    const dst = await testDb();
    const payload = await pull(src);
    await importRows(dst, { ...payload, publish: true });
    const before = await pull(dst);
    const again = await importRows(dst, { ...payload, publish: true });
    expect(Object.values(again.inserted).every((n) => n === 0)).toBe(true);
    expect(again.existing.clashes).toBe(1);
    expect(await pull(dst)).toEqual(before);
    await src.close();
    await dst.close();
  });

  it("lets new rows get ids past the copied ones", async () => {
    const src = await filled();
    const dst = await testDb();
    await importRows(dst, { ...(await pull(src)), publish: true });
    const [s] = await dst.sql<{ id: number }>`INSERT INTO sites (domain, source, base_url) VALUES ('later.test', 'llms', 'https://later.test') RETURNING id`;
    const [max] = await src.sql<{ m: number }>`SELECT max(id)::int AS m FROM sites`;
    expect(s.id).toBeGreaterThan(max.m);
    await src.close();
    await dst.close();
  });

  it("refuses a pair whose facts were not copied first, and copies nothing of that table", async () => {
    const src = await filled();
    const dst = await testDb();
    const payload = await pull(src);
    payload.tables.pairs = [{ ...payload.tables.pairs[0], fact_a: 99999 }];
    await expect(importRows(dst, payload)).rejects.toMatchObject({ status: 422 });
    expect((await manifest(dst)).tables.pairs).toBe(0);
    await src.close();
    await dst.close();
  });

  it("does not move visitor data", () => {
    expect(TABLES.map((t) => t.name)).not.toContain("plays");
    expect(TABLES.map((t) => t.name)).not.toContain("flags");
    expect(TABLES.map((t) => t.name)).not.toContain("budget");
  });
});

describe("a person's check survives re-reading the pages", { timeout: 30000 }, () => {
  const model = "claude-haiku-5-5";
  const yes = JSON.stringify({ same_fact: true, same_scope: true, conflict: true, reason: "Same plan and same retention, different days." });
  const call = async (_m: unknown, system: string) => ({ ok: true, text: system.startsWith("You compare") ? yes : '{"sentence":"The Free plan keeps database backups for 3 days."}', tokensIn: 400, tokensOut: 50, ms: 5 });
  const build = async () => {
    const d = await testDb();
    const crawl = await runCrawl(d, { baseUrl: "https://x.test", census: true, cap: 60, userAgent: "ua", fetchImpl: fakeFetch, sleep: noSleep, delayMs: 0 });
    const reread = async (force: boolean) => {
      await runExtract(d, { siteId: crawl.siteId, model, call: fakeModel, budgetUsd: 1, sleep: noSleep, force });
      await runPair(d, crawl.siteId, model);
      await runJury(d, crawl.siteId, model, { members: JURY_MEMBERS, call, budgetUsd: 1, sleep: noSleep });
    };
    await reread(false);
    return { d, id: crawl.siteId, reread };
  };

  it("keeps a confirmed red hand-checked, with the same date, after a forced re-extract", async () => {
    const { d, id, reread } = await build();
    const [c] = await store.listClashes(d, id);
    await store.handCheck(d, c.id, { action: "confirm" });
    const [before] = await store.listClashes(d, id);
    await reread(true);
    const [after] = await store.listClashes(d, id);
    expect(after.id).not.toBe(before.id);
    expect(after).toMatchObject({ verdict: "red", handChecked: true, handCheckedAt: before.handCheckedAt });
    await d.close();
  });

  it("keeps a pair a person ruled out grey, with their note, after a forced re-extract", async () => {
    const { d, id, reread } = await build();
    const [c] = await store.listClashes(d, id);
    await store.handCheck(d, c.id, { action: "not_clash", note: "different plans" });
    await reread(true);
    const [after] = await store.listClashes(d, id);
    expect(after).toMatchObject({ verdict: "grey", checkedNotClash: true, checkNote: "different plans" });
    await d.close();
  });

  it("keeps the check when only the quote text moves to another offset but the quote stays", async () => {
    const { d, id, reread } = await build();
    const [c] = await store.listClashes(d, id);
    await store.handCheck(d, c.id, { action: "confirm" });
    await d.sql`UPDATE facts SET quote_offset = quote_offset + 1`;
    await reread(true);
    expect((await store.listClashes(d, id))[0].handChecked).toBe(true);
    await d.close();
  });

  it("holds the checks in their own table, keyed by site and both sides (page, quote, where the number sits, the number)", async () => {
    const { d, id } = await build();
    const [c] = await store.listClashes(d, id);
    await store.handCheck(d, c.id, { action: "confirm" });
    const rows = await d.sql<{ pair_key: string; kind: string }>`SELECT pair_key, kind FROM hand_checks`;
    expect(rows).toHaveLength(1);
    expect(rows[0].kind).toBe("confirm");
    expect(rows[0].pair_key).toContain("free | 3 days");
    expect(rows[0].pair_key).toContain("7-day backup retention");
    await d.close();
  });
});
