// Which pages of a big docs site a capped census reads: the pages whose address says pricing, limits or quotas first, plus any
// page the caller names. Pure code, so the choice can be checked without a network.
import { canonicalKey, type PagePlan } from "./discover.ts";

export const FOCUS_WORDS = /pric|limit|quota|plan|billing|usage|rate|credit|tier|cost|allowance|capacity|restriction|retention|storage|bandwidth|faq/i;

/** The pages most likely to state numbers that can clash: pricing, limits and quota pages first, then the rest in the site's order. */
export function pickFocused(plan: PagePlan[], max: number): PagePlan[] {
  const score = (p: PagePlan) => {
    let path = p.url;
    try {
      path = decodeURIComponent(new URL(p.url).pathname);
    } catch {
      /* keep the address as it is */
    }
    return (path.match(new RegExp(FOCUS_WORDS.source, "gi")) ?? []).length;
  };
  return plan
    .map((p, i) => ({ p, i, s: score(p) }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .slice(0, max)
    .map((x) => x.p);
}

export interface CensusPlanOptions {
  /** How many pages the chooser may pick. Pages named in `must` are read on top of these. */
  cap: number;
  /** Only pages under this path count as the site's docs, for a docs site that lives under a path of a bigger site. */
  prefix?: string;
  /** Addresses that are always read, for example the pages of a known clash. */
  must?: string[];
}

export interface CensusPlan {
  /** The pages to read, named pages first. */
  pages: PagePlan[];
  /** How many pages the site's docs list. */
  listed: number;
  /** Named pages found in the list, and named pages that were not listed and were added. */
  mustListed: number;
  mustAdded: number;
}

/** True when `path` is the prefix itself or sits under it ("/docs" holds "/docs/a" but not "/docsx"). */
export function underPrefix(url: string, prefix?: string): boolean {
  if (!prefix || prefix === "/") return true;
  try {
    const p = new URL(url).pathname.replace(/\/+$/, "");
    const base = prefix.replace(/\/+$/, "");
    return p === base || p.startsWith(`${base}/`);
  } catch {
    return false;
  }
}

export function planCensusPages(plan: PagePlan[], opts: CensusPlanOptions): CensusPlan {
  const scoped = plan.filter((p) => underPrefix(p.url, opts.prefix));
  const byKey = new Map(scoped.map((p) => [canonicalKey(p.url), p] as const));
  const named: PagePlan[] = [];
  const seen = new Set<string>();
  let mustListed = 0;
  let mustAdded = 0;
  for (const raw of opts.must ?? []) {
    let key: string;
    try {
      key = canonicalKey(new URL(raw).toString());
    } catch {
      continue;
    }
    if (seen.has(key)) continue;
    seen.add(key);
    const listed = byKey.get(key);
    if (listed) {
      named.push(listed);
      mustListed++;
    } else {
      named.push({ url: raw, origin: "sitemap" });
      mustAdded++;
    }
  }
  const rest = scoped.filter((p) => !seen.has(canonicalKey(p.url)));
  const chosen = pickFocused(rest, Math.max(0, opts.cap));
  return { pages: [...named, ...chosen], listed: scoped.length + mustAdded, mustListed, mustAdded };
}
