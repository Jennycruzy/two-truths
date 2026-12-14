// The fix tracker: reads the state of tracked GitHub pull requests and issues from GitHub's public API, without a token,
// and stores it. Each request carries the ETag from the last answer, and an unchanged answer (304) does not count against
// GitHub's request limit. Nothing here reads, sends or stores a credential.
import type { Db } from "./db.ts";
import { UPSTREAM } from "./upstream.ts";
import { parseGithubUrl } from "./github-url.ts";

type Fetch = (url: string, init?: { headers?: Record<string, string> }) => Promise<{ status: number; headers: { get(name: string): string | null }; json(): Promise<unknown> }>;

export interface SyncResult {
  checked: number;
  changed: number;
  unchanged: number;
  failed: number;
  /** True when GitHub said the request limit is used up; the rest waits for the next run. */
  limited: boolean;
}

interface Tracked {
  id: number;
  url: string;
  kind: string;
  etag: string | null;
  review_etag: string | null;
}

/** Puts the rows of the data file into the table, once each. The wording of a row may change; its tracked state is kept. */
export async function seedUpstream(db: Db): Promise<void> {
  for (const f of UPSTREAM) {
    const kind = f.kind === "pr" ? "pr" : f.kind;
    await db.sql`
      INSERT INTO fixes (clash_id, url, kind, state, approved_at, source, upstream_key, site_domain, what, title)
      VALUES (NULL, ${f.url ?? `upstream:${f.key}`}, ${kind}, 'open', NOW(), 'list', ${f.key}, ${f.site}, ${f.what}, ${f.where})
      ON CONFLICT (upstream_key) WHERE upstream_key IS NOT NULL DO UPDATE SET url = EXCLUDED.url, kind = EXCLUDED.kind, site_domain = EXCLUDED.site_domain, what = EXCLUDED.what, title = EXCLUDED.title`;
  }
}

/**
 * The comment that says a closed pull request was taken in somewhere else: a migration notice (a bot or a maintainer saying the work was
 * moved into an internal repository with its authorship kept), or a plain statement that closing is the merge path and not a rejection.
 * Returns its address, or null when no comment says so, in which case a closed pull request is shown as closed.
 */
export function findNotice(comments: { html_url?: string; body?: string | null }[]): string | null {
  const re = /<!--\s*[\w-]*migration-notice\s*-->|migrated into [^.]{0,60}(?:monorepo|internal|private)|not a rejection|merge path for external contributions/i;
  return comments.find((c) => re.test(c.body ?? ""))?.html_url ?? null;
}

/** The decision on a pull request from its reviews: the latest answer of each reviewer counts. */
export function reviewDecision(reviews: { user?: { login?: string } | null; state?: string }[], requested: number): "approved" | "changes_requested" | "review_required" | null {
  const latest = new Map<string, string>();
  for (const r of reviews) {
    const s = r.state ?? "";
    if (s === "APPROVED" || s === "CHANGES_REQUESTED" || s === "DISMISSED") latest.set(r.user?.login ?? "?", s);
  }
  const states = [...latest.values()];
  if (states.includes("CHANGES_REQUESTED")) return "changes_requested";
  if (states.includes("APPROVED")) return "approved";
  return requested > 0 ? "review_required" : null;
}

async function get(fetchImpl: Fetch, url: string, etag: string | null, agent: string) {
  const headers: Record<string, string> = { accept: "application/vnd.github+json", "user-agent": agent, "x-github-api-version": "2022-11-28" };
  if (etag) headers["if-none-match"] = etag;
  return fetchImpl(url, { headers });
}

/** Polls every tracked GitHub link once. A failure on one link never stops the others; a spent request limit stops the run. */
export async function syncFixes(db: Db, o: { fetchImpl: Fetch; userAgent: string; now?: () => number }): Promise<SyncResult> {
  const now = o.now ?? Date.now;
  await seedUpstream(db);
  const rows = await db.sql<Tracked>`SELECT id, url, kind, etag, review_etag FROM fixes WHERE kind IN ('pr', 'issue') AND approved_at IS NOT NULL ORDER BY checked_at NULLS FIRST, id`;
  const out: SyncResult = { checked: 0, changed: 0, unchanged: 0, failed: 0, limited: false };
  for (const row of rows) {
    const ref = parseGithubUrl(row.url);
    if (!ref) continue;
    out.checked++;
    try {
      const api = `https://api.github.com/repos/${ref.owner}/${ref.repo}`;
      const main = await get(o.fetchImpl, ref.kind === "pr" ? `${api}/pulls/${ref.number}` : `${api}/issues/${ref.number}`, row.etag, o.userAgent);
      if (main.status === 403 || main.status === 429) {
        out.limited = true;
        break;
      }
      if (main.status === 304) {
        await db.sql`UPDATE fixes SET checked_at = ${new Date(now()).toISOString()}, poll_error = NULL WHERE id = ${row.id}`;
        out.unchanged++;
        // a pull request's review may have changed without the pull request changing
        if (ref.kind === "pr") await pollReview(db, o.fetchImpl, o.userAgent, row, `${api}/pulls/${ref.number}`, 0);
        continue;
      }
      if (main.status !== 200) throw new Error(`GitHub answered ${main.status}`);
      const j = (await main.json()) as { state?: string; merged?: boolean; merged_at?: string | null; title?: string; requested_reviewers?: unknown[] };
      const state = j.merged || j.merged_at ? "merged" : j.state === "closed" ? "closed" : "open";
      // a closed pull request that was not merged is "closed" only when no comment says it was taken in elsewhere
      let notice: string | null = null;
      if (state === "closed" && ref.kind === "pr") {
        const cm = await get(o.fetchImpl, `${api}/issues/${ref.number}/comments?per_page=100`, null, o.userAgent);
        if (cm.status === 200) {
          const body = await cm.json();
          if (Array.isArray(body)) notice = findNotice(body as { html_url?: string; body?: string | null }[]);
        }
      }
      await db.sql`UPDATE fixes SET state = ${state}, merged_at = ${j.merged_at ?? null}::timestamptz, notice_url = ${notice}::text, title = coalesce(${j.title ?? null}::text, title), etag = ${main.headers.get("etag")}::text, checked_at = ${new Date(now()).toISOString()}, poll_error = NULL WHERE id = ${row.id}`;
      out.changed++;
      if (ref.kind === "pr") await pollReview(db, o.fetchImpl, o.userAgent, row, `${api}/pulls/${ref.number}`, (j.requested_reviewers ?? []).length);
    } catch (e) {
      out.failed++;
      await db.sql`UPDATE fixes SET poll_error = ${(e instanceof Error ? e.message : "error").slice(0, 200)}, checked_at = ${new Date(now()).toISOString()} WHERE id = ${row.id}`;
    }
  }
  return out;
}

async function pollReview(db: Db, fetchImpl: Fetch, agent: string, row: Tracked, pullUrl: string, requested: number): Promise<void> {
  const r = await get(fetchImpl, `${pullUrl}/reviews?per_page=100`, row.review_etag, agent);
  if (r.status !== 200) return;
  const body = await r.json();
  if (!Array.isArray(body)) return;
  const reviews = body as { user?: { login?: string } | null; state?: string }[];
  await db.sql`UPDATE fixes SET review = ${reviewDecision(reviews, requested)}::text, review_etag = ${r.headers.get("etag")}::text WHERE id = ${row.id}`;
}

export interface TrackedFix {
  key: string | null;
  site: string | null;
  where: string | null;
  what: string | null;
  url: string | null;
  kind: string;
  state: string;
  review: string | null;
  mergedAt: string | null;
  checkedAt: string | null;
  /** The comment that says a closed pull request was taken in elsewhere. */
  noticeUrl: string | null;
}

/** The tracked fixes of the list in src/data, as stored; with a domain, only that site's. */
export async function listTracked(db: Db, domain?: string): Promise<TrackedFix[]> {
  const rows = await db.sql<{ upstream_key: string; site_domain: string; title: string; what: string; url: string; kind: string; state: string; review: string | null; merged_at: Date | string | null; checked_at: Date | string | null; notice_url: string | null }>`
    SELECT upstream_key, site_domain, title, what, url, kind, state, review, merged_at, checked_at, notice_url FROM fixes
    WHERE upstream_key IS NOT NULL AND (${domain ?? null}::text IS NULL OR site_domain = ${domain ?? null}::text) ORDER BY id`;
  const iso = (d: Date | string | null) => (d ? new Date(d).toISOString() : null);
  return rows.map((r) => ({ key: r.upstream_key, site: r.site_domain, where: r.title, what: r.what, url: r.url.startsWith("upstream:") ? null : r.url, kind: r.kind, state: r.state, review: r.review, mergedAt: iso(r.merged_at), checkedAt: iso(r.checked_at), noticeUrl: r.notice_url }));
}
