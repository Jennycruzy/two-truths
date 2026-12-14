// The three stages that run against a database: crawl (fetch, parse, filter, store),
// extract (model facts with a cache and a budget) and pair (code only).
import { discoverSite, readPage, type FetchOptions } from "./fetcher.ts";
import { runPool } from "./pool.ts";
import { decide, decideWithEscalation, JURY_PROMPT_VERSION, needsEscalation, pairHash, type JuryMember, type JuryPair } from "../core/jury.ts";
import { withinStatedRange } from "../core/within.ts";
import { datedNote, datedReason } from "../core/dated.ts";
import { judgePair, writeFix, type JuryDeps } from "./jury.ts";
import { clip, unescapeMd } from "./quote-view.ts";
import { MODEL_KEY, costUsd, creditsFor, requirePrices, sumCostUsd, extractPage, addStats, emptyStats, type ModelCallResult, type PageExtractionStats } from "./extract.ts";
import type { Db } from "./db.ts";
import * as store from "./store.ts";
import { findPairs, PairingStopped, minoritySide } from "../core/pair.ts";
import type { ExtractedFact } from "../core/facts.ts";
import type { Snippet } from "../core/snippets.ts";
import type { PagePlan } from "../core/discover.ts";
import { planCensusPages, type CensusPlanOptions } from "../core/census-plan.ts";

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
  /** Picks which listed pages a capped run reads; the first `cap` of what it returns are read. */
  choose?: (plan: PagePlan[]) => PagePlan[];
  /** Told how many pages were listed and how many will be read, before reading starts. */
  onPlan?: (read: number, listed: number) => void | Promise<void>;
  cap: number;
  /**
   * A census of a site too big to read in full: the docs pages under `prefix`, the chooser's `cap` pages (pricing, limits and quotas
   * first) and every page in `must`. The site keeps `label`, which says so on its row. `census` is set for such a run.
   */
  plan?: CensusPlanOptions & { label: string };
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


/** Writes the run's end with the error, so a run that fails is never left open. */
async function failRun(db: Db, runId: number, e: unknown): Promise<void> {
  await store.finishRun(db, runId, { error: e instanceof Error ? e.message.slice(0, 200) : "failed" }).catch(() => undefined);
}

export const MAX_CRAWL_DELAY_SECONDS = 10;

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
  try {

  let plan = opts.census ? disc.plan : (opts.choose ? opts.choose(disc.plan) : disc.plan).slice(0, opts.cap);
  let listedInDocs = disc.plan.length;
  if (opts.plan) {
    const chosen = planCensusPages(disc.plan, opts.plan);
    plan = chosen.pages;
    listedInDocs = chosen.listed;
    await store.setSitePlan(db, siteId, { pageCount: chosen.listed, label: opts.plan.label });
    if (chosen.mustAdded > 0) disc.notes.push(`${chosen.mustAdded} named page${chosen.mustAdded === 1 ? " is" : "s are"} not in the site's list and ${chosen.mustAdded === 1 ? "was" : "were"} read anyway.`);
  } else {
    await store.setSitePlan(db, siteId, { pageCount: disc.plan.length, label: null });
  }
  await opts.onPlan?.(plan.length, listedInDocs);
  // A Crawl-delay is honoured up to 10 seconds a page; a longer one is capped and the note says so.
  const asked = disc.robots.crawlDelay ?? 0;
  const crawlDelayMs = Math.min(asked, MAX_CRAWL_DELAY_SECONDS) * 1000;
  if (asked > MAX_CRAWL_DELAY_SECONDS) disc.notes.push(`robots.txt asks for a Crawl-delay of ${asked} s; the crawl waits ${MAX_CRAWL_DELAY_SECONDS} s between pages instead.`);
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
      delayMs: Math.max(opts.delayMs ?? 250, crawlDelayMs),
      sleep: opts.sleep,
      shouldStop: opts.deadline ? () => Date.now() > opts.deadline! : undefined,
    },
  );

  const summary = await store.crawlSummary(db, siteId);
  const result: CrawlResult = {
    siteId, runId, listed: listedInDocs, attempted: started, unchangedPages: unchanged, newOrChangedPages: changed,
    stoppedEarly: started < plan.length, skippedByCap: Math.max(0, listedInDocs - plan.length), source: disc.source, listedByLlms: disc.listedByLlms, listedBySitemap: disc.listedBySitemap,
    notes: disc.notes, ms: Date.now() - t0,
  };
  await store.finishRun(db, runId, { ...result, capApplied: opts.census && !opts.plan ? null : opts.cap, summary });
  return result;
  } catch (e) {
    await failRun(db, runId, e);
    throw e;
  }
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
  /** Called when a page's facts are saved. */
  /** Batches of one page asked at the same time. */
  batchConcurrency?: number;
  /** Read at most this many snippets of a page; a page with more is read from its first ones. */
  maxSnippetsPerPage?: number;
  onPage?: (page: { title: string | null; url: string }, facts: ExtractedFact[]) => Promise<void> | void;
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
  try {
  requirePrices([opts.model]);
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
      const all = await store.loadSnippets(db, page.id);
      const snippets = opts.maxSnippetsPerPage ? all.slice(0, opts.maxSnippetsPerPage) : all;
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
        batchConcurrency: opts.batchConcurrency,
      };
      const r = await extractPage(deps, { url: page.url, title: page.title, sha: page.sha }, snippets);
      await store.saveFacts(db, { id: page.id, sha: page.sha }, modelKey, r.facts, r.stats.unanswered === 0);
      addStats(total, r.stats);
      factsStored += r.facts.length;
      processed++;
      await opts.onPage?.({ title: page.title ?? null, url: page.url }, r.facts);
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
  } catch (e) {
    await failRun(db, runId, e);
    throw e;
  }
}

export interface PairResult {
  runId: number;
  facts: number;
  pairs: number;
  strict: number;
  loose: number;
  /** Pairs lined up only through the synonym map and page titles; the jury decides them. */
  candidate: number;
  unitWording: number;
  stoppedBecause?: "deadline" | "limit";
  stopReason?: string;
}

export async function runPair(db: Db, siteId: number, model: string, opts: { deadline?: number; maxPairs?: number; maxWork?: number } = {}): Promise<PairResult> {
  const runId = await store.startRun(db, siteId, "pair", false);
  try {
  await store.backfillValuePositions(db);
  await store.rekeyHandChecks(db);
  const facts = await store.loadPairFacts(db, siteId, MODEL_KEY(model));
  let pairs: ReturnType<typeof findPairs>;
  const resumedFrom = await store.getPairCursor(db, siteId);
  try {
    pairs = findPairs(facts, { levels: ["strict", "loose", "candidate"], maxPairs: opts.maxPairs, maxWork: opts.maxWork, from: resumedFrom, wrap: false, known: await store.storedPairIdentities(db, siteId), shouldStop: opts.deadline ? () => Date.now() > opts.deadline! : undefined });
  } catch (e) {
    // Out of time or over the work limit: the pairs found so far are added, and the pairs stored before stay as they were.
    if (!(e instanceof PairingStopped)) throw e;
    await store.replacePairs(db, siteId, e.partial, { keepOthers: true });
    await store.setPairCursor(db, siteId, e.resumeAt);
    const stopped: PairResult = {
      runId, facts: facts.length, pairs: e.partial.length, strict: e.partial.filter((p) => p.level === "strict").length, loose: e.partial.filter((p) => p.level === "loose").length,
      candidate: e.partial.filter((p) => p.level === "candidate").length, unitWording: e.partial.filter((p) => p.kind === "unit_wording").length,
      stoppedBecause: e.message.includes("deadline") ? "deadline" : "limit", stopReason: e.message,
    };
    await store.finishRun(db, runId, stopped);
    return stopped;
  }
  // A pass resumed from a cursor holds only the buckets after it; the pairs of the buckets before it were stored by earlier runs.
  await store.replacePairs(db, siteId, pairs, resumedFrom ? { keepOthers: true } : undefined);
  await store.setPairCursor(db, siteId, null);
  const result: PairResult = {
    runId, facts: facts.length, pairs: pairs.length,
    strict: pairs.filter((p) => p.level === "strict").length,
    loose: pairs.filter((p) => p.level === "loose").length,
    candidate: pairs.filter((p) => p.level === "candidate").length,
    unitWording: pairs.filter((p) => p.kind === "unit_wording").length,
  };
  await store.finishRun(db, runId, result);
  return result;
  } catch (e) {
    await failRun(db, runId, e);
    throw e;
  }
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
  deadline?: number;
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
  stoppedBecause: "done" | "budget" | "deadline";
}

/**
 * Asks the model about the given snippets, with the same cache and follow-up pass as a crawl, and
 * keeps what it answered for each page as a recording. A recording can be replayed later with no
 * model call. Snippets already in the cache cost nothing.
 */
export async function runRecord(db: Db, pages: RecordPage[], opts: RecordOptions): Promise<RecordResult> {
  requirePrices([opts.model]);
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
    if (opts.deadline && Date.now() > opts.deadline) {
      stoppedBecause = "deadline";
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


// ---- The jury ---------------------------------------------------------------------------------

export interface JuryOptions {
  members: JuryMember[];
  /** The stronger jury, asked only about pairs the cheap jury split on, and candidates it was not unanimous about. */
  strong?: JuryMember[];
  /** Judge pairs again that already have a verdict, unless a person has checked them. Cached votes are not asked for again. */
  rejudge?: boolean;
  call(member: JuryMember, system: string, user: string, maxTokens: number): Promise<ModelCallResult>;
  /** Stop starting pairs once this many dollars have been spent on votes and fix wording in this run. */
  budgetUsd: number;
  /** Judge at most this many pairs, strongest first. */
  limit?: number;
  concurrency?: number;
  deadline?: number;
  sleep?: (ms: number) => Promise<void>;
  /** The kind of scan the finished run is saved as. A visitor's live check is saved as 'live'. */
  scanKind?: "census" | "live";
  /** Called when a pair has its verdict, with the first vote reasons. */
  onPair?: (p: { a: string; b: string; verdict: "red" | "grey"; why: string; missing?: string[] }) => Promise<void> | void;
}

export interface JuryResult {
  runId: number;
  pairsQueued: number;
  pairsJudged: number;
  /** Pairs still waiting for a verdict because the budget or the time ran out. */
  pairsLeft: number;
  reds: number;
  strongReds: number;
  greys: number;
  calls: number;
  cacheHits: number;
  failedVotes: number;
  byModel: { model: string; calls: number; tokensIn: number; tokensOut: number; usd: number }[];
  fixes: number;
  /** Pairs a code rule put straight to grey because one side is a range or list of options holding the other. */
  ruleGreys: number;
  escalated: number;
  spentUsdThisRun: number;
  creditsThisRun: number;
  /** Jury and fix wording credits for the whole site, from the stored votes. */
  creditsForSite: number;
  stoppedBecause: "done" | "budget" | "deadline" | "limit";
}

/** The order pairs reach the jury: pairs lined up by wording first, then the candidates, with pairs on different pages ahead of pairs on one page. */
export function juryOrder(q: store.QueuedPair[]): store.QueuedPair[] {
  const rank = (p: store.QueuedPair) => (p.level === "strict" ? 0 : p.level === "candidate" ? 1 : 2) * 2 + (p.pair.a.url === p.pair.b.url ? 1 : 0);
  return [...q].sort((x, y) => rank(x) - rank(y) || x.pairId - y.pairId);
}

/** The reason a pair is grey on sight: a side that is a dated page (a blog post, a changelog entry) is never a rival to a current page. */
export function datedPairNote(q: store.QueuedPair): string | null {
  const a = datedReason({ url: q.pair.a.url, publishedOn: q.publishedA, headingPath: q.pair.a.headingPath });
  const b = datedReason({ url: q.pair.b.url, publishedOn: q.publishedB, headingPath: q.pair.b.headingPath });
  if (!a && !b) return null;
  return datedNote(a && b ? "both" : a ? "A" : "B", (a ?? b)!);
}

/**
 * Code only, no model calls: every pair of the site with a dated side becomes grey with the reason "dated page", whether the
 * jury has seen it or not. A pair a person checked is left as the person ruled. Safe to repeat.
 */
export async function applyDatedPages(db: Db, siteId: number): Promise<{ marked: number; wasRed: number; handKept: number; twinsRuled: number }> {
  let marked = 0;
  let wasRed = 0;
  let handKept = 0;
  const reds = new Set((await db.sql<{ pair_id: number }>`SELECT c.pair_id FROM clashes c JOIN pairs pr ON pr.id = c.pair_id WHERE pr.site_id = ${siteId} AND c.verdict = 'red'`).map((r) => r.pair_id));
  for (const item of await store.loadJuryQueue(db, siteId)) {
    const note = datedPairNote(item);
    if (!note) continue;
    if (item.handChecked) {
      handKept++;
      continue;
    }
    await store.saveVotes(db, item.pairId, []);
    await store.saveClash(db, item.pairId, { verdict: "grey", strength: null, agreeing: 0, voted: 0 }, null, { greyNote: note });
    marked++;
    if (reds.has(item.pairId)) wasRed++;
  }
  const twinsRuled = await store.spreadHandChecksToTwins(db, siteId);
  return { marked, wasRed, handKept, twinsRuled };
}

export async function runJury(db: Db, siteId: number, model: string, opts: JuryOptions): Promise<JuryResult> {
  const runId = await store.startRun(db, siteId, "jury", false);
  try {
  requirePrices([...opts.members, ...(opts.strong ?? [])].map((m) => m.model));
  const all = await store.loadPairFacts(db, siteId, MODEL_KEY(model));
  const factById = new Map(all.map((f) => [f.id, f] as const));
  const queue = juryOrder((await store.loadJuryQueue(db, siteId)).filter((p) => !p.handChecked && (opts.rejudge || !p.judged)));
  const slice = opts.limit ? queue.slice(0, opts.limit) : queue;
  const usage = new Map<string, { calls: number; tokensIn: number; tokensOut: number }>();
  let usd = 0;
  let calls = 0;
  let cacheHits = 0;
  let failed = 0;
  let judged = 0;
  let reds = 0;
  let strong = 0;
  let greys = 0;
  let fixes = 0;
  let ruleGreys = 0;
  let escalated = 0;
  let stoppedBecause: JuryResult["stoppedBecause"] = "done";

  const allow = () => {
    if (usd >= opts.budgetUsd) {
      stoppedBecause = "budget";
      return false;
    }
    if (opts.deadline && Date.now() > opts.deadline) {
      stoppedBecause = "deadline";
      return false;
    }
    return true;
  };
  const deps: JuryDeps = {
    call: async (member, system, user, maxTokens) => {
      const r = await opts.call(member, system, user, maxTokens);
      const u = usage.get(member.model) ?? { calls: 0, tokensIn: 0, tokensOut: 0 };
      u.calls++;
      u.tokensIn += r.tokensIn;
      u.tokensOut += r.tokensOut;
      usage.set(member.model, u);
      usd += costUsd(member.model, r.tokensIn, r.tokensOut);
      calls++;
      return r;
    },
    cache: { get: (h, k) => store.juryCacheGet(db, h, k), put: (h, k, t) => store.juryCachePut(db, h, k, t) },
    log: (e) => store.recordCall(db, runId, e.member.model, null, { purpose: e.purpose, snippets: 0, tokensIn: e.tokensIn, tokensOut: e.tokensOut, ms: e.ms, ok: e.ok, retry: e.retry }),
    allowCall: allow,
    sleep: opts.sleep,
  };

  await runPool(
    slice,
    async (item) => {
      if (!allow()) return;
      const fa = factById.get(item.factA);
      const fb = factById.get(item.factB);
      // Code first: a dated page is never a rival to a current page.
      const dated = datedPairNote(item);
      if (dated) {
        await store.saveVotes(db, item.pairId, []);
        await store.saveClash(db, item.pairId, { verdict: "grey", strength: null, agreeing: 0, voted: 0 }, null, { greyNote: dated });
        ruleGreys++;
        judged++;
        greys++;
        if (opts.onPair) await opts.onPair({ a: `${unescapeMd(item.pair.a.value)} ${item.pair.a.unit}`.trim(), b: `${unescapeMd(item.pair.b.value)} ${item.pair.b.unit}`.trim(), verdict: "grey", why: dated });
        return;
      }
      // A value inside a stated range or list of options is not a contradiction of it.
      const within = fa && fb ? withinStatedRange(fa, fb) : null;
      if (within) {
        // The rule decided this pair, so no earlier model vote stays on file beside it.
        await store.saveVotes(db, item.pairId, []);
        await store.saveClash(db, item.pairId, { verdict: "grey", strength: null, agreeing: 0, voted: 0 }, null, { greyNote: within });
        ruleGreys++;
        judged++;
        greys++;
        return;
      }
      const recs = await judgePair(deps, opts.members, item.pair);
      cacheHits += recs.filter((r) => r.cached).length;
      failed += recs.filter((r) => !r.vote && !r.error?.includes("budget")).length;
      // A pair with a missing vote because the budget closed is left for a later run.
      if (recs.some((r) => !r.vote && r.error?.includes("budget"))) return;
      let strongRecs: Awaited<ReturnType<typeof judgePair>> | null = null;
      if (opts.strong && needsEscalation(item.level, decide(recs.map((r) => r.vote)).agreeing)) {
        strongRecs = await judgePair(deps, opts.strong, item.pair);
        cacheHits += strongRecs.filter((r) => r.cached).length;
        failed += strongRecs.filter((r) => !r.vote && !r.error?.includes("budget")).length;
        if (strongRecs.some((r) => !r.vote && r.error?.includes("budget"))) return;
        escalated++;
      }
      const all3 = [...recs, ...(strongRecs ?? [])];
      await store.saveVotes(db, item.pairId, all3.map((r) => ({ model: r.member.model, vote: r.vote, ms: r.ms, tokensIn: r.tokensIn, tokensOut: r.tokensOut })));
      const verdict = decideWithEscalation(item.level, recs.map((r) => r.vote), strongRecs ? strongRecs.map((r) => r.vote) : null);
      let fix: { sentence: string | null; side: "a" | "b"; tokensIn: number; tokensOut: number } | null = null;
      if (verdict.verdict === "red") {
        const side = fa && fb ? minoritySide(all, { a: fa, b: fb }) : "b";
        const w = await writeFix(deps, opts.members[0], item.pair, side);
        if (w.sentence) fixes++;
        fix = { sentence: w.sentence, side, tokensIn: w.tokensIn, tokensOut: w.tokensOut };
      }
      await store.saveClash(db, item.pairId, verdict, fix, { escalated: verdict.escalated });
      judged++;
      if (opts.onPair) await opts.onPair({ a: `${unescapeMd(item.pair.a.value)} ${item.pair.a.unit}`.trim() + ` \u00b7 ${clip(unescapeMd(item.pair.a.quote), 100, unescapeMd(item.pair.a.value))}`, b: `${unescapeMd(item.pair.b.value)} ${item.pair.b.unit}`.trim() + ` \u00b7 ${clip(unescapeMd(item.pair.b.quote), 100, unescapeMd(item.pair.b.value))}`, verdict: verdict.verdict === "red" ? "red" : "grey", why: clip(unescapeMd(recs.map((r) => r.vote?.reason).find((x) => x) ?? ""), 160), missing: recs.filter((r) => !r.vote && !r.error?.includes("budget")).map((r) => r.member.label) });
      if (verdict.verdict === "red") {
        reds++;
        if (verdict.strength === "3of3") strong++;
      } else greys++;
    },
    { concurrency: opts.concurrency ?? 3, delayMs: 0, shouldStop: () => !allow() },
  );

  const left = (await store.loadJuryQueue(db, siteId)).filter((p) => !p.judged).length;
  const site = await store.crawlSummary(db, siteId);
  const [fc] = await db.sql<{ n: number }>`SELECT count(*)::int AS n FROM facts f JOIN pages p ON p.id = f.page_id WHERE p.site_id = ${siteId} AND f.model <> 'code' AND f.page_sha = p.sha256`;
  const [totals] = await db.sql<{ reds: number; greys: number }>`
    SELECT (count(*) FILTER (WHERE c.verdict = 'red'))::int AS reds, (count(*) FILTER (WHERE c.verdict = 'grey'))::int AS greys
    FROM clashes c JOIN pairs pr ON pr.id = c.pair_id WHERE pr.site_id = ${siteId}`;
  const siteUsage = await store.juryUsage(db, siteId);
  const siteUsd = sumCostUsd(siteUsage).usd;
  await store.saveScan(db, siteId, { pagesRead: site.read, pagesSkipped: site.notRead, facts: fc.n, reds: totals.reds, greys: totals.greys, credits: creditsFor(siteUsd) }, opts.scanKind);
  const result: JuryResult = {
    runId, pairsQueued: queue.length, pairsJudged: judged, pairsLeft: left, reds, strongReds: strong, greys, calls, cacheHits, failedVotes: failed,
    byModel: [...usage.entries()].map(([m, u]) => ({ model: m, ...u, usd: costUsd(m, u.tokensIn, u.tokensOut) })),
    fixes, ruleGreys, escalated, spentUsdThisRun: usd, creditsThisRun: creditsFor(usd), creditsForSite: creditsFor(siteUsd),
    stoppedBecause: left === 0 ? "done" : opts.limit && slice.length < queue.length && stoppedBecause === "done" ? "limit" : stoppedBecause,
  };
  await store.finishRun(db, runId, result);
  return result;
  } catch (e) {
    await failRun(db, runId, e);
    throw e;
  }
}

export interface JuryRecordResult {
  pairs: number;
  spentUsd: number;
  stoppedBecause: "done" | "budget" | "deadline";
  votesAsked: number;
}

/**
 * Asks the jury about pairs sent by the caller, keeping each pair's votes and fix sentence as a recording that can be
 * replayed offline. Answers already in the cache cost nothing.
 */
export async function runJuryRecord(
  db: Db,
  name: string,
  pairs: JuryPair[],
  opts: { members: JuryMember[]; call: JuryOptions["call"]; budgetUsd: number; deadline?: number; sleep?: (ms: number) => Promise<void> },
): Promise<JuryRecordResult> {
  requirePrices(opts.members.map((m) => m.model));
  let usd = 0;
  let asked = 0;
  let stopped: JuryRecordResult["stoppedBecause"] = "done";
  const allow = () => {
    if (usd >= opts.budgetUsd) {
      stopped = "budget";
      return false;
    }
    if (opts.deadline && Date.now() > opts.deadline) {
      stopped = "deadline";
      return false;
    }
    return true;
  };
  const deps: JuryDeps = {
    call: async (member, system, user, maxTokens) => {
      const r = await opts.call(member, system, user, maxTokens);
      usd += costUsd(member.model, r.tokensIn, r.tokensOut);
      asked++;
      return r;
    },
    cache: { get: (h, k) => store.juryCacheGet(db, h, k), put: (h, k, t) => store.juryCachePut(db, h, k, t) },
    log: (e) => store.recordCall(db, null, e.member.model, null, { purpose: e.purpose, snippets: 0, tokensIn: e.tokensIn, tokensOut: e.tokensOut, ms: e.ms, ok: e.ok, retry: e.retry, note: name }),
    allowCall: allow,
    sleep: opts.sleep,
  };
  const entries: Record<string, { votes: Record<string, unknown> }> = {};
  await runPool(
    pairs,
    async (pair) => {
      if (!allow()) return;
      const recs = await judgePair(deps, opts.members, pair);
      entries[pairHash(pair)] = {
        votes: Object.fromEntries(recs.map((r) => [r.member.model, { vote: r.vote, error: r.error ?? null, tokensIn: r.tokensIn, tokensOut: r.tokensOut, ms: r.ms }])),
      };
    },
    { concurrency: 3, delayMs: 0, shouldStop: () => !allow() },
  );
  await store.cacheDelete(db, `rec:${name}`, "recording", "jury");
  await store.cachePut(db, `rec:${name}`, "recording", "jury", JSON.stringify({ name, model: JURY_PROMPT_VERSION, members: opts.members.map((m) => m.model), recordedAt: new Date().toISOString(), entries }));
  return { pairs: Object.keys(entries).length, spentUsd: usd, stoppedBecause: stopped, votesAsked: asked };
}
