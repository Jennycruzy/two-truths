// The live check's suggestions and what a site that opens as it is has to show. A suggestion is a small docs site with an llms.txt
// that nobody has checked in the last day, so a click starts a real check: pages read, numbers extracted, pairs voted on.
import type { Db } from "./db.ts";
import { providerOf } from "./figures.ts";
import { FRESH_HOURS } from "./livecheck.ts";

export interface Chip {
  host: string;
  note: string;
}

/** Docs sites whose llms.txt answers with a list of pages, several of them about pricing, limits, quotas or plans (checked on 14 Dec by reading each llms.txt), so a check is likely to reach pairs for the vote. */
export const CHIP_POOL: Chip[] = [
  { host: "docs.turso.tech", note: "database plans and limits" },
  { host: "elevenlabs.io", note: "voice API limits and plans" },
  { host: "docs.together.ai", note: "model rate limits" },
  { host: "docs.apify.com", note: "platform limits" },
  { host: "docs.convex.dev", note: "database limits" },
  { host: "resend.com", note: "email sending limits and plans" },
  { host: "docs.exa.ai", note: "search API rate limits" },
  { host: "docs.trigger.dev", note: "run limits and plans" },
  { host: "docs.e2b.dev", note: "sandbox limits" },
  { host: "docs.upstash.com", note: "database limits and pricing" },
  { host: "docs.axiom.co", note: "ingest limits and plans" },
  { host: "docs.sentry.io", note: "quotas and rate limits" },
];

/** Hosts a live check would open as they are: a published site with a saved scan, or a check started within FRESH_HOURS. */
export async function recentlyChecked(db: Db, now: () => number = Date.now): Promise<Set<string>> {
  const since = new Date(now() - FRESH_HOURS * 3600_000).toISOString();
  const rows = await db.sql<{ domain: string }>`
    SELECT s.domain FROM sites s WHERE s.published_at IS NOT NULL AND EXISTS (SELECT 1 FROM scans sc WHERE sc.site_id = s.id AND sc.import_batch IS NULL)
    UNION SELECT domain FROM live_checks WHERE created_at > ${since}::timestamptz AND status IN ('queued', 'running', 'done')`;
  return new Set(rows.map((r) => r.domain));
}

/** Up to `count` suggestions that have not been checked recently, rotating by the hour so visitors in turn see different sites. */
export function pickChips(pool: Chip[], taken: Set<string>, count = 5, now: () => number = Date.now): Chip[] {
  const free = pool.filter((c) => !taken.has(c.host));
  if (free.length === 0) return [];
  const start = Math.floor(now() / 3600_000) % free.length;
  return Array.from({ length: Math.min(count, free.length) }, (_, i) => free[(start + i) % free.length]);
}

export interface SavedInfo {
  domain: string;
  /** "census" for a site read by the engine, "live" for a visitor's check. */
  kind: string;
  checkedAt: string | null;
  hoursAgo: number | null;
  /** The calls made then, by model; none are made now. */
  calls: number;
  byModel: { model: string; provider: string; calls: number }[];
  /** The stored calls of the last live check, newest last, when there was one. */
  stored: { provider: string; model: string; purpose: string; verdict: string }[];
}

/** What a site that opens as it is shows: when it was checked, and the calls that check made, with their models. */
export async function savedInfo(db: Db, domain: string, now: () => number = Date.now): Promise<SavedInfo | null> {
  const [site] = await db.sql<{ id: number; kind: string | null; at: Date | string | null }>`
    SELECT s.id, (SELECT sc.kind FROM scans sc WHERE sc.site_id = s.id AND sc.import_batch IS NULL ORDER BY sc.id DESC LIMIT 1) AS kind,
           (SELECT sc.ended FROM scans sc WHERE sc.site_id = s.id AND sc.import_batch IS NULL ORDER BY sc.id DESC LIMIT 1) AS at
    FROM sites s WHERE s.domain = ${domain}`;
  if (!site) return null;
  const perModel = await db.sql<{ model: string; calls: number }>`
    SELECT v.model, count(*)::int AS calls FROM votes v JOIN pairs pr ON pr.id = v.pair_id WHERE pr.site_id = ${site.id} AND pr.import_batch IS NULL GROUP BY v.model
    UNION ALL
    SELECT mc.model, count(*)::int FROM model_calls mc JOIN runs r ON r.id = mc.run_id WHERE r.site_id = ${site.id} AND r.stage = 'extract' AND mc.import_batch IS NULL GROUP BY mc.model`;
  const merged = new Map<string, number>();
  for (const r of perModel) merged.set(r.model.split("/")[0], (merged.get(r.model.split("/")[0]) ?? 0) + r.calls);
  const byModel = [...merged.entries()].map(([model, calls]) => ({ model, provider: providerOf(model), calls })).sort((a, b) => b.calls - a.calls);
  const [chk] = await db.sql<{ id: number; calls: number }>`SELECT id, calls FROM live_checks WHERE domain = ${domain} AND status = 'done' ORDER BY id DESC LIMIT 1`;
  const stored = chk
    ? (await db.sql<{ body: Record<string, string> }>`SELECT body FROM live_events WHERE check_id = ${chk.id} AND kind = 'gateway' ORDER BY id LIMIT 40`).map((e) => ({
        provider: String(e.body.provider ?? ""), model: String(e.body.model ?? ""), purpose: String(e.body.purpose ?? ""), verdict: String(e.body.verdict ?? ""),
      }))
    : [];
  const at = site.at ? new Date(site.at).toISOString() : null;
  return {
    domain, kind: site.kind ?? "census", checkedAt: at, hoursAgo: at ? Math.max(0, Math.round((now() - new Date(at).getTime()) / 360_000) / 10) : null,
    calls: chk ? chk.calls : byModel.reduce((n, m) => n + m.calls, 0), byModel, stored,
  };
}
