// One line of words for a tracked fix, from what the fix tracker stored.
import type { FixLink } from "./engagement.ts";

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
