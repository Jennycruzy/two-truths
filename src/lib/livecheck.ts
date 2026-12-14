// A live check: a visitor pastes a docs address, and a capped check runs now. The page watches it through the numbers in the
// database and the list of Netlify AI Gateway calls the check writes as it goes. Everything that decides whether a check may
// start (the address, a saved edition, one check per visitor, the daily credit budget) is here, in code.
import type { Db } from "./db.ts";
import { refusal } from "./fetcher.ts";
import type { PagePlan } from "../core/discover.ts";
import { pickFocused as pickFocusedPages } from "../core/census-plan.ts";
import { costUsd, creditsFor, MODEL_KEY, type ModelCallResult } from "./extract.ts";
import { runCrawl, runExtract, runJury, runPair } from "./engine.ts";
import { closestPairs } from "../core/pair.ts";
import { clip, showText } from "./quote-view.ts";
import { isChipHost } from "./live-sites.ts";
import { JURY_MEMBERS, JURY_SYSTEM, parseVote, type JuryMember } from "../core/jury.ts";
import { providerOf } from "./figures.ts";
import * as store from "./store.ts";

/** Stop starting new checks when the day's spend reaches this many credits, across all visitors. */
export const DAILY_CREDIT_CAP = 45;
/** Stop starting new checks for good when all live checks together have spent this many credits (LIVE_TOTAL_CAP_CREDITS overrides). */
export const DEFAULT_TOTAL_CAP_CREDITS = 60;
export const totalCapCredits = (env: Record<string, string | undefined> = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {}): number => {
  const v = Number(env.LIVE_TOTAL_CAP_CREDITS);
  return Number.isFinite(v) && v > 0 ? v : DEFAULT_TOTAL_CAP_CREDITS;
};
/** What one check may spend on fact reading and the jury together. */
/** One check may spend at most 15 credits ($0.0833). */
export const CHECK_USD_CAP = 15 / 180;
export const EXTRACT_SHARE_USD = 10 / 180;
export const MAX_PAGES = 24;
export const VISITOR_GAP_SECONDS = 600;
/** A site checked live within this many hours opens its saved edition instead of a new check. */
export const FRESH_HOURS = 24;
export const MAX_RUNNING = 2;
export const MAX_EVENTS = 600;
/** Pages read by the model at the same time: a small pool, so a check ends in about a minute. */
export const EXTRACT_PAGES_AT_ONCE = 5;
export const EXTRACT_BATCHES_AT_ONCE = 2;
/** At most this many fact-reading calls are in flight at once, whatever the pages and batches ask for. */
export const EXTRACT_CONCURRENCY = 6;

/** A counting gate: at most `n` jobs run at once, the rest wait in order. */
export function gate(n: number): <T>(job: () => Promise<T>) => Promise<T> {
  let running = 0;
  const waiting: (() => void)[] = [];
  return async <T>(job: () => Promise<T>): Promise<T> => {
    if (running >= n) await new Promise<void>((ok) => waiting.push(ok));
    running++;
    try {
      return await job();
    } finally {
      running--;
      waiting.shift()?.();
    }
  };
}
/** A page with more snippets than this is read from its first ones, so one huge page cannot take the whole check. */
export const LIVE_SNIPPETS_PER_PAGE = 16;
/** A jury is always given this many pairs to decide: when the strict rules find fewer, the closest ones are added. */
export const MIN_JURY_PAIRS = 3;

const pageTitleOf = (p: { title: string | null; url: string }): string => {
  const t = (p.title ?? "").trim();
  if (t) return clip(showText(t), 80);
  const last = decodeURIComponent(new URL(p.url).pathname.split("/").filter(Boolean).pop() ?? "Home").replace(/\.(md|html?)$/, "");
  return last.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
};
/** A check that has not finished after this long is closed by the sweep, and its half-read site is removed. */
export const STALE_MINUTES = 20;
export const EXTRACT_MODEL = "claude-haiku-5-5";
const JURY_PAIR_LIMIT = 9;

/** The pages most likely to state numbers that can clash: pricing, limits and quota pages first, then the rest in the site's order. */
export function pickFocused(plan: PagePlan[], max = MAX_PAGES): PagePlan[] {
  return pickFocusedPages(plan, max);
}

export type Target = { ok: true; host: string; baseUrl: string } | { ok: false; error: string };

const HOST = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** A docs address as a visitor types it: "docs.example.com" or a full link. Only the site (its https address) is kept. */
export function parseTarget(input: string): Target {
  const text = (input ?? "").trim();
  if (!text || text.length > 200) return { ok: false, error: "paste the address of a docs site, for example docs.example.com" };
  let u: URL;
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return { ok: false, error: "that is not a web address" };
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return { ok: false, error: "only http and https addresses can be checked" };
  if (u.username || u.password) return { ok: false, error: "the address must not carry a login" };
  if (u.port) return { ok: false, error: "only the standard web port can be checked" };
  const host = u.hostname.toLowerCase().replace(/\.+$/, "");
  if (!HOST.test(host) || /^[0-9.]+$/.test(host)) return { ok: false, error: "that is not a public docs site address" };
  return { ok: true, host, baseUrl: `https://${host}` };
}

const day = (now: number) => new Date(now).toISOString().slice(0, 10);

export interface Budget {
  usedCredits: number;
  capCredits: number;
  open: boolean;
  /** Everything live checks have spent since the start, against the hard cap. */
  totalUsedCredits: number;
  totalCapCredits: number;
  /** True when new checks are paused: the hard cap is reached or model calls are switched off. */
  paused: boolean;
}

export const aiCallsOn = (env: Record<string, string | undefined> = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {}): boolean => env.AI_CALLS_ENABLED === "1";

export async function budgetToday(db: Db, now: () => number = Date.now): Promise<Budget> {
  const [r] = await db.sql<{ used: number }>`SELECT credits_used AS used FROM budget WHERE day = ${day(now())}`;
  const used = Number(r?.used ?? 0);
  const [t] = await db.sql<{ total: number }>`SELECT coalesce(sum(credits_used), 0)::float8 AS total FROM budget`;
  const total = Number(t?.total ?? 0);
  const cap = totalCapCredits();
  const paused = total >= cap || !aiCallsOn();
  return { usedCredits: Number(used.toFixed(2)), capCredits: DAILY_CREDIT_CAP, open: used < DAILY_CREDIT_CAP && !paused, totalUsedCredits: Number(total.toFixed(2)), totalCapCredits: cap, paused };
}

export async function addSpend(db: Db, credits: number, now: () => number = Date.now): Promise<void> {
  if (!(credits > 0)) return;
  await db.sql`
    INSERT INTO budget (day, credits_used, cap) VALUES (${day(now())}, ${credits}, ${DAILY_CREDIT_CAP})
    ON CONFLICT (day) DO UPDATE SET credits_used = budget.credits_used + EXCLUDED.credits_used`;
}

/**
 * Closes checks that were queued or running for more than STALE_MINUTES (the background function stopped, or never started) and
 * removes the unpublished site rows of those checks. It also removes any other unpublished site (not part of an import)
 * that has no queued or running check and no check that ended in the last STALE_MINUTES: a check that failed can leave its half-read
 * site behind when its own clean-up fails, and that row would refuse the domain for good ("being updated right now").
 */
export async function sweepStaleChecks(db: Db, now: () => number = Date.now): Promise<{ closed: number; sitesRemoved: number }> {
  const cutoff = new Date(now() - STALE_MINUTES * 60_000).toISOString();
  const [r] = await db.sql<{ closed: number; removed: number }>`
    WITH s AS (
      UPDATE live_checks SET status = 'failed', error = 'the check did not finish', finished_at = NOW()
      WHERE status IN ('queued', 'running') AND created_at < ${cutoff}::timestamptz RETURNING id, site_id
    ), d AS (
      DELETE FROM sites WHERE id IN (SELECT site_id FROM s WHERE site_id IS NOT NULL) AND published_at IS NULL AND import_batch IS NULL RETURNING id
    )
    SELECT (SELECT count(*) FROM s)::int AS closed, (SELECT count(*) FROM d)::int AS removed`;
  const orphans = await db.sql<{ id: number }>`
    DELETE FROM sites st WHERE st.published_at IS NULL AND st.import_batch IS NULL
      AND NOT EXISTS (SELECT 1 FROM live_checks lc WHERE lc.domain = st.domain AND (lc.status IN ('queued', 'running') OR COALESCE(lc.finished_at, lc.created_at) > ${cutoff}::timestamptz))
    RETURNING st.id`;
  return { closed: r?.closed ?? 0, sitesRemoved: (r?.removed ?? 0) + orphans.length };
}

export type StartResult =
  | { kind: "started"; id: number; domain: string }
  | { kind: "joined"; id: number; domain: string }
  | { kind: "saved"; domain: string }
  | { kind: "refused"; reason: "invalid" | "budget" | "busy" | "visitor"; error: string; budget?: Budget; retryAfter?: number; replayId?: number | null; edition?: string | null };

/**
 * Decides whether a check starts. In this order: the address must be a public docs site; a saved edition is opened as it is (a site
 * checked live within 24 hours, or any census edition); a check already running for the site is joined; the day's credit budget must
 * be open; no more than two checks run at once; and one visitor starts one check per 10 minutes.
 */
export async function startCheck(
  db: Db,
  o: { input: string; bucket: string; chip?: boolean; now?: () => number; fetchImpl?: typeof fetch; resolve?: (host: string) => Promise<string[]> },
): Promise<StartResult> {
  const now = o.now ?? Date.now;
  const t = parseTarget(o.input);
  if (!t.ok) return { kind: "refused", reason: "invalid", error: t.error };
  const why = await refusal(t.baseUrl, { fetchImpl: o.fetchImpl ?? fetch, resolve: o.resolve });
  if (why) return { kind: "refused", reason: "invalid", error: `that address cannot be checked: ${why}` };

  await sweepStaleChecks(db, now);
  // a saved edition always opens; new checks are paused when model calls are off or the hard total cap is reached
  const [running] = await db.sql<{ id: number }>`SELECT id FROM live_checks WHERE domain = ${t.host} AND status IN ('queued', 'running') ORDER BY id DESC LIMIT 1`;
  if (running) return { kind: "joined", id: running.id, domain: t.host };

  const [site] = await db.sql<{ id: number; published: boolean; last_scan_at: Date | string | null; kind: string | null }>`
    SELECT s.id, (s.published_at IS NOT NULL) AS published, s.last_scan_at,
           (SELECT sc.kind FROM scans sc WHERE sc.site_id = s.id AND sc.import_batch IS NULL ORDER BY sc.id DESC LIMIT 1) AS kind
    FROM sites s WHERE s.domain = ${t.host}`;
  if (site) {
    if (!site.published) return { kind: "refused", reason: "busy", error: "this site is being updated right now; try again in a few minutes" };
    const fresh = site.last_scan_at && now() - new Date(site.last_scan_at).getTime() < FRESH_HOURS * 3600_000;
    // a suggestion chip always runs a fresh check; a typed address reuses an edition from the last 24 hours
    const chip = o.chip === true && isChipHost(t.host);
    if (!chip && site.kind && (site.kind !== "live" || fresh)) return { kind: "saved", domain: t.host };
  }

  // The budget, the number running, the visitor's gap and the insert happen in one database function under a lock, so two requests
  // that arrive together cannot both pass. The visitor's gap is a sliding window: ten minutes from that visitor's last start.
  const gate = await budgetToday(db, now);
  if (gate.paused) return { kind: "refused", reason: "budget", budget: gate, error: "New live checks are paused. Every saved edition still opens, and the census and the game keep working." };
  const [d] = await db.sql<{ out_outcome: string; out_id: number; out_used: number }>`
    SELECT * FROM start_live_check(${t.host}, ${t.baseUrl}, ${o.bucket}, ${new Date(now()).toISOString()}::timestamptz, ${MAX_RUNNING}::int, ${DAILY_CREDIT_CAP}::double precision, ${VISITOR_GAP_SECONDS}::int, ${STALE_MINUTES * 60}::int)`;
  if (d.out_outcome === "joined") return { kind: "joined", id: d.out_id, domain: t.host };
  if (d.out_outcome === "budget") {
    const budget = await budgetToday(db, now);
    return { kind: "refused", reason: "budget", budget, error: `Today's live-check budget is used up (${budget.usedCredits} of ${budget.capCredits} credits). New checks start again tomorrow. Every saved edition can still be opened.` };
  }
  if (d.out_outcome === "busy") return { kind: "refused", reason: "busy", error: "Two checks are running right now. Try again in a minute." };
  if (d.out_outcome === "visitor") {
    // the wait is never a dead end: it says how long is left, and names the site's latest finished run so the page can open it
    const [last] = await db.sql<{ at: Date | string }>`SELECT created_at AS at FROM live_checks WHERE bucket = ${o.bucket} ORDER BY created_at DESC LIMIT 1`;
    const left = last ? Math.ceil((new Date(last.at).getTime() + VISITOR_GAP_SECONDS * 1000 - now()) / 1000) : VISITOR_GAP_SECONDS;
    const [rep] = await db.sql<{ id: number }>`SELECT id FROM live_checks WHERE domain = ${t.host} AND status = 'done' ORDER BY id DESC LIMIT 1`;
    const [pub] = await db.sql<{ id: number }>`SELECT id FROM sites WHERE domain = ${t.host} AND published_at IS NOT NULL`;
    return { kind: "refused", reason: "visitor", retryAfter: Math.max(1, Math.min(VISITOR_GAP_SECONDS, left)), replayId: rep?.id ?? null, edition: pub ? `/app/site/${t.host}` : null, error: "One live check per visitor every 10 minutes. Saved editions can be opened at any time." };
  }
  return { kind: "started", id: d.out_id, domain: t.host };
}

async function emit(db: Db, checkId: number, kind: "stage" | "gateway" | "note" | "page" | "pair", body: Record<string, unknown>): Promise<void> {
  if (kind === "gateway") await db.sql`UPDATE live_checks SET calls = calls + 1 WHERE id = ${checkId}`;
  await db.sql`
    INSERT INTO live_events (check_id, kind, body)
    SELECT ${checkId}, ${kind}, ${JSON.stringify(body)}::jsonb WHERE (SELECT count(*) FROM live_events WHERE check_id = ${checkId}) < ${MAX_EVENTS}`;
}

const verdictWords = (text: string): { verdict: string; reason: string | null } => {
  const p = parseVote(text);
  // an answer that could not be read is asked once more by the jury; the row says so instead of showing a failure
  if (!p.ok) return { verdict: "unreadable answer, asked once more", reason: null };
  const v = p.vote;
  const verdict = v.same_fact && v.same_scope && v.conflict ? "same fact, same scope, conflict" : !v.same_fact ? "not the same fact" : !v.same_scope ? "different scope" : "no conflict";
  return { verdict, reason: v.reason ? clip(showText(String(v.reason)), 140) : null };
};

export interface LiveDeps {
  fetchImpl: typeof fetch;
  userAgent: string;
  /** A fact-reading call through Netlify AI Gateway (Anthropic). */
  callExtract(system: string, user: string, maxTokens: number): Promise<ModelCallResult>;
  /** A jury or fix-wording call through Netlify AI Gateway, to the member's provider. */
  callJury(member: JuryMember, system: string, user: string, maxTokens: number): Promise<ModelCallResult>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  delayMs?: number;
  /** Epoch milliseconds after which no new work starts. */
  deadline?: number;
}

export interface LiveOutcome {
  status: "done" | "failed" | "skipped";
  credits: number;
  usd: number;
  calls: number;
}

/** Runs a queued check from the first page list to the saved edition. A check that fails keeps what it had read and says why. */
export async function runLiveCheck(db: Db, checkId: number, deps: LiveDeps): Promise<LiveOutcome> {
  const now = deps.now ?? Date.now;
  const [claimed] = await db.sql<{ domain: string; base_url: string }>`UPDATE live_checks SET status = 'running', started_at = NOW() WHERE id = ${checkId} AND status = 'queued' RETURNING domain, base_url`;
  if (!claimed) return { status: "skipped", credits: 0, usd: 0, calls: 0 };
  let usd = 0;
  let calls = 0;
  let createdSite = false;
  // Every gateway call is paid for the moment it returns: the money goes into the day's budget then, so a check that fails halfway
  // has still been counted.
  const pay = async (model: string, r: ModelCallResult) => {
    const cost = costUsd(model, r.tokensIn, r.tokensOut);
    usd += cost;
    await addSpend(db, creditsFor(cost), now);
  };
  const stage = async (s: string, text: string) => {
    await db.sql`UPDATE live_checks SET stage = ${s} WHERE id = ${checkId}`;
    await emit(db, checkId, "stage", { stage: s, text });
  };
  try {
    // The site row is made first and stays unpublished until the check ends, so a half-read site is never listed.
    createdSite = (await db.sql<{ id: number }>`SELECT id FROM sites WHERE domain = ${claimed.domain}`).length === 0;
    const [pre] = await db.sql<{ id: number }>`
      INSERT INTO sites (domain, source, base_url, published_at) VALUES (${claimed.domain}, 'sitemap', ${claimed.base_url}, NULL)
      ON CONFLICT (domain) DO UPDATE SET base_url = sites.base_url RETURNING id`;
    await db.sql`UPDATE live_checks SET site_id = ${pre.id} WHERE id = ${checkId}`;

    await stage("list", "Listing the pages from llms.txt and the sitemap");
    const crawl = await runCrawl(db, {
      baseUrl: claimed.base_url, census: false, cap: MAX_PAGES, userAgent: deps.userAgent, fetchImpl: deps.fetchImpl, sleep: deps.sleep, delayMs: deps.delayMs ?? 250, deadline: deps.deadline,
      choose: (plan) => pickFocused(plan, MAX_PAGES),
      onPlan: async (read, listed) => {
        await db.sql`UPDATE live_checks SET pages_total = ${read}, pages_listed = ${listed}, stage = 'read' WHERE id = ${checkId}`;
        await emit(db, checkId, "stage", { stage: "read", text: `Reading ${read} of ${listed} listed pages, the ones about pricing, limits and quotas first` });
      },
    });
    const siteId = crawl.siteId;
    if (siteId !== pre.id) await db.sql`UPDATE live_checks SET site_id = ${siteId} WHERE id = ${checkId}`;

    await stage("extract", "Reading the numbers on each page with an AI model, through Netlify AI Gateway");
    const before = await store.callTotals(db, MODEL_KEY(EXTRACT_MODEL));
    const spentBefore = costUsd(EXTRACT_MODEL, before.tokensIn, before.tokensOut);
    const budget = await budgetToday(db, now);
    const room = Math.max(0, Math.min(CHECK_USD_CAP, (DAILY_CREDIT_CAP - budget.usedCredits) / 180, (budget.totalCapCredits - budget.totalUsedCredits) / 180));
    const extractUsd = Math.min(EXTRACT_SHARE_USD, room);
    const inFlight = gate(EXTRACT_CONCURRENCY);
    const ex = await runExtract(db, {
      siteId, model: EXTRACT_MODEL, budgetUsd: spentBefore + extractUsd, deadline: deps.deadline, sleep: deps.sleep, concurrency: EXTRACT_PAGES_AT_ONCE, batchConcurrency: EXTRACT_BATCHES_AT_ONCE, maxSnippetsPerPage: LIVE_SNIPPETS_PER_PAGE,
      onPage: async (page, facts) => {
        const f = facts[0];
        await emit(db, checkId, "page", { title: pageTitleOf(page), url: page.url, facts: facts.length, example: f ? clip(`${f.subject}: ${showText(f.quote)}`, 110, showText(String(f.value))) : null });
      },
      call: async (system, user, maxTokens) => {
        const r = await inFlight(() => deps.callExtract(system, user, maxTokens));
        calls++;
        await pay(EXTRACT_MODEL, r);
        await emit(db, checkId, "gateway", { provider: providerOf(EXTRACT_MODEL), model: EXTRACT_MODEL, purpose: "read the numbers in a snippet", ok: r.ok, ms: r.ms, tokensIn: r.tokensIn, tokensOut: r.tokensOut, verdict: r.ok ? "facts returned" : "call failed" });
        return r;
      },
    });
    if (ex.pagesPending > 0) {
      const text = `The budget for this check ran out before the numbers on ${ex.pagesPending} more page${ex.pagesPending === 1 ? "" : "s"} were read, so this edition covers the rest.`;
      await db.sql`UPDATE live_checks SET note = ${text} WHERE id = ${checkId}`;
      await emit(db, checkId, "note", { text });
    }

    await stage("pair", "Lining up facts about the same thing and comparing their numbers");
    const paired = await runPair(db, siteId, EXTRACT_MODEL, { deadline: deps.deadline });
    // When the strict rules find too few pairs, the closest candidates are added so that the jury always has something to vote on.
    const waiting = (await store.loadJuryQueue(db, siteId)).filter((p) => !p.judged).length;
    let added = 0;
    if (waiting < MIN_JURY_PAIRS) {
      const facts = await store.loadPairFacts(db, siteId, MODEL_KEY(EXTRACT_MODEL));
      const extra = closestPairs(facts, MIN_JURY_PAIRS - waiting, await store.storedPairIdentities(db, siteId));
      if (extra.length) {
        await store.replacePairs(db, siteId, extra, { keepOthers: true });
        added = extra.length;
      }
    }
    await emit(db, checkId, "note", { text: `${paired.pairs} pair${paired.pairs === 1 ? "" : "s"} of facts with different numbers found by the rules${added ? `; the ${added} closest other candidate${added === 1 ? "" : "s"} added so the jury has something to vote on` : ""}` });

    const budget2 = await budgetToday(db, now);
    const juryUsd = Math.max(0, Math.min(CHECK_USD_CAP - usd, (DAILY_CREDIT_CAP - budget2.usedCredits) / 180, (budget2.totalCapCredits - budget2.totalUsedCredits) / 180));
    if (juryUsd > 0.001) {
      await stage("jury", "Three models from Anthropic, OpenAI and Google vote on each pair, through Netlify AI Gateway");
      await runJury(db, siteId, EXTRACT_MODEL, {
        members: JURY_MEMBERS, budgetUsd: juryUsd, limit: JURY_PAIR_LIMIT, deadline: deps.deadline, sleep: deps.sleep, scanKind: "live",
        onPair: async (p) => { await emit(db, checkId, "pair", p); },
        call: async (member, system, user, maxTokens) => {
          const r = await deps.callJury(member, system, user, maxTokens);
          calls++;
          await pay(member.model, r);
          const vote = system === JURY_SYSTEM;
          const w = vote && r.ok ? verdictWords(r.text) : { verdict: r.ok ? "fix wording written" : "call failed", reason: null };
          await emit(db, checkId, "gateway", { provider: providerOf(member.model), model: member.model, purpose: vote ? "vote on a pair" : "write fix wording", ok: r.ok, ms: r.ms, tokensIn: r.tokensIn, tokensOut: r.tokensOut, verdict: w.verdict, reason: w.reason });
          return r;
        },
      });
    } else {
      await emit(db, checkId, "note", { text: "The day's credit budget ran out before the jury could vote, so the pairs found are listed without a verdict." });
      const summary = await store.crawlSummary(db, siteId);
      await store.saveScan(db, siteId, { pagesRead: summary.read, pagesSkipped: summary.notRead, facts: ex.factsStored, reds: 0, greys: 0, credits: creditsFor(usd) }, "live");
    }

    await db.sql`UPDATE sites SET published_at = COALESCE(published_at, NOW()) WHERE id = ${siteId}`;
    // the figures strip and the status are worked out again at once, so the numbers move after a check
    await db.sql`DELETE FROM status_cache`;
    const credits = Number(creditsFor(usd).toFixed(3));
    // The saved edition tells the same story as the run: this check's whole cost (reading and voting), the pages it read itself,
    // and the number of pages the site lists.
    const [own] = await db.sql<{ pages_total: number; pages_listed: number; since: Date | string }>`SELECT pages_total, pages_listed, coalesce(started_at, created_at) AS since FROM live_checks WHERE id = ${checkId}`;
    if (own) {
      const [pr] = await db.sql<{ read: number; not_read: number }>`
        SELECT (count(*) FILTER (WHERE status = 'read'))::int AS read, (count(*) FILTER (WHERE status = 'not_read'))::int AS not_read
        FROM pages WHERE site_id = ${siteId} AND import_batch IS NULL AND fetched_at >= ${own.since}`;
      const cap = own.pages_total > 0 ? own.pages_total : Number.MAX_SAFE_INTEGER;
      await db.sql`UPDATE scans SET credits_used = ${credits}, pages_read = ${Math.min(pr.read, cap)}, pages_skipped = ${Math.min(pr.not_read, cap)}
        WHERE id = (SELECT max(id) FROM scans WHERE site_id = ${siteId} AND kind = 'live' AND import_batch IS NULL)`;
      if (own.pages_listed > 0) await db.sql`UPDATE sites SET page_count = ${own.pages_listed} WHERE id = ${siteId}`;
    }
    await db.sql`UPDATE live_checks SET status = 'done', stage = 'done', cost_usd = ${usd}, credits = ${credits}, calls = ${calls}, finished_at = NOW() WHERE id = ${checkId}`;
    await emit(db, checkId, "stage", { stage: "done", text: "Saved as an edition" });
    return { status: "done", credits, usd, calls };
  } catch (e) {
    const message = (e instanceof Error ? e.message : "the check failed").slice(0, 200);
    await db.sql`UPDATE live_checks SET status = 'failed', error = ${message}, cost_usd = ${usd}, credits = ${Number(creditsFor(usd).toFixed(3))}, calls = ${calls}, finished_at = NOW() WHERE id = ${checkId}`;
    await emit(db, checkId, "note", { text: `The check stopped: ${message}` }).catch(() => undefined);
    // A failed check must not lock its domain: the half-read site it made is removed (a site that was already published is left alone).
    if (createdSite) {
      try {
        await db.sql`WITH d AS (DELETE FROM sites WHERE domain = ${claimed.domain} AND published_at IS NULL AND import_batch IS NULL RETURNING id) UPDATE live_checks SET site_id = NULL WHERE id = ${checkId} AND EXISTS (SELECT 1 FROM d)`;
      } catch {
        /* the hourly sweep removes it */
      }
    }
    return { status: "failed", credits: creditsFor(usd), usd, calls };
  }
}

export interface LiveState {
  id: number;
  domain: string;
  status: string;
  stage: string | null;
  error: string | null;
  pagesTotal: number;
  pagesListed: number;
  pagesRead: number;
  pagesNotRead: number;
  /** Pages that have numbers worth reading, and how many of them the model has read so far. */
  numbersPages: number;
  numbersDone: number;
  note: string | null;
  facts: number;
  possibleClashes: number;
  reds: number;
  greys: number;
  calls: number;
  credits: number;
  costUsd: number;
  site: string | null;
  events: { id: number; kind: string; at: string; body: Record<string, unknown> }[];
  /** The last event id returned; ask again with `after` set to it. */
  last: number;
  budget: Budget;
}

/** What the page shows while a check runs: the numbers so far and the events after `after`. */
export async function liveState(db: Db, id: number, after = 0, now: () => number = Date.now): Promise<LiveState | null> {
  const [c] = await db.sql<{ id: number; domain: string; status: string; stage: string | null; error: string | null; note: string | null; pages_total: number; pages_listed: number; site_id: number | null; calls: number; credits: number; cost_usd: number; since: Date | string }>`
    SELECT id, domain, status, stage, error, note, pages_total, pages_listed, site_id, calls, credits, cost_usd, coalesce(started_at, created_at) AS since FROM live_checks WHERE id = ${id}`;
  if (!c) return null;
  let read = 0, notRead = 0, facts = 0, pairs = 0, reds = 0, greys = 0, numbersPages = 0, numbersDone = 0;
  if (c.site_id) {
    const [p] = await db.sql<{ read: number; not_read: number; numbers_pages: number; numbers_done: number }>`
      SELECT (count(*) FILTER (WHERE p.status = 'read'))::int AS read, (count(*) FILTER (WHERE p.status = 'not_read'))::int AS not_read,
             (count(*) FILTER (WHERE p.status = 'read' AND coalesce(p.snippet_count, 0) > 0))::int AS numbers_pages,
             (count(*) FILTER (WHERE p.status = 'read' AND coalesce(p.snippet_count, 0) > 0 AND p.extracted_sha IS NOT DISTINCT FROM p.sha256))::int AS numbers_done
      FROM pages p WHERE p.site_id = ${c.site_id} AND p.import_batch IS NULL AND p.fetched_at >= ${c.since}`;
    const [f] = await db.sql<{ n: number }>`SELECT count(*)::int AS n FROM facts f JOIN pages p ON p.id = f.page_id WHERE p.site_id = ${c.site_id} AND f.model <> 'code' AND f.page_sha = p.sha256 AND f.import_batch IS NULL AND p.import_batch IS NULL`;
    const [q] = await db.sql<{ n: number; reds: number; greys: number }>`
      SELECT count(*)::int AS n, (count(*) FILTER (WHERE c2.verdict = 'red'))::int AS reds, (count(*) FILTER (WHERE c2.verdict = 'grey'))::int AS greys
      FROM pairs pr LEFT JOIN clashes c2 ON c2.pair_id = pr.id AND c2.import_batch IS NULL
      WHERE pr.site_id = ${c.site_id} AND pr.kind = 'differs' AND pr.import_batch IS NULL`;
    [read, notRead, facts, pairs, reds, greys, numbersPages, numbersDone] = [p.read, p.not_read, f.n, q.n, q.reds, q.greys, p.numbers_pages, p.numbers_done];
    // Pages are counted for this check only (fetched since it started), so a site read before under another cap never shows
    // more pages read than this check chose. A later check of the same site re-reads its pages; an older run opened after that
    // falls back to its chosen count.
    if (read + notRead === 0 && c.status === "done") {
      const [all] = await db.sql<{ read: number; not_read: number; numbers_pages: number; numbers_done: number }>`
        SELECT (count(*) FILTER (WHERE p.status = 'read'))::int AS read, (count(*) FILTER (WHERE p.status = 'not_read'))::int AS not_read,
               (count(*) FILTER (WHERE p.status = 'read' AND coalesce(p.snippet_count, 0) > 0))::int AS numbers_pages,
               (count(*) FILTER (WHERE p.status = 'read' AND coalesce(p.snippet_count, 0) > 0 AND p.extracted_sha IS NOT DISTINCT FROM p.sha256))::int AS numbers_done
        FROM pages p WHERE p.site_id = ${c.site_id} AND p.import_batch IS NULL`;
      [read, notRead, numbersPages, numbersDone] = [all.read, all.not_read, all.numbers_pages, all.numbers_done];
    }
    const cap = c.pages_total > 0 ? c.pages_total : Infinity;
    [read, numbersPages, numbersDone] = [Math.min(read, cap), Math.min(numbersPages, cap), Math.min(numbersDone, cap)];
    notRead = Math.min(notRead, Math.max(0, cap - read));
  }
  const events = await db.sql<{ id: number; kind: string; at: Date | string; body: Record<string, unknown> }>`SELECT id, kind, at, body FROM live_events WHERE check_id = ${id} AND id > ${after} ORDER BY id LIMIT 120`;
  return {
    id: c.id, domain: c.domain, status: c.status, stage: c.stage, error: c.error, pagesTotal: c.pages_total, pagesListed: c.pages_listed,
    pagesRead: read, pagesNotRead: notRead, numbersPages, numbersDone, note: c.note, facts, possibleClashes: pairs, reds, greys, calls: c.calls, credits: Number(c.credits), costUsd: Number(c.cost_usd),
    site: c.status === "done" ? c.domain : null,
    events: events.map((e) => ({ id: e.id, kind: e.kind, at: new Date(e.at).toISOString(), body: e.body })),
    last: events.length ? events[events.length - 1].id : after,
    budget: await budgetToday(db, now),
  };
}
