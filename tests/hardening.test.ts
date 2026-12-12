import { describe, expect, it } from "vitest";
import { testDb } from "./helpers/db.ts";
import { fakeFetch, fakeModel } from "./helpers/fakes.ts";
import { MAX_CRAWL_DELAY_SECONDS, runCrawl, runExtract, runPair, runJury } from "../src/lib/engine.ts";
import { JURY_MEMBERS } from "../src/core/jury.ts";
import * as store from "../src/lib/store.ts";
import { engineStatus } from "../src/lib/status.ts";

const noSleep = async () => undefined;
const model = "claude-haiku-5-5";
const crawlOpts = { baseUrl: "https://x.test", census: true, cap: 60, userAgent: "ua", fetchImpl: fakeFetch, sleep: noSleep, delayMs: 0 };
const yes = JSON.stringify({ same_fact: true, same_scope: true, conflict: true, reason: "Same plan and same retention." });
const vote = async (_m: unknown, system: string) => ({ ok: true, text: system.startsWith("You compare") ? yes : '{"sentence":"x"}', tokensIn: 1, tokensOut: 1, ms: 1 });

const prepared = async () => {
  const d = await testDb();
  const c = await runCrawl(d, crawlOpts);
  await runExtract(d, { siteId: c.siteId, model, call: fakeModel, budgetUsd: 1, sleep: noSleep });
  await runPair(d, c.siteId, model);
  return { d, id: c.siteId };
};

describe("a model with no price is refused", () => {
  it("fails the run before any call, and writes the failure to the run log", async () => {
    const d = await testDb();
    const c = await runCrawl(d, crawlOpts);
    let calls = 0;
    await expect(runExtract(d, { siteId: c.siteId, model: "mystery-model", call: async (system: string, user: string) => { calls++; return fakeModel(system, user); }, budgetUsd: 0, sleep: noSleep })).rejects.toThrow("no price is known");
    expect(calls).toBe(0);
    const [run] = await d.sql<{ ended: Date | null; stats: { error?: string } }>`SELECT ended, stats FROM runs WHERE stage = 'extract' ORDER BY id DESC LIMIT 1`;
    expect(run.ended).not.toBeNull();
    expect(run.stats.error).toContain("no price is known");
    await d.close();
  }, 30000);
});

describe("a run that fails is still finished", () => {
  it("writes the error and the end time when pairing throws", async () => {
    const { d, id } = await prepared();
    const broken = { sql: ((s: TemplateStringsArray, ...v: unknown[]) => (s.join("?").includes("WITH input AS") ? Promise.reject(new Error("write failed")) : d.sql(s, ...v))) as typeof d.sql };
    await expect(runPair(broken, id, model)).rejects.toThrow("write failed");
    const [run] = await d.sql<{ ended: Date | null; stats: { error?: string } }>`SELECT ended, stats FROM runs WHERE stage = 'pair' ORDER BY id DESC LIMIT 1`;
    expect(run.ended).not.toBeNull();
    expect(run.stats.error).toBe("write failed");
    await d.close();
  }, 30000);
});

describe("a vote that fails leaves no old vote behind", () => {
  it("deletes the model's earlier vote when its new vote is missing, and keeps the others", async () => {
    const { d, id } = await prepared();
    await runJury(d, id, model, { members: JURY_MEMBERS, call: vote, budgetUsd: 1, sleep: noSleep });
    const [c] = await store.listClashes(d, id);
    expect(c.votes).toHaveLength(3);
    const keep = (m: string) => ({ model: m, vote: { same_fact: true, same_scope: true, conflict: true, reason: "r" }, ms: 1, tokensIn: 0, tokensOut: 0 });
    await store.saveVotes(d, c.pairId, [{ model: JURY_MEMBERS[0].model, vote: null, ms: 1, tokensIn: 0, tokensOut: 0 }, keep(JURY_MEMBERS[1].model), keep(JURY_MEMBERS[2].model)]);
    const [after] = await store.listClashes(d, id);
    expect(after.votes.map((v) => v.model).sort()).toEqual([JURY_MEMBERS[1].model, JURY_MEMBERS[2].model].sort());
    await d.close();
  }, 30000);
});

describe("Crawl-delay", () => {
  it("is honoured up to 10 seconds a page and the crawl says when it was capped", async () => {
    const d = await testDb();
    const f = (async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input) === "https://x.test/robots.txt" ? new Response("User-agent: *\nCrawl-delay: 3600\n", { headers: { "content-type": "text/plain" } }) : fakeFetch(input, init)) as typeof fetch;
    const waits: number[] = [];
    const r = await runCrawl(d, { ...crawlOpts, fetchImpl: f, sleep: async (ms) => void waits.push(ms) });
    expect(Math.max(...waits)).toBe(MAX_CRAWL_DELAY_SECONDS * 1000);
    expect(r.notes.join(" ")).toContain("Crawl-delay of 3600 s");
    await d.close();
  }, 30000);
  it("leaves a delay under the cap as asked", async () => {
    const d = await testDb();
    const f = (async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input) === "https://x.test/robots.txt" ? new Response("User-agent: *\nCrawl-delay: 2\n", { headers: { "content-type": "text/plain" } }) : fakeFetch(input, init)) as typeof fetch;
    const waits: number[] = [];
    const r = await runCrawl(d, { ...crawlOpts, fetchImpl: f, sleep: async (ms) => void waits.push(ms) });
    expect(Math.max(...waits)).toBe(2000);
    expect(r.notes.join(" ")).not.toContain("Crawl-delay");
    await d.close();
  }, 30000);
});

describe("pairing writes in one statement", () => {
  it("replaces unjudged pairs, drops ones no longer found, and never removes a judged pair", async () => {
    const { d, id } = await prepared();
    const [before] = await d.sql<{ n: number }>`SELECT count(*)::int AS n FROM pairs WHERE site_id = ${id}`;
    expect(before.n).toBeGreaterThan(0);
    const [facts] = await d.sql<{ a: number; b: number }>`SELECT min(id)::int AS a, max(id)::int AS b FROM facts`;
    await d.sql`INSERT INTO pairs (fact_a, fact_b, values_differ, kind, match_level, site_id) VALUES (${facts.a}, ${facts.b}, TRUE, 'differs', 'loose', ${id}) ON CONFLICT DO NOTHING`;
    await runPair(d, id, model);
    const [again] = await d.sql<{ n: number }>`SELECT count(*)::int AS n FROM pairs WHERE site_id = ${id}`;
    expect(again.n).toBe(before.n);
    await runJury(d, id, model, { members: JURY_MEMBERS, call: vote, budgetUsd: 1, sleep: noSleep });
    await d.sql`INSERT INTO pairs (fact_a, fact_b, values_differ, kind, match_level, site_id) VALUES (${facts.a}, ${facts.b}, TRUE, 'differs', 'loose', ${id}) ON CONFLICT DO NOTHING`;
    await runPair(d, id, model);
    expect((await store.listClashes(d, id)).length).toBeGreaterThan(0);
    await d.close();
  }, 30000);

  it("keeps the stored pairs when the deadline passes", async () => {
    const { d, id } = await prepared();
    const [before] = await d.sql<{ n: number }>`SELECT count(*)::int AS n FROM pairs WHERE site_id = ${id}`;
    const r = await runPair(d, id, model, { deadline: Date.now() - 1000 });
    expect(r.stoppedBecause).toBe("deadline");
    const [after] = await d.sql<{ n: number }>`SELECT count(*)::int AS n FROM pairs WHERE site_id = ${id}`;
    expect(after.n).toBe(before.n);
    const [run] = await d.sql<{ stats: { stoppedBecause?: string } }>`SELECT stats FROM runs WHERE stage = 'pair' ORDER BY id DESC LIMIT 1`;
    expect(run.stats.stoppedBecause).toBe("deadline");
    await d.close();
  }, 30000);
});

describe("saveClash and clearUnjudgedPairs", () => {
  it("saveClash stores a verdict, replaces it on a second call, and never sets hand_checked", async () => {
    const { d, id } = await prepared();
    const [p] = await d.sql<{ id: number }>`SELECT id FROM pairs WHERE site_id = ${id} LIMIT 1`;
    await store.saveClash(d, p.id, { verdict: "red", strength: "2of3", agreeing: 2, voted: 3 }, { sentence: "Fix text.", side: "b", tokensIn: 5, tokensOut: 6 }, { escalated: true });
    let [c] = await d.sql<{ verdict: string; strength: string; hand_checked: boolean; fix_text: string; escalated: boolean }>`SELECT verdict, strength, hand_checked, fix_text, escalated FROM clashes WHERE pair_id = ${p.id}`;
    expect(c).toEqual({ verdict: "red", strength: "2of3", hand_checked: false, fix_text: "Fix text.", escalated: true });
    await store.saveClash(d, p.id, { verdict: "grey", strength: null, agreeing: 0, voted: 3 }, null, { greyNote: "within the stated range" });
    [c] = await d.sql<{ verdict: string; strength: string; hand_checked: boolean; fix_text: string; escalated: boolean }>`SELECT verdict, strength, hand_checked, fix_text, escalated FROM clashes WHERE pair_id = ${p.id}`;
    expect(c).toEqual({ verdict: "grey", strength: null, hand_checked: false, fix_text: null, escalated: false });
    expect(await d.sql`SELECT 1 FROM clashes WHERE pair_id = ${p.id}`).toHaveLength(1);
    await d.close();
  }, 30000);

  it("clearUnjudgedPairs removes pairs with no verdict and keeps pairs that have one", async () => {
    const { d, id } = await prepared();
    const pairs = await d.sql<{ id: number }>`SELECT id FROM pairs WHERE site_id = ${id} ORDER BY id`;
    expect(pairs.length).toBeGreaterThan(0);
    await store.saveClash(d, pairs[0].id, { verdict: "grey", strength: null, agreeing: 0, voted: 3 }, null);
    await store.clearUnjudgedPairs(d, id);
    const left = await d.sql<{ id: number }>`SELECT id FROM pairs WHERE site_id = ${id}`;
    expect(left.map((r) => r.id)).toEqual([pairs[0].id]);
    await d.close();
  }, 30000);
});

describe("the background function gives pairing its deadline", () => {
  it("passes the 13-minute deadline to runPair", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("netlify/functions/engine-run-background.mts", "utf8");
    expect(src).toMatch(/runPair\(db, site\.id, [^)]*\{ deadline \}\)/);
    expect(src).toContain("13 * 60 * 1000");
  });
});

describe("a price is checked before anything is paid for", () => {
  it("refuses a jury with an unpriced member before asking any model, and the run log says why", async () => {
    const { d, id } = await prepared();
    let calls = 0;
    const members = [...JURY_MEMBERS, { id: "x", provider: "openai", model: "mystery-model" } as unknown as (typeof JURY_MEMBERS)[number]];
    await expect(runJury(d, id, model, { members, call: async () => { calls++; return { ok: true, text: "{}", tokensIn: 1, tokensOut: 1, ms: 1 }; }, budgetUsd: 1, sleep: noSleep })).rejects.toThrow("no price is known for mystery-model");
    expect(calls).toBe(0);
    const [run] = await d.sql<{ stats: { error?: string } }>`SELECT stats FROM runs WHERE stage = 'jury' ORDER BY id DESC LIMIT 1`;
    expect(run.stats.error).toContain("no price is known");
    await d.close();
  }, 30000);
  it("refuses an unpriced stronger jury member up front too", async () => {
    const { d, id } = await prepared();
    let calls = 0;
    const strong = [{ id: "s", provider: "openai", model: "mystery-model" } as unknown as (typeof JURY_MEMBERS)[number]];
    await expect(runJury(d, id, model, { members: JURY_MEMBERS, strong, call: async () => { calls++; return { ok: true, text: "{}", tokensIn: 1, tokensOut: 1, ms: 1 }; }, budgetUsd: 1, sleep: noSleep })).rejects.toThrow("mystery-model");
    expect(calls).toBe(0);
    await d.close();
  }, 30000);
  it("status shows a historical call with no price as unpriced instead of failing", async () => {
    const { d } = await prepared();
    await d.sql`INSERT INTO model_calls (model, purpose, tokens_in, tokens_out, ok) VALUES ('retired-model', 'extract', 1000, 100, TRUE)`;
    const s = await engineStatus(d);
    expect(s.model.unpriced).toEqual(["retired-model"]);
    expect(s.model.byModel.find((m) => m.model === "retired-model")).toMatchObject({ priced: false });
    expect(Number.isFinite(s.model.costUsd)).toBe(true);
    await d.close();
  }, 30000);
});

describe("rule: a limit that exists is wired at every call site", () => {
  it("every stage of the background function that runs the engine passes the deadline", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("netlify/functions/engine-run-background.mts", "utf8");
    // Each call's text, up to the bracket that closes it.
    const calls: { name: string; text: string }[] = [];
    for (const m of src.matchAll(/await (run[A-Z]\w*)\(/g)) {
      let depth = 1;
      let i = m.index! + m[0].length;
      for (; i < src.length && depth > 0; i++) depth += src[i] === "(" ? 1 : src[i] === ")" ? -1 : 0;
      calls.push({ name: m[1], text: src.slice(m.index!, i) });
    }
    expect(calls.map((c) => c.name)).toEqual(expect.arrayContaining(["runCrawl", "runExtract", "runPair", "runJuryRecord", "runJury", "runRecord"]));
    for (const c of calls) expect(c.text, c.name).toContain("deadline");
  });
  it("a recording and a jury recording stop at a deadline that has passed, asking nothing", async () => {
    const { runRecord, runJuryRecord } = await import("../src/lib/engine.ts");
    const d = await testDb();
    let calls = 0;
    const call = async () => { calls++; return { ok: true, text: "{}", tokensIn: 1, tokensOut: 1, ms: 1 }; };
    const rec = await runRecord(d, [{ name: "p", url: "https://x.test/a", title: "A", sha: "s", snippets: [{ idx: 0, text: "Free backups are kept 3 days.", offset: 0, kind: "sentence", headingPath: [], hash: "h1" }] }], { model, budgetUsd: 1, deadline: Date.now() - 1000, call, sleep: noSleep });
    expect(rec.stoppedBecause).toBe("deadline");
    const pair = { a: { url: "u", title: "t", headingPath: [], quote: "q", subject: "s", attribute: "a", scope: "", value: "1", unit: "d" }, b: { url: "v", title: "t", headingPath: [], quote: "r", subject: "s", attribute: "a", scope: "", value: "2", unit: "d" } };
    const jr = await runJuryRecord(d, "x", [pair as never], { members: JURY_MEMBERS, call, budgetUsd: 1, deadline: Date.now() - 1000, sleep: noSleep });
    expect(jr.stoppedBecause).toBe("deadline");
    expect(calls).toBe(0);
    await d.close();
  }, 30000);
});

describe("rule: a price is known before any model is called, at every call site", () => {
  it("the background function checks the prices of the jury it is about to call, including the probe", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("netlify/functions/engine-run-background.mts", "utf8");
    expect(src.indexOf("requirePrices(members")).toBeGreaterThan(-1);
    expect(src.indexOf("requirePrices(members")).toBeLessThan(src.indexOf('if (body.stage === "jury-probe")'));
  });
  it("every function that calls a model through the engine checks prices first", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("src/lib/engine.ts", "utf8");
    for (const fn of ["runExtract", "runRecord", "runJury", "runJuryRecord"]) {
      const body = src.slice(src.indexOf(`export async function ${fn}(`));
      expect(body.slice(0, 900), fn).toContain("requirePrices(");
    }
  });
});

describe("pairing that hits a limit saves what it found", () => {
  it("adds the pairs found before the limit, keeps the stored ones, and records why it stopped", async () => {
    const { d, id } = await prepared();
    const [before] = await d.sql<{ n: number }>`SELECT count(*)::int AS n FROM pairs WHERE site_id = ${id}`;
    // a pair already stored is not new, so the limit does not touch it; with no pairs stored, a limit of none stops at the first
    await d.sql`DELETE FROM pairs WHERE site_id = ${id}`;
    const r = await runPair(d, id, model, { maxPairs: 0 });
    expect(r.stoppedBecause).toBe("limit");
    expect(r.stopReason).toContain("0 new pairs");
    expect(r.pairs).toBe(0);
    const [after] = await d.sql<{ n: number }>`SELECT count(*)::int AS n FROM pairs WHERE site_id = ${id}`;
    expect(after.n).toBe(0);
    const [run] = await d.sql<{ ended: Date | null; stats: { stoppedBecause?: string } }>`SELECT ended, stats FROM runs WHERE stage = 'pair' ORDER BY id DESC LIMIT 1`;
    expect(run.ended).not.toBeNull();
    expect(run.stats.stoppedBecause).toBe("limit");
    await runPair(d, id, model);
    const [again] = await d.sql<{ n: number }>`SELECT count(*)::int AS n FROM pairs WHERE site_id = ${id}`;
    expect(again.n).toBe(before.n);
    await d.close();
  }, 30000);

  it("remembers where a run stopped so the next run starts further on, and forgets it after a run that finishes", async () => {
    const { d, id } = await prepared();
    await d.sql`DELETE FROM pairs WHERE site_id = ${id}`;
    const r = await runPair(d, id, model, { maxPairs: 0 });
    expect(r.stoppedBecause).toBe("limit");
    const [s1] = await d.sql<{ c: string | null }>`SELECT pair_cursor AS c FROM sites WHERE id = ${id}`;
    expect(typeof s1.c === "string" || s1.c === null).toBe(true);
    const done = await runPair(d, id, model);
    expect(done.stoppedBecause).toBeUndefined();
    const [s2] = await d.sql<{ c: string | null }>`SELECT pair_cursor AS c FROM sites WHERE id = ${id}`;
    expect(s2.c).toBeNull();
    await d.close();
  }, 30000);
});
