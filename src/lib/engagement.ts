// What readers can do on a clash card: report "Not a clash?" and paste a link to a fix. Reports are counted once per caller
// (a salted hash); links wait for a person's approval and are never shown before it.
import type { Db } from "./db.ts";
import { parseGithubUrl } from "./github-url.ts";

/** Open reports from this many different callers hide a card until a person re-checks it. */
export const FLAGS_TO_HIDE = 2;
const MAX_PENDING_PER_CLASH = 10;

/**
 * Reports never hide a card a person has already checked: a card marked checked by hand, or ruled not a clash by hand, stays listed
 * however many readers report it. `c` is the clashes alias.
 */
export const NOT_HIDDEN_SQL = (c: string) => `(${c}.hand_checked OR ${c}.checked_not_clash OR (SELECT count(*) FROM flags fl WHERE fl.clash_id = ${c}.id AND fl.cleared_at IS NULL AND fl.bucket IS NOT NULL) < ${FLAGS_TO_HIDE})`;

/** The same rule for code that already holds the counts. */
export const isHiddenByReports = (open: number, handChecked: boolean, checkedNotClash: boolean): boolean => open >= FLAGS_TO_HIDE && !handChecked && !checkedNotClash;

export interface FlagResult {
  /** False when this caller had already reported the card. */
  added: boolean;
  open: number;
  hidden: boolean;
}

/** Records one report from a caller. The caller is a bucket name from callerBucket, never an address. */
export async function addFlag(db: Db, clashId: number, bucket: string, note: string | null): Promise<FlagResult | null> {
  const [c] = await db.sql<{ id: number; hand_checked: boolean; checked_not_clash: boolean }>`SELECT c.id, c.hand_checked, c.checked_not_clash FROM clashes c JOIN pairs pr ON pr.id = c.pair_id JOIN sites s ON s.id = pr.site_id WHERE c.id = ${clashId} AND s.published_at IS NOT NULL AND c.import_batch IS NULL AND pr.import_batch IS NULL`;
  if (!c) return null;
  const clean = note ? note.replace(/\s+/g, " ").trim().slice(0, 240) : null;
  const ins = await db.sql<{ id: number }>`INSERT INTO flags (clash_id, note, bucket) VALUES (${clashId}, ${clean}, ${bucket}) ON CONFLICT (clash_id, bucket) WHERE bucket IS NOT NULL DO NOTHING RETURNING id`;
  const [n] = await db.sql<{ n: number }>`SELECT count(*)::int AS n FROM flags WHERE clash_id = ${clashId} AND cleared_at IS NULL AND bucket IS NOT NULL`;
  return { added: ins.length > 0, open: n.n, hidden: isHiddenByReports(n.n, c.hand_checked, c.checked_not_clash) };
}

export interface FlagCount {
  clash: number;
  open: number;
  total: number;
  hidden: boolean;
  notes: string[];
}

/** For the admin route: every card with at least one report. */
export async function flagCounts(db: Db): Promise<FlagCount[]> {
  const rows = await db.sql<{ clash: number; open: number; total: number; notes: string[] | null; checked: boolean }>`
    SELECT f.clash_id AS clash, count(*) FILTER (WHERE f.cleared_at IS NULL)::int AS open, count(*)::int AS total,
           array_remove(array_agg(f.note ORDER BY f.id DESC) FILTER (WHERE f.cleared_at IS NULL), NULL) AS notes,
           bool_or(c.hand_checked OR c.checked_not_clash) AS checked
    FROM flags f JOIN clashes c ON c.id = f.clash_id GROUP BY f.clash_id ORDER BY open DESC, f.clash_id`;
  return rows.map((r) => ({ clash: r.clash, open: r.open, total: r.total, hidden: isHiddenByReports(r.open, r.checked, false), notes: r.notes ?? [] }));
}

/** After a person re-checked the card: its open reports are closed and it shows again. */
export async function clearFlags(db: Db, clashId: number): Promise<number> {
  const r = await db.sql<{ n: number }>`WITH u AS (UPDATE flags SET cleared_at = NOW() WHERE clash_id = ${clashId} AND cleared_at IS NULL RETURNING 1) SELECT count(*)::int AS n FROM u`;
  return r[0]?.n ?? 0;
}

export type SubmitResult = { ok: true; kind: "pr" | "issue"; url: string; already: boolean } | { ok: false; error: string };

/** Stores a pasted GitHub link for a card, waiting for approval. */
export async function submitFix(db: Db, clashId: number, link: string): Promise<SubmitResult> {
  const ref = parseGithubUrl(link);
  if (!ref) return { ok: false, error: "paste a link to a pull request or an issue on github.com" };
  const [c] = await db.sql<{ id: number }>`SELECT c.id FROM clashes c JOIN pairs pr ON pr.id = c.pair_id JOIN sites s ON s.id = pr.site_id WHERE c.id = ${clashId} AND s.published_at IS NOT NULL AND c.import_batch IS NULL AND pr.import_batch IS NULL`;
  if (!c) return { ok: false, error: "no such card" };
  const [pending] = await db.sql<{ n: number }>`SELECT count(*)::int AS n FROM fixes WHERE clash_id = ${clashId} AND approved_at IS NULL`;
  if (pending.n >= MAX_PENDING_PER_CLASH) return { ok: false, error: "this card already has links waiting for approval" };
  const ins = await db.sql<{ id: number }>`INSERT INTO fixes (clash_id, url, kind, state, source) VALUES (${clashId}, ${ref.url}, ${ref.kind}, 'pending', 'visitor') ON CONFLICT (clash_id, url) WHERE clash_id IS NOT NULL DO NOTHING RETURNING id`;
  return { ok: true, kind: ref.kind, url: ref.url, already: ins.length === 0 };
}

export interface FixLink {
  id: number;
  url: string;
  kind: string;
  state: string;
  review: string | null;
  mergedAt: string | null;
  checkedAt: string | null;
  title: string | null;
  noticeUrl?: string | null;
}

/** The fix links of a card that a person approved; nothing pending is ever returned here. */
export async function approvedFixes(db: Db, clashId: number): Promise<FixLink[]> {
  const rows = await db.sql<{ id: number; url: string; kind: string; state: string; review: string | null; merged_at: Date | string | null; checked_at: Date | string | null; title: string | null; notice_url: string | null }>`
    SELECT id, url, kind, state, review, merged_at, checked_at, title, notice_url FROM fixes WHERE clash_id = ${clashId} AND approved_at IS NOT NULL ORDER BY id`;
  const iso = (d: Date | string | null) => (d ? new Date(d).toISOString() : null);
  return rows.map((r) => ({ id: r.id, url: r.url, kind: r.kind, state: r.state, review: r.review, mergedAt: iso(r.merged_at), checkedAt: iso(r.checked_at), title: r.title, noticeUrl: r.notice_url }));
}

/** For the admin route: links waiting for a person. */
export async function pendingFixes(db: Db): Promise<{ id: number; clash: number; url: string; kind: string }[]> {
  return db.sql<{ id: number; clash: number; url: string; kind: string }>`SELECT id, clash_id AS clash, url, kind FROM fixes WHERE approved_at IS NULL ORDER BY id`;
}

export async function decideFix(db: Db, id: number, approve: boolean): Promise<boolean> {
  if (approve) {
    const r = await db.sql<{ id: number }>`UPDATE fixes SET approved_at = NOW(), state = 'open' WHERE id = ${id} AND approved_at IS NULL RETURNING id`;
    return r.length > 0;
  }
  const r = await db.sql<{ id: number }>`DELETE FROM fixes WHERE id = ${id} AND approved_at IS NULL RETURNING id`;
  return r.length > 0;
}
