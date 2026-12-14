// What the census page says about each site, worked out in code so a test can check it: the pages label, the order of the rows,
// and which tracked fixes belong to a row.
import type { SiteStatus } from "./status.ts";
import type { FixRow } from "./fix-view.ts";

const n = (x: number) => x.toLocaleString("en-US");

/** How many pages were read of how many were listed, with the plan when the site was too big to read in full. */
export function pagesLabel(s: Pick<SiteStatus, "edition" | "listed" | "read" | "plan">): string {
  if (s.plan) return `${n(s.read)} of ${n(s.listed)} pages: ${s.plan}`;
  if (s.edition === "live") return `${n(s.read)} pages, live check`;
  if (s.listed > 0 && s.read < s.listed) return `${n(s.read)} of ${n(s.listed)} pages`;
  return `All ${n(s.listed)} pages`;
}

/** Most red cards first, then by name. A site with none is a result too and is listed in the same order. */
export function sortSites<T extends { domain: string; cards: { red: number } }>(sites: T[]): T[] {
  return [...sites].sort((a, b) => b.cards.red - a.cards.red || a.domain.localeCompare(b.domain));
}

/** The tracked fixes that belong to one site's row. A site without any gets an empty list. */
export function fixesOf(domain: string, fixes: FixRow[]): FixRow[] {
  return fixes.filter((f) => f.site === domain);
}
