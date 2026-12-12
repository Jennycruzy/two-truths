// Finding the pages of a docs site: llms.txt, sitemap.xml and robots.txt parsers, and the
// plan that merges them into one list of pages to read.
import { decodeEntities } from "./text.ts";

export interface LlmsEntry {
  title: string;
  /** The link exactly as listed. */
  url: string;
  description?: string;
}

export interface LlmsFile {
  title: string | null;
  entries: LlmsEntry[];
}

function resolve(href: string, base: string): string | null {
  try {
    const u = new URL(href, base);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    u.hash = "";
    return u.toString();
  } catch {
    return null;
  }
}

/** Reads the links listed in an llms.txt file. Only links to the same host are kept. */
export function parseLlmsTxt(text: string, base: string): LlmsFile {
  const host = new URL(base).host.toLowerCase();
  const entries: LlmsEntry[] = [];
  const seen = new Set<string>();
  let title: string | null = null;
  for (const line of text.split(/\r?\n/)) {
    const h1 = line.match(/^#\s+(.+?)\s*$/);
    if (h1 && title === null) title = h1[1];
    const item = line.match(/^\s*[-*+]\s+\[([^\]]+)\]\(\s*([^)\s]+)(?:\s+"[^"]*")?\s*\)\s*(?::\s*(.*))?$/);
    const bare = item ? null : line.match(/^\s*[-*+]\s+(https?:\/\/\S+)\s*$/);
    if (!item && !bare) continue;
    const url = resolve(item ? item[2] : bare![1], base);
    if (!url || new URL(url).host.toLowerCase() !== host || seen.has(url)) continue;
    seen.add(url);
    entries.push({ title: item ? item[1] : url, url, description: item?.[3]?.trim() || undefined });
  }
  return { title, entries };
}

export interface SitemapFile {
  kind: "index" | "urlset";
  locs: string[];
}

export function parseSitemap(xml: string): SitemapFile {
  const kind = /<sitemapindex[\s>]/i.test(xml) ? "index" : "urlset";
  const locs: string[] = [];
  const re = /<loc>\s*(?:<!\[CDATA\[([\s\S]*?)\]\]>|([\s\S]*?))\s*<\/loc>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    const loc = decodeEntities((m[1] ?? m[2] ?? "").trim());
    if (loc) locs.push(loc);
  }
  return { kind, locs };
}

/** A key that is the same for a page's HTML address and its Markdown twin. */
export function canonicalKey(url: string): string {
  try {
    const u = new URL(url);
    let path = u.pathname.replace(/\/+$/, "");
    path = path.replace(/\/index\.(?:md|mdx|html?)$/i, "").replace(/\.(?:md|mdx|html?)$/i, "");
    return `${u.host.toLowerCase()}${path}`;
  } catch {
    return url;
  }
}

export interface PagePlan {
  /** The address a reader opens. */
  url: string;
  /** The Markdown twin, when the site lists one. */
  mdUrl?: string;
  /** Where the page was found. */
  origin: "llms" | "sitemap" | "both";
}

const MD_END = /\.mdx?$/i;

/** HTML address for an address that ends in .md or /index.md. */
export function htmlUrlFor(url: string): string {
  const u = new URL(url);
  u.pathname = u.pathname.replace(/\/index\.mdx?$/i, "/").replace(MD_END, "");
  return u.toString();
}

export interface PlanInput {
  llms: LlmsEntry[];
  sitemapUrls: string[];
}

/** Merges llms.txt and sitemap pages into one deduplicated list, llms.txt first. */
export function planPages(input: PlanInput): PagePlan[] {
  const byKey = new Map<string, PagePlan>();
  for (const e of input.llms) {
    const key = canonicalKey(e.url);
    if (byKey.has(key)) continue;
    const isMd = MD_END.test(new URL(e.url).pathname);
    byKey.set(key, { url: isMd ? htmlUrlFor(e.url) : e.url, mdUrl: isMd ? e.url : undefined, origin: "llms" });
  }
  for (const loc of input.sitemapUrls) {
    const key = canonicalKey(loc);
    const have = byKey.get(key);
    if (have) {
      if (have.origin === "llms") have.origin = "both";
      continue;
    }
    byKey.set(key, { url: loc, origin: "sitemap" });
  }
  return [...byKey.values()];
}

/** Guess the Markdown twin address from a page address, in the style the site's llms.txt uses. */
export function mdTwinFor(url: string, style: "dot-md" | "index-md"): string {
  const u = new URL(url);
  const path = u.pathname.replace(/\/+$/, "");
  u.pathname = style === "dot-md" ? `${path}.md` : `${path}/index.md`;
  return u.toString();
}

/** Which twin style the llms.txt entries use, or null when none of them is Markdown. */
export function detectMdStyle(entries: LlmsEntry[]): "dot-md" | "index-md" | null {
  let dot = 0;
  let index = 0;
  for (const e of entries) {
    const p = new URL(e.url).pathname;
    if (/\/index\.mdx?$/i.test(p)) index++;
    else if (MD_END.test(p)) dot++;
  }
  if (dot === 0 && index === 0) return null;
  return index > dot ? "index-md" : "dot-md";
}

// robots.txt

export interface RobotsRules {
  rules: { allow: boolean; path: string }[];
  crawlDelay?: number;
}

export interface RobotsFile {
  groups: { agents: string[]; rules: RobotsRules["rules"]; crawlDelay?: number }[];
  sitemaps: string[];
}

export function parseRobots(text: string): RobotsFile {
  const groups: RobotsFile["groups"] = [];
  const sitemaps: string[] = [];
  let current: RobotsFile["groups"][number] | null = null;
  let lastWasAgent = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    if (!line) continue;
    const idx = line.indexOf(":");
    if (idx < 0) continue;
    const field = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();
    if (field === "user-agent") {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (field === "sitemap") sitemaps.push(value);
    else if (!current) continue;
    else if (field === "allow" || field === "disallow") {
      if (value !== "" || field === "allow") current.rules.push({ allow: field === "allow", path: value });
    } else if (field === "crawl-delay") {
      const n = Number(value);
      if (Number.isFinite(n) && n >= 0) current.crawlDelay = n;
    }
  }
  return { groups, sitemaps };
}

/** The rules that apply to a user agent: the group whose name matches best, else the * group. */
export function rulesFor(robots: RobotsFile, userAgent: string): RobotsRules {
  const ua = userAgent.toLowerCase();
  let best: { len: number; group: RobotsFile["groups"][number] } | null = null;
  for (const g of robots.groups) {
    for (const a of g.agents) {
      if (a === "*") continue;
      if (ua.includes(a) && (!best || a.length > best.len)) best = { len: a.length, group: g };
    }
  }
  const star = robots.groups.find((g) => g.agents.includes("*"));
  const g = best?.group ?? star;
  return g ? { rules: g.rules, crawlDelay: g.crawlDelay } : { rules: [] };
}

function patternToRegExp(pattern: string): RegExp {
  const anchored = pattern.endsWith("$");
  const body = (anchored ? pattern.slice(0, -1) : pattern).replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${body}${anchored ? "$" : ""}`);
}

/** Longest matching rule wins; on a tie Allow wins. No matching rule means allowed. */
export function isAllowed(rules: RobotsRules, path: string): boolean {
  let verdict = true;
  let bestLen = -1;
  for (const r of rules.rules) {
    if (r.path === "") continue;
    if (!patternToRegExp(r.path).test(path)) continue;
    const len = r.path.length;
    if (len > bestLen || (len === bestLen && r.allow)) {
      bestLen = len;
      verdict = r.allow;
    }
  }
  return verdict;
}
