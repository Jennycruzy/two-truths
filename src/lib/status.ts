// The numbers the engine has produced, read back from the database for /api/engine/status
// and for the census page.
import type { Db } from "./db.ts";
import { creditsFor, hasPrice, sumCostUsd } from "./extract.ts";
import * as store from "./store.ts";
import { groupReds, uniqueCards } from "./clash-view.ts";
import type { ClashView } from "./store.ts";
import { numToken, type RedRef } from "./census-view.ts";
import { getCensusNumbers } from "./landing.ts";
import { siteFigures, siteFunnel, totalFigures, type Figure, type SiteCards, type Totals } from "./numbers.ts";

export interface SiteStatus {
  domain: string;
  source: string;
  /** "census": read in full for the census. "live": a capped live check a visitor started (up to 30 pages). */
  edition: "census" | "live";
  listed: number;
  /** How the pages were chosen when the site was too big to read in full ("pricing, limits and quotas pages"); null when every listed page was read. */
  plan: string | null;
  read: number;
  notRead: number;
  notReadByReason: Record<string, number>;
  snippets: number;
  charsBefore: number;
  charsAfter: number;
  reductionRatio: number;
  facts: number;
  pairs: { total: number; strict: number; loose: number; candidate: number; unitWording: number };
  /** The cards as the pages show them (cards that share one fact are one card). The same numbers are listed in `figures`. */
  cards: SiteCards;
  /** The red cards, with the numbers on each side, so a fix can be tied to its card. */
  redRefs: RedRef[];
  /** The numbers the check page shows for this site, with their labels. */
  figures: Figure[];
  /** From facts to red cards: how many are left after each step. */
  funnel: Figure[];
  /** What the jury ruled on pairs: one row per pair, so a card that groups several pairs counts several here. */
  jury: { redPairs: number; strongRedPairs: number; greyPairs: number; waiting: number; credits: number } | null;
  lastCrawl: unknown;
  lastExtract: unknown;
}

export interface EngineStatus {
  sites: SiteStatus[];
  /** Across every published site: the strip on the landing page. */
  totals: Totals;
  totalFigures: Figure[];
  model: {
    calls: number;
    tokensIn: number;
    tokensOut: number;
    costUsd: number;
    credits: number;
    /** Models in the call log that have no price; their calls are counted but add nothing to costUsd. */
    unpriced: string[];
    byModel: { model: string; calls: number; tokensIn: number; tokensOut: number; priced: boolean }[];
  };
}

/**
 * One site's status: every count a page shows for it, worked out from one read of its cards. The census, the check page, the site
 * page and the JSON all take their numbers from here, so a number is the same wherever it is printed. A page that has already read
 * the site's cards passes them in, so its list and its counts come from the same moment.
 */
export async function siteStatus(db: Db, s: { id: number; domain: string; source: string; read_plan: string | null; page_count: number | null }, preloaded?: ClashView[]): Promise<SiteStatus | null> {
  const found = await store.crawlSummary(db, s.id);
  if (found.listed === 0) return null;
  // a capped census stores only the pages it read; the site's own count of what its docs list is the number to show
  const summary = s.read_plan ? { ...found, listed: Math.max(found.listed, s.page_count ?? 0) } : found;
  const [f] = await db.sql<{ n: number }>`SELECT count(*)::int AS n FROM facts f JOIN pages p ON p.id = f.page_id WHERE p.site_id = ${s.id} AND f.model <> 'code' AND f.page_sha = p.sha256 AND f.import_batch IS NULL AND p.import_batch IS NULL`;
  const [p] = await db.sql<{ total: number; strict: number; loose: number; candidate: number; wording: number }>`
    SELECT count(*)::int AS total,
           (count(*) FILTER (WHERE match_level = 'strict' AND kind = 'differs'))::int AS strict,
           (count(*) FILTER (WHERE match_level = 'loose' AND kind = 'differs'))::int AS loose,
           (count(*) FILTER (WHERE match_level = 'candidate' AND kind = 'differs'))::int AS candidate,
           (count(*) FILTER (WHERE kind = 'unit_wording'))::int AS wording
    FROM pairs WHERE site_id = ${s.id} AND import_batch IS NULL`;
  const crawl = await db.sql<{ stats: unknown }>`SELECT stats FROM runs WHERE site_id = ${s.id} AND stage = 'crawl' AND import_batch IS NULL ORDER BY id DESC LIMIT 1`;
  const extract = await db.sql<{ stats: unknown }>`SELECT stats FROM runs WHERE site_id = ${s.id} AND stage = 'extract' AND import_batch IS NULL ORDER BY id DESC LIMIT 1`;
  const [j] = await db.sql<{ reds: number; strong: number; greys: number; dated: number; waiting: number }>`
    SELECT (count(*) FILTER (WHERE c.verdict = 'red'))::int AS reds,
           (count(*) FILTER (WHERE c.verdict = 'red' AND c.strength = '3of3'))::int AS strong,
           (count(*) FILTER (WHERE c.verdict = 'grey'))::int AS greys,
           (count(*) FILTER (WHERE c.verdict = 'grey' AND c.grey_note LIKE 'dated page%'))::int AS dated,
           (SELECT count(*) FROM pairs q WHERE q.site_id = ${s.id} AND q.import_batch IS NULL AND q.kind = 'differs' AND NOT EXISTS (SELECT 1 FROM clashes c2 WHERE c2.pair_id = q.id))::int AS waiting
    FROM clashes c JOIN pairs pr ON pr.id = c.pair_id WHERE pr.site_id = ${s.id} AND c.import_batch IS NULL AND pr.import_batch IS NULL`;
  const usage = await store.juryUsage(db, s.id);
  const juryUsd = sumCostUsd(usage).usd;
  const [ce] = await db.sql<{ n: number }>`SELECT count(*)::int AS n FROM scans WHERE site_id = ${s.id} AND kind = 'census' AND import_batch IS NULL`;
  const isCensus = ce.n > 0;
  const clashes = preloaded ?? (await store.listClashes(db, s.id));
  const groups = groupReds(clashes);
  const checked = groups.filter((g) => g.members.some((m) => m.handChecked)).length;
  const cards: SiteCards = { red: groups.length, redCheckedByHand: checked, redNotYetChecked: groups.length - checked, grey: uniqueCards(clashes.filter((c) => c.verdict === "grey")).length };
  const pairs = { total: p.total, strict: p.strict, loose: p.loose, candidate: p.candidate, unitWording: p.wording };
  return {
    domain: s.domain, source: s.source, edition: isCensus ? "census" : "live", plan: s.read_plan ?? null, ...summary, facts: f.n, pairs, cards,
    redRefs: groups.map((g) => ({ id: g.lead.id, ids: g.members.map((m) => m.id), pairs: g.members.map((m) => [numToken(m.a.value), numToken(m.b.value)] as [string | null, string | null]) })),
    figures: siteFigures({ listed: summary.listed, read: summary.read, notRead: summary.notRead, snippets: summary.snippets, facts: f.n, pairs, cards }),
    funnel: siteFunnel({ facts: f.n, pairsDifferent: pairs.strict + pairs.loose + pairs.candidate, redPairs: j.reds, greyPairs: j.greys, datedPairs: j.dated, waiting: j.waiting, cards }),
    jury: j.reds + j.greys > 0 ? { redPairs: j.reds, strongRedPairs: j.strong, greyPairs: j.greys, waiting: j.waiting, credits: Number(creditsFor(juryUsd).toFixed(3)) } : null,
    lastCrawl: crawl[0]?.stats ?? null, lastExtract: relabelExtract(extract[0]?.stats ?? null),
  };
}

export async function engineStatus(db: Db): Promise<EngineStatus> {
  const sites = await db.sql<{ id: number; domain: string; source: string; read_plan: string | null; page_count: number | null }>`SELECT id, domain, source, read_plan, page_count FROM sites WHERE published_at IS NOT NULL ORDER BY id`;
  const out: SiteStatus[] = [];
  for (const s of sites) {
    const one = await siteStatus(db, s);
    if (one) out.push(one);
  }
  const perModel = await db.sql<{ model: string; calls: number; tin: number; tout: number }>`
    SELECT model, count(*)::int AS calls, coalesce(sum(tokens_in), 0)::int AS tin, coalesce(sum(tokens_out), 0)::int AS tout
    FROM model_calls WHERE import_batch IS NULL GROUP BY model ORDER BY model`;
  const priced = sumCostUsd(perModel.map((m) => ({ model: m.model, tokensIn: m.tin, tokensOut: m.tout })));
  const usd = priced.usd;
  const byModel = perModel.map((m) => ({ model: m.model, calls: m.calls, tokensIn: m.tin, tokensOut: m.tout, priced: hasPrice(m.model.split("/")[0]) }));
  const totals: Totals = { ...(await getCensusNumbers(db)), redCardsCheckedByHand: out.reduce((n, s) => n + s.cards.redCheckedByHand, 0) };
  return {
    sites: out,
    totals,
    totalFigures: totalFigures(totals),
    model: {
      calls: byModel.reduce((n, m) => n + m.calls, 0),
      tokensIn: byModel.reduce((n, m) => n + m.tokensIn, 0),
      tokensOut: byModel.reduce((n, m) => n + m.tokensOut, 0),
      costUsd: Number(usd.toFixed(6)),
      credits: Number(creditsFor(usd).toFixed(3)),
      unpriced: priced.unpriced,
      byModel,
    },
  };
}

/** How long the public pages reuse one reading of the status. */
export const STATUS_CACHE_MS = 5 * 60_000;

/**
 * The status, worked out at most once per STATUS_CACHE_MS for the whole site and kept in the database, so a page that is asked for
 * again and again (with any query string) reads one stored row instead of running the counting queries each time.
 */
export async function cachedEngineStatus(db: Db, now: () => number = Date.now): Promise<EngineStatus> {
  const [hit] = await db.sql<{ body: EngineStatus; computed_at: Date | string }>`SELECT body, computed_at FROM status_cache WHERE name = 'engine'`;
  // a stored reading from before the figures were added has no totals and is worked out again
  if (hit && hit.body?.totals && now() - new Date(hit.computed_at).getTime() < STATUS_CACHE_MS && now() >= new Date(hit.computed_at).getTime()) return hit.body;
  const status = await engineStatus(db);
  await db.sql`
    INSERT INTO status_cache (name, body, computed_at) VALUES ('engine', ${JSON.stringify(status)}::jsonb, ${new Date(now()).toISOString()})
    ON CONFLICT (name) DO UPDATE SET body = EXCLUDED.body, computed_at = EXCLUDED.computed_at`;
  return status;
}

/**
 * The last extract run's own numbers. Its fact count is what that run wrote, which can include facts on pages that have changed
 * since, so it is labelled as that run's and is not the number of facts extracted that the pages show.
 */
function relabelExtract(stats: unknown): unknown {
  if (!stats || typeof stats !== "object") return stats;
  const { factsStored, ...rest } = stats as Record<string, unknown>;
  return factsStored === undefined ? rest : { ...rest, factsWrittenByThatRun: factsStored };
}
