// The three stages that run against a database: crawl (fetch, parse, filter, store),
// extract (model facts with a cache and a budget) and pair (code only).
import { discoverSite, readPage, type FetchOptions } from "./fetcher.ts";
import { runPool } from "./pool.ts";
import { MODEL_KEY, costUsd, creditsFor, extractPage, addStats, emptyStats, type ModelCallResult, type PageExtractionStats } from "./extract.ts";
import type { Db } from "./db.ts";
import * as store from "./store.ts";
import { findPairs } from "../core/pair.ts";
import type { ExtractedFact } from "../core/facts.ts";
import type { Snippet } from "../core/snippets.ts";

export const DEFAULT_LIVE_PAGE_CAP = 60;

export function userAgent(siteUrl: string): string {
  return `TwoTruths docs checker (+${siteUrl})`;
}

export function pageCapFrom(env: Record<string, string | undefined>): number {
  const n = Number(env.LIVE_PAGE_CAP);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_LIVE_PAGE_CAP;
}

export interface CrawlOptions {
  baseUrl: string;
  /** An explicit census run reads every listed page. Otherwise `cap` pages at most. */
  census: boolean;
  cap: number;
  userAgent: string;
  fetchImpl?: typeof fetch;
  concurrency?: number;
  delayMs?: number;
  timeoutMs?: number;
  maxBytes?: number;
  /** Epoch milliseconds after which no new page is started. */
  deadline?: number;
  sleep?: (ms: number) => Promise<void>;
}

export interface CrawlResult {
  siteId: number;
  runId: number;
  listed: number;
  attempted: number;
  unchangedPages: number;
  newOrChangedPages: number;
  stoppedEarly: boolean;
  /** Listed pages left unread because of the live-scan page cap. */
  skippedByCap: number;
  source: string;
  listedByLlms: number;
  listedBySitemap: number;
  notes: string[];
  ms: number;
}

export async function runCrawl(db: Db, opts: CrawlOptions): Promise<CrawlResult> {
  const t0 = Date.now();
  const fetchOpts: FetchOptions = {
    userAgent: opts.userAgent,
    timeoutMs: opts.timeoutMs ?? 15000,
    maxBytes: opts.maxBytes ?? 3_000_000,
    fetchImpl: opts.fetchImpl ?? fetch,
  };
  const domain = new URL(opts.baseUrl).host;
  const disc = await discoverSite(opts.baseUrl, fetchOpts);
  const siteId = await store.upsertSite(db, {
    domain, source: disc.source, baseUrl: disc.baseUrl, mdStyle: disc.mdStyle, pageCount: disc.plan.length,
  });
  const runId = await store.startRun(db, siteId, "crawl", opts.census);

  const plan = opts.census ? disc.plan : disc.plan.slice(0, opts.cap);
  let unchanged = 0;
  let changed = 0;
  const { started } = await runPool(
    plan,
    async (p) => {
      const result = await readPage(p, { opts: fetchOpts, robots: disc.robots, mdStyle: disc.mdStyle });
      const saved = await store.savePage(db, siteId, result, p.origin);
      if (saved.unchanged) unchanged++;
      else changed++;
    },
    {
      concurrency: opts.concurrency ?? 4,
      delayMs: Math.max(opts.delayMs ?? 250, (disc.robots.crawlDelay ?? 0) * 1000),
      sleep: opts.sleep,
      shouldStop: opts.deadline ? () => Date.now() > opts.deadline! : undefined,
    },
  );

  const summary = await store.crawlSummary(db, siteId);
  const result: CrawlResult = {
    siteId, runId, listed: disc.plan.length, attempted: started, unchangedPages: unchanged, newOrChangedPages: changed,
    stoppedEarly: started < plan.length, skippedByCap: disc.plan.length - plan.length, source: disc.source, listedByLlms: disc.listedByLlms, listedBySitemap: disc.listedBySitemap,
    notes: disc.notes, ms: Date.now() - t0,
  };
  await store.finishRun(db, runId, { ...result, capApplied: opts.census ? null : opts.cap, summary });
  return result;
}

export interface ExtractOptions {
  siteId: number;
  model: string;
  call(system: string, user: string, maxTokens: number): Promise<ModelCallResult>;
  /** Stop starting model calls once the total spent on this model reaches this many dollars. */
  budgetUsd: number;
  deadline?: number;
  concurrency?: number;
  sleep?: (ms: number) => Promise<void>;
  /** Read every page again. Answers already in the cache are reused, so this costs only what is new. */
  force?: boolean;
}

export interface ExtractResult {
  runId: number;
  pagesProcessed: number;
  pagesPending: number;
  factsStored: number;
  stats: PageExtractionStats;
  spentUsdThisRun: number;
  spentUsdTotal: number;
  creditsThisRun: number;
  stoppedBecause: "done" | "budget" | "deadline";
}

export async function runExtract(db: Db, opts: ExtractOptions): Promise<ExtractResult> {
  const modelKey = MODEL_KEY(opts.model);
  const runId = await store.startRun(db, opts.siteId, "extract", false);
  const before = await store.callTotals(db, modelKey);
  const spentBefore = costUsd(opts.model, before.tokensIn, before.tokensOut);
  let tin = 0;
  let tout = 0;
  const total = emptyStats();
  let factsStored = 0;
  let processed = 0;
  let stoppedBecause: ExtractResult["stoppedBecause"] = "done";

  const spent = () => spentBefore + costUsd(opts.model, tin, tout);
  const allow = () => {
    if (spent() >= opts.budgetUsd) {
      stoppedBecause = "budget";
      return false;
    }
    if (opts.deadline && Date.now() > opts.deadline) {
      stoppedBecause = "deadline";
      return false;
    }
    return true;
  };

  if (opts.force) await store.clearExtractedMarks(db, opts.siteId);
  const pending = await store.pendingPages(db, opts.siteId, modelKey);
  await runPool(
    pending,
    async (page) => {
      if (!allow()) return;
      const snippets = await store.loadSnippets(db, page.id);
      const deps = {
        call: async (system: string, user: string, maxTokens: number) => {
          const r = await opts.call(system, user, maxTokens);
          tin += r.tokensIn;
          tout += r.tokensOut;
          return r;
        },
        cache: {
          get: async (sha: string, hash: string): Promise<ExtractedFact[] | null> => {
            const raw = await store.cacheGet(db, sha, hash, modelKey);
            return raw === null ? null : (JSON.parse(raw) as ExtractedFact[]);
          },
          put: (sha: string, hash: string, facts: ExtractedFact[]) => store.cachePut(db, sha, hash, modelKey, JSON.stringify(facts)),
        },
        log: (e: Parameters<typeof store.recordCall>[4]) => store.recordCall(db, runId, modelKey, page.id, e),
        allowCall: allow,
        sleep: opts.sleep,
      };
      const r = await extractPage(deps, { url: page.url, title: page.title, sha: page.sha }, snippets);
      await store.saveFacts(db, { id: page.id, sha: page.sha }, modelKey, r.facts, r.stats.unanswered === 0);
      addStats(total, r.stats);
      factsStored += r.facts.length;
      processed++;
    },
    { concurrency: opts.concurrency ?? 3, delayMs: 0, shouldStop: () => !allow() },
  );

  const remaining = (await store.pendingPages(db, opts.siteId, modelKey)).length;
  const usd = costUsd(opts.model, tin, tout);
  const result: ExtractResult = {
    runId, pagesProcessed: processed, pagesPending: remaining, factsStored, stats: total,
    spentUsdThisRun: usd, spentUsdTotal: spent(), creditsThisRun: creditsFor(usd),
    stoppedBecause: remaining === 0 ? "done" : stoppedBecause,
  };
  await store.finishRun(db, runId, result);
  return result;
}

export interface PairResult {
  runId: number;
  facts: number;
  pairs: number;
  strict: number;
  loose: number;
  unitWording: number;
}

export async function runPair(db: Db, siteId: number, model: string): Promise<PairResult> {
  const runId = await store.startRun(db, siteId, "pair", false);
  const facts = await store.loadPairFacts(db, siteId, MODEL_KEY(model));
  const pairs = findPairs(facts);
  await store.clearUnjudgedPairs(db, siteId);
  await store.savePairs(db, siteId, pairs);
  const result: PairResult = {
    runId, facts: facts.length, pairs: pairs.length,
    strict: pairs.filter((p) => p.level === "strict").length,
    loose: pairs.filter((p) => p.level === "loose").length,
    unitWording: pairs.filter((p) => p.kind === "unit_wording").length,
  };
  await store.finishRun(db, runId, result);
  return result;
}

export interface RecordPage {
  /** A short id for the page, for example "cf-workers-limits". */
  name: string;
  url: string;
  title: string | null;
  sha: string;
  snippets: Snippet[];
}

export interface RecordOptions {
  model: string;
  call(system: string, user: string, maxTokens: number): Promise<ModelCallResult>;
  /** Stop starting model calls once the total spent on this model reaches this many dollars. */
  budgetUsd: number;
  sleep?: (ms: number) => Promise<void>;
}

export interface Recording {
  name: string;
  url: string;
  sha: string;
  model: string;
  recordedAt: string;
  /** The model's answer per snippet hash. A "<hash>:follow-up" key holds the second answer. */
  entries: Record<string, ExtractedFact[]>;
  stats: PageExtractionStats;
}

export interface RecordResult {
  pages: number;
  tokensIn: number;
  tokensOut: number;
  spentUsdThisRun: number;
  spentUsdTotal: number;
  stoppedBecause: "done" | "budget";
}

/**
 * Asks the model about the given snippets, with the same cache and follow-up pass as a crawl, and
 * keeps what it answered for each page as a recording. A recording can be replayed later with no
 * model call. Snippets already in the cache cost nothing.
 */
export async function runRecord(db: Db, pages: RecordPage[], opts: RecordOptions): Promise<RecordResult> {
  const modelKey = MODEL_KEY(opts.model);
  const before = await store.callTotals(db, modelKey);
  const spentBefore = costUsd(opts.model, before.tokensIn, before.tokensOut);
  let tin = 0;
  let tout = 0;
  let stoppedBecause: RecordResult["stoppedBecause"] = "done";
  const spent = () => spentBefore + costUsd(opts.model, tin, tout);
  const allow = () => {
    if (spent() >= opts.budgetUsd) {
      stoppedBecause = "budget";
      return false;
    }
    return true;
  };
  let done = 0;
  for (const page of pages) {
    const deps = {
      call: async (system: string, user: string, maxTokens: number) => {
        const r = await opts.call(system, user, maxTokens);
        tin += r.tokensIn;
        tout += r.tokensOut;
        return r;
      },
      cache: {
        get: async (sha: string, hash: string): Promise<ExtractedFact[] | null> => {
          const raw = await store.cacheGet(db, sha, hash, modelKey);
          return raw === null ? null : (JSON.parse(raw) as ExtractedFact[]);
        },
        put: (sha: string, hash: string, facts: ExtractedFact[]) => store.cachePut(db, sha, hash, modelKey, JSON.stringify(facts)),
      },
      log: (e: Parameters<typeof store.recordCall>[4]) => store.recordCall(db, null, modelKey, null, { ...e, note: e.note ?? page.name }),
      allowCall: allow,
      sleep: opts.sleep,
    };
    const r = await extractPage(deps, { url: page.url, title: page.title, sha: page.sha }, page.snippets);
    const entries: Record<string, ExtractedFact[]> = {};
    for (const s of page.snippets) {
      for (const key of [s.hash, `${s.hash}:follow-up`]) {
        const raw = await store.cacheGet(db, page.sha, key, modelKey);
        if (raw !== null) entries[key] = JSON.parse(raw) as ExtractedFact[];
      }
    }
    const recording: Recording = { name: page.name, url: page.url, sha: page.sha, model: modelKey, recordedAt: new Date().toISOString(), entries, stats: r.stats };
    await store.cacheDelete(db, `rec:${page.name}`, "recording", modelKey);
    await store.cachePut(db, `rec:${page.name}`, "recording", modelKey, JSON.stringify(recording));
    done++;
  }
  return { pages: done, tokensIn: tin, tokensOut: tout, spentUsdThisRun: costUsd(opts.model, tin, tout), spentUsdTotal: spent(), stoppedBecause };
}
