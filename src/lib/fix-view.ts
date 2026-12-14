// One line of words for a tracked fix, from what the fix tracker stored.
import type { FixLink } from "./engagement.ts";
import type { TrackedFix } from "./fixtracker.ts";
import { UPSTREAM } from "./upstream.ts";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const day = (iso: string) => {
  const d = new Date(iso);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
};

/** "clerk" as the company's name in a sentence: the owner of the repository the pull request was opened in. */
const owner = (url: string | null | undefined): string => {
  const o = /github\.com\/([^/]+)\//.exec(url ?? "")?.[1] ?? "";
  return o ? o.charAt(0).toUpperCase() + o.slice(1) : "the company";
};

export function fixLine(f: Pick<FixLink, "kind" | "state" | "review" | "mergedAt"> & { noticeUrl?: string | null; url?: string | null }): string {
  if (f.kind === "form" || f.kind === "forum" || f.state === "reported") return "Reported";
  if (f.state === "merged") return f.mergedAt ? `Merged ${day(f.mergedAt)}` : "Merged";
  // closed without a merge, but taken in elsewhere (moved into an internal repository with its authorship kept): not a rejection
  if (f.state === "closed" && f.noticeUrl) return `Accepted into ${owner(f.url)}'s internal repo, waiting for review`;
  if (f.state === "closed") return "Closed without merging";
  const review = f.review === "approved" ? ", approved" : f.review === "changes_requested" ? ", changes requested" : f.review === "review_required" ? ", review requested" : "";
  return `Open${review}`;
}


export interface FixRow {
  /** The census site the fix belongs to. */
  site: string;
  where: string;
  what: string;
  url: string | null;
  label: string;
  /** The state in words: from the tracker once it has read GitHub, from the list until then. */
  line: string;
  live: boolean;
  /** The comment that says a closed pull request was taken in elsewhere. */
  noticeUrl: string | null;
  /** The two numbers of the clash this fix is about. */
  values: [string, string] | null;
  links?: { label: string; url: string }[];
}

/** The fixes of the data file with the state the tracker has stored; without a tracker answer the list's own wording stands. */
export function fixRows(tracked: TrackedFix[], domain?: string): FixRow[] {
  const by = new Map(tracked.map((t) => [t.key, t]));
  return UPSTREAM.filter((f) => !domain || f.site === domain).map((f) => {
    const t = by.get(f.key);
    const live = !!t?.checkedAt;
    return { site: f.site, where: f.where, what: f.what, url: f.url, label: f.label, line: live && t ? fixLine({ kind: t.kind, state: t.state, review: t.review, mergedAt: t.mergedAt, noticeUrl: t.noticeUrl ?? f.notice ?? null, url: f.url }) : f.state, live, noticeUrl: (live && t ? t.noticeUrl : null) ?? f.notice ?? null, values: f.values ?? null, links: f.links ?? (f.url ? [{ label: f.label, url: f.url }] : []) };
  });
}

export interface FixSummaryItem {
  state: "merged" | "accepted" | "reported";
  /** "Cloudflare (#36318)", "Clerk", "Netlify" */
  text: string;
  links: { label: string; url: string }[];
}

const company = (r: FixRow): string => {
  const m = /github\.com\/([^/]+)\//.exec(r.url ?? "")?.[1];
  if (m) return m.charAt(0).toUpperCase() + m.slice(1);
  const host = r.site.replace(/^(docs|developers|www)\./, "").split(".")[0];
  return host.charAt(0).toUpperCase() + host.slice(1);
};

/** The one line of proof on the landing and at the top of the census: what is merged, what was accepted elsewhere, what was reported. Read from the tracked states, so a change of state changes the line. */
export function fixSummary(rows: FixRow[]): FixSummaryItem[] {
  const out: FixSummaryItem[] = [];
  for (const r of rows) {
    const num = /#(\d+)/.exec(r.label)?.[1];
    if (r.line.startsWith("Merged")) out.push({ state: "merged", text: `${company(r)}${num ? ` (#${num})` : ""}`, links: r.links ?? [] });
    else if (r.line.startsWith("Accepted")) out.push({ state: "accepted", text: company(r), links: [...(r.noticeUrl ? [{ label: "closing comment", url: r.noticeUrl }] : []), ...(r.links ?? [])] });
    else if (r.line === "Reported") out.push({ state: "reported", text: company(r), links: r.links ?? [] });
  }
  return out;
}
