// One line of words for a tracked fix, from what the fix tracker stored.
import type { FixLink } from "./engagement.ts";
import type { TrackedFix } from "./fixtracker.ts";
import { UPSTREAM } from "./upstream.ts";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const day = (iso: string) => {
  const d = new Date(iso);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
};

export function fixLine(f: Pick<FixLink, "kind" | "state" | "review" | "mergedAt">): string {
  if (f.kind === "form" || f.kind === "forum" || f.state === "reported") return "Reported";
  if (f.state === "merged") return f.mergedAt ? `Merged ${day(f.mergedAt)}` : "Merged";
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
  /** The two numbers of the clash this fix is about. */
  values: [string, string] | null;
}

/** The fixes of the data file with the state the tracker has stored; without a tracker answer the list's own wording stands. */
export function fixRows(tracked: TrackedFix[], domain?: string): FixRow[] {
  const by = new Map(tracked.map((t) => [t.key, t]));
  return UPSTREAM.filter((f) => !domain || f.site === domain).map((f) => {
    const t = by.get(f.key);
    const live = !!t?.checkedAt;
    return { site: f.site, where: f.where, what: f.what, url: f.url, label: f.label, line: live && t ? fixLine({ kind: t.kind, state: t.state, review: t.review, mergedAt: t.mergedAt }) : f.state, live, values: f.values ?? null };
  });
}
