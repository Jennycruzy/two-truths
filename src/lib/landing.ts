// The live Netlify card on the landing page and in the first game round. The quotes are read
// from the live docs pages by code, checked word for word, and stored in the database;
// the page then reads them back from the database.
import { compareQuantities, normaliseFactValue } from "../core/units.ts";
import { findQuote } from "../core/text.ts";
import type { PageText } from "../core/page.ts";
import type { Db } from "./db.ts";
import { readPage, type FetchOptions } from "./fetcher.ts";
import * as store from "./store.ts";

const DOCS = "https://docs.netlify.com";
const DOMAIN = "docs.netlify.com";

export interface Source {
  slot: "landing-a" | "landing-b" | "round-c";
  url: string;
  mdUrl: string;
  /** What this page says about free-plan backup retention. */
  attribute: string;
  /** `shown` is the single fact the quote states, for a card: a table row is cut down to its own cell. */
  pick(page: PageText): { quote: string; days: number; shown: string } | null;
}

const cells = (row: string) => row.split(" | ").map((c) => c.trim());
const header = (u: { tableHeader?: string }) => cells(u.tableHeader ?? "");

export const SOURCES: Source[] = [
  {
    slot: "landing-a",
    url: `${DOCS}/build/data-and-storage/netlify-database/backup-and-recovery/`,
    mdUrl: `${DOCS}/build/data-and-storage/netlify-database/backup-and-recovery.md`,
    attribute: "on-schedule backup retention",
    pick(page) {
      for (const u of page.units) {
        if (u.kind !== "row") continue;
        const c = cells(u.text);
        const at = header(u).findIndex((h) => /on-schedule backup retention/i.test(h));
        const m = at > 0 ? c[at]?.match(/^(\d+)\s*days?$/i) : null;
        if (c[0] === "Free" && m) return { quote: u.text, days: Number(m[1]), shown: `Free plan · on-schedule backup retention: ${c[at]}` };
      }
      return null;
    },
  },
  {
    slot: "round-c",
    url: `${DOCS}/build/data-and-storage/netlify-database/billing-and-usage/`,
    mdUrl: `${DOCS}/build/data-and-storage/netlify-database/billing-and-usage.md`,
    attribute: "on-schedule backup retention",
    pick(page) {
      for (const u of page.units) {
        if (u.kind !== "row") continue;
        const c = cells(u.text);
        const free = header(u).findIndex((h) => h === "Free");
        const m = free > 0 ? c[free]?.match(/^(\d+)\s*days?$/i) : null;
        if (/^on-schedule backup retention$/i.test(c[0]) && m) return { quote: u.text, days: Number(m[1]), shown: `Free plan · on-schedule backup retention: ${c[free]}` };
      }
      return null;
    },
  },
  {
    slot: "landing-b",
    url: `${DOCS}/manage/billing/billing-for-credit-based-plans/credit-based-pricing-plans/`,
    mdUrl: `${DOCS}/manage/billing/billing-for-credit-based-plans/credit-based-pricing-plans.md`,
    attribute: "backup retention",
    pick(page) {
      for (const u of page.units) {
        if (u.kind !== "row") continue;
        const c = cells(u.text);
        const free = header(u).findIndex((h) => h === "Free");
        if (c[0] !== "Netlify Database" || free < 1) continue;
        const cell = c[free] ?? "";
        const m = cell.match(/(\d+)-day backup retention/i);
        if (m) return { quote: cell, days: Number(m[1]), shown: `Free plan · Netlify Database: ${m[0]}` };
      }
      return null;
    },
  },
];

export interface FeaturedQuote {
  slot: string;
  url: string;
  title: string | null;
  /** The whole stored quote, word for word. For a table row this holds several figures. */
  quote: string;
  /** The one fact this card is about, in a line with a single value. */
  shown: string;
  days: number;
  seenAt: string;
  attribute: string;
}

/** How many day values a text holds. "30-90 days" is one range, so it counts once. */
export function dayValues(text: string): number {
  return (text.match(/\d[\d,.]*(?:\s*(?:-|–|to)\s*\d[\d,.]*)?[-\s]?days?\b/gi) ?? []).length;
}

export interface RoundCard {
  q: FeaturedQuote;
  odd: boolean;
}

/** Two cards agree and one differs, in the order a, c, b. Anything else is not a round. */
export function buildRound(card: LandingCard | null): RoundCard[] {
  if (!card?.c) return [];
  const round = [
    { q: card.a, odd: card.a.days !== card.c.days },
    { q: card.c, odd: false },
    { q: card.b, odd: card.b.days !== card.c.days },
  ];
  return round.filter((r) => r.odd).length === 1 && dayValues(card.c.shown) === 1 ? round : [];
}

export interface LandingCard {
  a: FeaturedQuote;
  b: FeaturedQuote;
  /** A third page that agrees with the first, used as the other half of the first game round. */
  c: FeaturedQuote | null;
  seenAt: string;
}

export interface RefreshResult {
  found: boolean;
  slots: string[];
  reason?: string;
}

/**
 * Reads the three pages, stores their quotes, and records whether the pages still disagree. Any failure (a page that
 * cannot be read, a figure that is gone, an error from the database) leaves the stored card exactly as it was. The
 * card is only removed when all three pages were read and they now agree. The new rows are written in one statement.
 */
export async function refreshLanding(db: Db, fetchOpts: FetchOptions): Promise<RefreshResult> {
  const runId = await store.startRun(db, null, "landing", false);
  try {
    return await readAndStore(db, fetchOpts, runId);
  } catch (e) {
    await store.finishRun(db, runId, { found: false, error: e instanceof Error ? e.message.slice(0, 200) : "failed" });
    return { found: false, slots: [], reason: "the refresh failed; the stored card is unchanged" };
  }
}

async function readAndStore(db: Db, fetchOpts: FetchOptions, runId: number): Promise<RefreshResult> {
  const siteRows = await db.sql<{ id: number }>`
    INSERT INTO sites (domain, source, base_url) VALUES (${DOMAIN}, 'llms', ${DOCS})
    ON CONFLICT (domain) DO UPDATE SET base_url = EXCLUDED.base_url RETURNING id`;
  const siteId = siteRows[0].id;

  const picked: { source: Source; quote: string; shown: string; days: number; pageId: number; sha: string; offset: number }[] = [];
  let reason: string | undefined;
  for (const source of SOURCES) {
    const res = await readPage({ url: source.url, mdUrl: source.mdUrl, origin: "llms" }, {
      opts: fetchOpts, robots: { rules: [] }, mdStyle: null,
    });
    if (!res.ok) {
      reason = `${source.url}: ${res.reason}`;
      break;
    }
    const hit = source.pick(res.page);
    const at = hit ? findQuote(res.page.text, hit.quote) : null;
    if (!hit || !at) {
      reason = `${source.url}: the retention figure is no longer on this page`;
      break;
    }
    const saved = await store.savePage(db, siteId, res, "llms");
    picked.push({ source, quote: at.text, shown: hit.shown, days: hit.days, pageId: saved.pageId, sha: res.sha256, offset: at.start });
  }

  // A page that could not be read, or a figure that is gone, keeps the last good card and is tried again later.
  if (picked.length < SOURCES.length) {
    await store.finishRun(db, runId, { found: false, error: reason });
    return { found: false, slots: [], reason };
  }

  const a = picked.find((p) => p.source.slot === "landing-a");
  const b = picked.find((p) => p.source.slot === "landing-b");
  const differ = a && b && compareQuantities(normaliseFactValue(String(a.days), "days")!, normaliseFactValue(String(b.days), "days")!) === "differ";
  if (!differ) {
    // All three pages were read and they agree: there is no clash to show.
    await db.sql`DELETE FROM featured WHERE slot IN ('landing-a', 'landing-b', 'round-c')`;
    await store.finishRun(db, runId, { found: false, reason: "the pages now agree" });
    return { found: false, slots: [], reason: "the pages now agree" };
  }

  const rows = picked.map((p) => {
    const norm = normaliseFactValue(String(p.days), "days")!;
    return { slot: p.source.slot, attribute: p.source.attribute, page_id: p.pageId, sha: p.sha, days: p.days, quote: p.quote, offset: p.offset, shown: p.shown, norm_lo: norm.lo, norm_hi: norm.hi, unit_norm: norm.unit, dimension: norm.dimension };
  });
  // One statement: new facts, the featured rows pointing at them, and the old facts of those pages removed. It either
  // all happens or none of it does, and a card is never empty in between.
  await db.sql`
    WITH input AS (
      SELECT * FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb)
        AS x(slot text, attribute text, page_id int, sha text, days double precision, quote text, "offset" int, shown text,
             norm_lo double precision, norm_hi double precision, unit_norm text, dimension text)
    ), nf AS (
      INSERT INTO facts (page_id, page_sha, subject, attribute, scope, value_num, unit, value_norm, unit_norm, quote, quote_offset, model,
                         value_text, value_hi, value_norm_hi, qualifier, dimension)
      SELECT page_id, sha, 'Netlify Database', attribute, 'Free plan', days, 'days', norm_lo, unit_norm, quote, "offset", 'code',
             days::text, days, norm_hi, 'exact', dimension FROM input
      ON CONFLICT (page_sha, model, quote, attribute, COALESCE(scope, ''), COALESCE(value_text, '')) DO UPDATE SET value_num = EXCLUDED.value_num WHERE facts.import_batch IS NULL
      RETURNING id, page_id
    ), fe AS (
      INSERT INTO featured (slot, fact_id, shown)
      SELECT i.slot, nf.id, i.shown FROM input i JOIN nf ON nf.page_id = i.page_id
      ON CONFLICT (slot) DO UPDATE SET fact_id = EXCLUDED.fact_id, shown = EXCLUDED.shown, set_at = NOW()
      RETURNING slot
    )
    -- a page whose fact is still hidden in an open copy is left as it is (the card keeps its old facts) until that copy is published
    DELETE FROM facts WHERE model = 'code' AND page_id IN (SELECT page_id FROM nf) AND id NOT IN (SELECT id FROM nf)`;
  const slots = picked.map((p) => p.source.slot);
  await store.finishRun(db, runId, { found: true, slots });
  return { found: true, slots };
}

interface FeaturedRow {
  slot: string;
  url: string;
  title: string | null;
  quote: string;
  shown: string | null;
  value_num: number;
  attribute: string;
  fetched_at: Date | string;
}

export async function getLandingCard(db: Db): Promise<LandingCard | null> {
  const rows = await db.sql<FeaturedRow>`
    SELECT ft.slot, p.url, p.title, f.quote, ft.shown, f.value_num, f.attribute, p.fetched_at
    FROM featured ft JOIN facts f ON f.id = ft.fact_id JOIN pages p ON p.id = f.page_id
    JOIN sites s ON s.id = p.site_id AND s.published_at IS NOT NULL
    WHERE f.import_batch IS NULL AND p.import_batch IS NULL`;
  const by = new Map(rows.map((r) => [r.slot, r]));
  const a = by.get("landing-a");
  const b = by.get("landing-b");
  if (!a || !b) return null;
  const view = (r: FeaturedRow): FeaturedQuote => ({
    slot: r.slot, url: r.url, title: r.title, quote: r.quote, shown: r.shown ?? r.quote, days: Number(r.value_num), attribute: r.attribute,
    seenAt: new Date(r.fetched_at).toISOString(),
  });
  const c = by.get("round-c");
  const latest = [a, b, c].filter(Boolean).map((r) => new Date(r!.fetched_at).getTime());
  return { a: view(a), b: view(b), c: c ? view(c) : null, seenAt: new Date(Math.max(...latest)).toISOString() };
}

/** When the pages were last read for the card, whether or not they disagreed. */
export async function lastLandingCheck(db: Db): Promise<Date | null> {
  const rows = await db.sql<{ ended: Date | string | null }>`SELECT ended FROM runs WHERE stage = 'landing' AND ended IS NOT NULL AND NOT (stats ? 'error') ORDER BY id DESC LIMIT 1`;
  return rows[0]?.ended ? new Date(rows[0].ended) : null;
}

export interface CensusNumbers {
  sites: number;
  pagesRead: number;
  facts: number;
  pairs: number;
}

/** What the engine has stored so far. Anything that is zero is left out by the page. */
export async function getCensusNumbers(db: Db): Promise<CensusNumbers> {
  const [r] = await db.sql<{ sites: number; pages: number; facts: number; pairs: number }>`
    SELECT
      (SELECT count(DISTINCT p.site_id) FROM pages p JOIN sites s ON s.id = p.site_id WHERE p.status = 'read' AND p.snippet_count IS NOT NULL AND p.import_batch IS NULL AND s.published_at IS NOT NULL)::int AS sites,
      (SELECT count(*) FROM pages p JOIN sites s ON s.id = p.site_id WHERE p.status = 'read' AND p.import_batch IS NULL AND s.published_at IS NOT NULL)::int AS pages,
      (SELECT count(*) FROM facts f JOIN pages p ON p.id = f.page_id JOIN sites s ON s.id = p.site_id WHERE f.model <> 'code' AND f.import_batch IS NULL AND p.import_batch IS NULL AND s.published_at IS NOT NULL)::int AS facts,
      (SELECT count(*) FROM pairs q JOIN sites s ON s.id = q.site_id WHERE q.kind = 'differs' AND q.import_batch IS NULL AND s.published_at IS NOT NULL)::int AS pairs`;
  return { sites: r.sites, pagesRead: r.pages, facts: r.facts, pairs: r.pairs };
}

const HOUR = 3600 * 1000;
/** A good read is renewed after 20 hours: the refresh runs every 6 hours, so the card is read about once a day, never every other day, and a stored card is kept whatever a read does. */
export const REFRESH_AFTER_MS = 20 * HOUR;
/**
 * A run ends a few seconds after the hourly tick that started it, so the next tick finds a wait of 1 h minus those seconds.
 * Waits are met within this slack so a one-hour back-off lands on the next tick and not the one after.
 */
export const TICK_SLACK_MS = 5 * 60 * 1000;

/** What a page view shows: the stored card, read from the database and nothing else. */
export async function loadLandingCard(db: Db): Promise<LandingCard | null> {
  return getLandingCard(db);
}

/**
 * Whether the card is due for a refresh: the last good read is over 20 hours old, and the last attempts did not fail
 * recently. After each failed attempt in a row the wait doubles (1 h, 2 h, 4 h, up to 12 h).
 */
export async function landingDue(db: Db, now: () => number = Date.now): Promise<boolean> {
  const recent = await db.sql<{ ended: Date | string | null; failed: boolean }>`
    SELECT ended, (stats ? 'error') AS failed FROM runs WHERE stage = 'landing' AND ended IS NOT NULL ORDER BY id DESC LIMIT 8`;
  if (recent.length === 0) return true;
  const last = new Date(recent[0].ended!).getTime();
  if (!recent[0].failed) return now() - last >= REFRESH_AFTER_MS - TICK_SLACK_MS;
  let failures = 0;
  for (const r of recent) {
    if (!r.failed) break;
    failures++;
  }
  return now() - last >= Math.min(2 ** (failures - 1), 12) * HOUR - TICK_SLACK_MS;
}

/** Reads the live pages when the card is due. Called by the hourly scheduled function; never by a page view. */
export async function refreshLandingIfDue(db: Db, fetchOpts: FetchOptions, now: () => number = Date.now): Promise<RefreshResult | null> {
  if (!(await landingDue(db, now))) return null;
  return refreshLanding(db, fetchOpts);
}
