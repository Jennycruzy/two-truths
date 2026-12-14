// What the census page says about each site, worked out in code so a test can check it: the pages label, the order of the rows,
// and which tracked fixes belong to a row.
import type { SiteStatus } from "./status.ts";
import type { FixRow } from "./fix-view.ts";

const n = (x: number) => x.toLocaleString("en-US");

/** How many pages were read of how many were listed, with the plan when the site was too big to read in full. */
export function pagesLabel(s: Pick<SiteStatus, "edition" | "listed" | "read" | "plan">): string {
  // the plan ("pricing, limits and quotas pages first...") is said once, in the census intro; a row gives only the numbers
  if (s.plan) return `${n(s.read)} pricing and limits pages read (of ${n(s.listed)} listed)`;
  if (s.edition === "live") return `${n(s.read)} pages, live check`;
  if (s.listed > 0 && s.read < s.listed) return `${n(s.read)} pages read (of ${n(s.listed)} listed)`;
  return `All ${n(s.listed)} pages read`;
}

/** Most red cards first, then by name. A site with none is a result too and is listed in the same order. */
export function sortSites<T extends { domain: string; cards: { red: number } }>(sites: T[]): T[] {
  return [...sites].sort((a, b) => b.cards.red - a.cards.red || a.domain.localeCompare(b.domain));
}

/** The tracked fixes that belong to one site's row. A site without any gets an empty list. */
export function fixesOf(domain: string, fixes: FixRow[]): FixRow[] {
  return fixes.filter((f) => f.site === domain);
}

/** A number as a fix lists it: no thousands commas, no trailing zeros ("1,000,000" and "1000000" are one). */
export const numToken = (text: string | null | undefined): string | null => {
  const m = /\d[\d,]*(?:\.\d+)?/.exec(text ?? "");
  return m ? String(Number(m[0].replace(/,/g, ""))) : null;
};

/** A red card as the status lists it: the ids of the cards it stands for, and the numbers of each. */
export interface RedRef {
  id: number;
  ids: number[];
  pairs: [string | null, string | null][];
}

/** The red card a fix is about: the one whose numbers are the two the fix lists, in either order. */
export function cardOfFix(f: Pick<FixRow, "values">, reds: RedRef[]): RedRef | null {
  if (!f.values) return null;
  const want = [...f.values].map((v) => numToken(v)).sort().join("|");
  return reds.find((r) => r.pairs.some(([a, b]) => [a, b].sort().join("|") === want)) ?? null;
}
