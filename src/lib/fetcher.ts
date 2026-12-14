// The I/O half of fetching: polite requests with timeouts and size limits, robots.txt, and
// reading one page into plain text. Every page that cannot be read comes back as not_read
// with a plain reason, never as a silent skip.
import { publishedFrom } from "../core/dated.ts";
import { getDomain } from "tldts";
import {
  detectMdStyle, isAllowed, mdTwinFor, parseLlmsTxt, parseRobots, parseSitemap, planPages, rulesFor,
  type PagePlan, type RobotsRules,
} from "../core/discover.ts";
import { looksLikeEmptyShell, parseHtml } from "../core/html.ts";
import { parseMarkdown } from "../core/markdown.ts";
import { layoutPage, type PageText } from "../core/page.ts";
import { sha256Hex } from "../core/text.ts";

export type ReasonCode = "not_found" | "http_error" | "html_only" | "timeout" | "too_large" | "robots" | "network" | "not_text" | "empty";

export interface FetchOptions {
  userAgent: string;
  timeoutMs: number;
  maxBytes: number;
  fetchImpl: typeof fetch;
  /** Looks a host name up. By default the real DNS is used when the real fetch is, and nothing is looked up for a stand-in fetch. */
  resolve?: (host: string) => Promise<string[]>;
}

export type RawFetch =
  | { kind: "response"; status: number; contentType: string; text: string; finalUrl: string }
  | { kind: "timeout" }
  | { kind: "too_large" }
  | { kind: "network"; message: string };


const MAX_REDIRECTS = 5;

/** True for addresses that are not on the public internet: loopback, private, link-local (including cloud metadata), carrier and reserved ranges. */
/** Eight 16-bit words of an IPv6 address, or null when the text is not one. Accepts "::" and a dotted IPv4 ending. */
function ipv6Words(addr: string): number[] | null {
  let text = addr.split("%")[0];
  const dotted = text.match(/^(.*:)(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (dotted) {
    const o = [dotted[2], dotted[3], dotted[4], dotted[5]].map(Number);
    if (o.some((n) => n > 255)) return null;
    text = `${dotted[1]}${((o[0] << 8) | o[1]).toString(16)}:${((o[2] << 8) | o[3]).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const part = (t: string) => (t === "" ? [] : t.split(":"));
  const head = part(halves[0]);
  const tail = halves.length === 2 ? part(halves[1]) : [];
  if (halves.length === 1 && head.length !== 8) return null;
  const fill = 8 - head.length - tail.length;
  if (fill < (halves.length === 2 ? 1 : 0)) return null;
  const all = [...head, ...Array(halves.length === 2 ? fill : 0).fill("0"), ...tail];
  if (all.length !== 8 || !all.every((w) => /^[0-9a-f]{1,4}$/.test(w))) return null;
  return all.map((w) => parseInt(w, 16));
}

export function isPrivateAddress(ip: string): boolean {
  const addr = ip.trim().toLowerCase().replace(/^\[|\]$/g, "");
  const v4 = addr.match(/^(?:::ffff:)?(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return (
      a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 0 && (Number(v4[3]) === 0 || Number(v4[3]) === 2)) || // 192.0.0.0/24 and 192.0.2.0/24
      (a === 198 && b === 51 && Number(v4[3]) === 100) ||
      (a === 203 && b === 0 && Number(v4[3]) === 113) ||
      (a === 192 && b === 168) ||
      (a === 198 && (b === 18 || b === 19))
    );
  }
  if (addr.includes(":")) {
    const words = ipv6Words(addr);
    if (!words) return true; // not an address we can read: refuse rather than guess
    const [w0, w1, w2, w3, w4, w5, w6, w7] = words;
    const v4Of = (hi: number, lo: number) => isPrivateAddress(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
    const upper = words.slice(0, 5).every((w) => w === 0);
    if (upper && w5 === 0 && w6 === 0 && (w7 === 0 || w7 === 1)) return true; // :: and ::1
    if (upper && (w5 === 0xffff || w5 === 0)) return v4Of(w6, w7); // ::ffff:a.b.c.d and the older ::a.b.c.d
    if (w0 === 0x64 && w1 === 0xff9b && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0) return v4Of(w6, w7); // NAT64 64:ff9b::/96
    if (w0 === 0x64 && w1 === 0xff9b && w2 === 1) return true; // 64:ff9b:1::/48, local-use NAT64: always private
    if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0xffff && w5 === 0) return v4Of(w6, w7); // ::ffff:0:a.b.c.d, SIIT
    if (w0 === 0x2002) return v4Of(w1, w2); // 6to4: the IPv4 address sits right after the prefix
    return (w0 & 0xfe00) === 0xfc00 || (w0 & 0xffc0) === 0xfe80 || (w0 & 0xff00) === 0xff00;
  }
  return false;
}

const isLiteralIp = (host: string) => /^[\d.]+$/.test(host) || host.includes(":");
/**
 * The registered part of a host name, from the Public Suffix List including its private section: "docs.example.com" and
 * "example.com" both give "example.com", but "a.netlify.app" and "evil.netlify.app" are two sites, as are two github.io or
 * vercel.app hosts.
 */
function registrable(host: string): string {
  const h = host.toLowerCase().replace(/\.$/, "");
  return getDomain(h, { allowPrivateDomains: true }) ?? h;
}

/** True when both addresses belong to the same site: the same host, or hosts under one registered domain. */
export function sameSite(a: string, b: string): boolean {
  try {
    const [x, y] = [new URL(a).hostname, new URL(b).hostname];
    if (isLiteralIp(x) || isLiteralIp(y)) return x === y;
    return registrable(x) === registrable(y);
  } catch {
    return false;
  }
}

const dnsResolve = async (host: string): Promise<string[]> => {
  const { lookup } = await import("node:dns/promises");
  return (await lookup(host, { all: true })).map((r) => r.address);
};

/** Null when the address may be fetched, otherwise the reason it may not. */
export async function refusal(url: string, opts: Pick<FetchOptions, "fetchImpl" | "resolve">): Promise<string | null> {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return "not a web address";
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return "not an http address";
  if (u.username || u.password) return "address carries a login";
  const host = u.hostname.replace(/^\[|\]$/g, "").replace(/\.+$/, "").toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal") || host.endsWith(".local")) return "private host name";
  if (isLiteralIp(host)) return isPrivateAddress(host) ? "private address" : null;
  const resolver = opts.resolve ?? (opts.fetchImpl === globalThis.fetch || (opts.fetchImpl as { checksDns?: boolean }).checksDns ? dnsResolve : null);
  if (!resolver) return null;
  try {
    const addresses = await resolver(host);
    if (addresses.length === 0) return "host does not resolve";
    return addresses.some(isPrivateAddress) ? "host resolves to a private address" : null;
  } catch {
    return "host does not resolve";
  }
}

async function readLimited(res: Response, maxBytes: number): Promise<string | null> {
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    void res.body?.cancel().catch(() => undefined);
    return null;
  }
  if (!res.body) return await res.text();
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      void reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder("utf-8").decode(all);
}

/**
 * One GET with a timeout and a size limit. Never throws. Only public addresses are fetched; redirects are followed by
 * hand (at most 5) and only while they stay on the same site and on public addresses.
 */
export async function fetchText(url: string, opts: FetchOptions): Promise<RawFetch> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs);
  try {
    let current = url;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const why = await refusal(current, opts);
      if (why) return { kind: "network", message: `refused: ${why}` };
      const res = await opts.fetchImpl(current, {
        headers: { "user-agent": opts.userAgent, accept: "text/markdown, text/plain, text/html;q=0.9, */*;q=0.5" },
        signal: ctrl.signal,
        redirect: "manual",
      });
      const location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
      if (location) {
        void res.body?.cancel().catch(() => undefined);
        let next: string;
        try {
          next = new URL(location, current).href;
        } catch {
          return { kind: "network", message: "refused: bad redirect address" };
        }
        if (!sameSite(url, next)) return { kind: "network", message: "refused: redirect to another site" };
        current = next;
        continue;
      }
      const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
      if (!res.ok) {
        void res.body?.cancel().catch(() => undefined);
        return { kind: "response", status: res.status, contentType, text: "", finalUrl: current };
      }
      const text = await readLimited(res, opts.maxBytes);
      if (text === null) return { kind: "too_large" };
      return { kind: "response", status: res.status, contentType, text, finalUrl: current };
    }
    return { kind: "network", message: "refused: too many redirects" };
  } catch (err) {
    const name = (err as { name?: string })?.name;
    if (name === "AbortError" || name === "TimeoutError" || ctrl.signal.aborted) return { kind: "timeout" };
    return { kind: "network", message: String((err as Error)?.message ?? err).slice(0, 160) };
  } finally {
    clearTimeout(timer);
  }
}

export type PageResult =
  | {
      ok: true;
      url: string;
      mdUrl?: string;
      contentKind: "md" | "html";
      httpStatus: number;
      sha256: string;
      page: PageText;
      /** The date the page says it was published, from its metadata (YYYY-MM-DD). */
      publishedOn?: string | null;
    }
  | {
      ok: false;
      url: string;
      mdUrl?: string;
      httpStatus?: number;
      reasonCode: ReasonCode;
      reason: string;
    };

export interface ReadContext {
  opts: FetchOptions;
  robots: RobotsRules;
  /** How this site names its Markdown twins, when it has them. */
  mdStyle: "dot-md" | "index-md" | null;
}

const isHtmlType = (ct: string) => ct.includes("html");
const isTextType = (ct: string) => ct === "" || ct.startsWith("text/") || ct.includes("markdown") || ct.includes("xml") || ct.includes("json");

function failure(
  plan: PagePlan,
  reasonCode: ReasonCode,
  reason: string,
  httpStatus?: number,
): PageResult {
  return { ok: false, url: plan.url, mdUrl: plan.mdUrl, reasonCode, reason, httpStatus };
}

function describeRaw(raw: RawFetch, opts: FetchOptions): { code: ReasonCode; reason: string; status?: number } | null {
  if (raw.kind === "timeout") return { code: "timeout", reason: `No answer within ${Math.round(opts.timeoutMs / 1000)} seconds.` };
  if (raw.kind === "too_large") return { code: "too_large", reason: `The page is larger than ${(opts.maxBytes / 1e6).toFixed(0)} MB, so it was not read.` };
  if (raw.kind === "network") return { code: "network", reason: `Could not connect: ${raw.message}` };
  if (raw.status === 404 || raw.status === 410) return { code: "not_found", reason: `The page returned ${raw.status} (not found).`, status: raw.status };
  if (raw.status >= 400) return { code: "http_error", reason: `The server answered ${raw.status}.`, status: raw.status };
  return null;
}

/** Reads one page: the Markdown twin when there is one, otherwise the HTML. */
export async function readPage(plan: PagePlan, ctx: ReadContext): Promise<PageResult> {
  const path = new URL(plan.url).pathname;
  if (!isAllowed(ctx.robots, path)) {
    return failure(plan, "robots", "robots.txt asks crawlers not to read this page.");
  }

  const mdUrl = plan.mdUrl ?? (ctx.mdStyle ? mdTwinFor(plan.url, ctx.mdStyle) : undefined);
  if (mdUrl) {
    const raw = await fetchText(mdUrl, ctx.opts);
    if (raw.kind === "response" && raw.status === 200 && !isHtmlType(raw.contentType) && raw.text.trim() !== "") {
      const page = layoutPage(parseMarkdown(raw.text));
      if (page.text.trim() !== "") {
        return { ok: true, url: plan.url, mdUrl, contentKind: "md", httpStatus: 200, sha256: sha256Hex(page.text), page, publishedOn: publishedFrom(raw.text, "md") };
      }
    }
    // A twin that is missing, empty or really HTML: fall through to the HTML page.
    if (raw.kind === "timeout") return failure(plan, "timeout", `No answer within ${Math.round(ctx.opts.timeoutMs / 1000)} seconds.`);
  }

  const raw = await fetchText(plan.url, ctx.opts);
  const bad = describeRaw(raw, ctx.opts);
  if (bad) return failure(plan, bad.code, bad.reason, bad.status);
  if (raw.kind !== "response") return failure(plan, "network", "Unexpected response.");
  if (!isTextType(raw.contentType)) {
    return failure(plan, "not_text", `Not a text page (${raw.contentType.split(";")[0]}).`, raw.status);
  }
  const markdownLike = !isHtmlType(raw.contentType) && raw.contentType !== "";
  const parsed = markdownLike ? parseMarkdown(raw.text) : parseHtml(raw.text);
  const page = layoutPage(parsed);
  if (!markdownLike && looksLikeEmptyShell(raw.text, parsed.units)) {
    return failure(plan, "html_only", "This page sent HTML only, with no text we can read (the content is built by script).", raw.status);
  }
  if (page.text.trim() === "") return failure(plan, "empty", "The page had no text.", raw.status);
  return {
    ok: true,
    url: plan.url,
    mdUrl: undefined,
    contentKind: markdownLike ? "md" : "html",
    httpStatus: raw.status,
    sha256: sha256Hex(page.text),
    page,
    publishedOn: publishedFrom(raw.text, markdownLike ? "md" : "html"),
  };
}

export interface Discovery {
  baseUrl: string;
  source: "llms" | "sitemap" | "both";
  plan: PagePlan[];
  listedByLlms: number;
  listedBySitemap: number;
  mdStyle: "dot-md" | "index-md" | null;
  robots: RobotsRules;
  notes: string[];
}

const MAX_SITEMAPS = 12;
const MAX_URLS = 20000;

/** Fetches robots.txt, llms.txt and the sitemap of a site and plans the pages to read. */
export async function discoverSite(baseUrl: string, opts: FetchOptions): Promise<Discovery> {
  const origin = new URL(baseUrl).origin;
  const notes: string[] = [];

  const robotsRaw = await fetchText(`${origin}/robots.txt`, opts);
  const robotsFile = robotsRaw.kind === "response" && robotsRaw.status === 200 ? parseRobots(robotsRaw.text) : { groups: [], sitemaps: [] };
  const robots = rulesFor(robotsFile, opts.userAgent);

  const llmsRaw = await fetchText(`${origin}/llms.txt`, opts);
  const llms =
    llmsRaw.kind === "response" && llmsRaw.status === 200 && !isHtmlType(llmsRaw.contentType)
      ? parseLlmsTxt(llmsRaw.text, `${origin}/llms.txt`)
      : { title: null, entries: [] };
  if (llms.entries.length === 0) notes.push("No llms.txt list was found.");

  // A sitemap named by robots.txt, or by another sitemap, is fetched only when it is on this site.
  const queue = robotsFile.sitemaps.filter((u) => sameSite(u, origin));
  if (queue.length < robotsFile.sitemaps.length) notes.push("Sitemap lines pointing at another site were ignored.");
  if (queue.length === 0) queue.push(`${origin}/sitemap.xml`);
  const sitemapUrls: string[] = [];
  const seenMaps = new Set<string>();
  while (queue.length > 0 && seenMaps.size < MAX_SITEMAPS && sitemapUrls.length < MAX_URLS) {
    const next = queue.shift()!;
    if (seenMaps.has(next)) continue;
    seenMaps.add(next);
    const raw = await fetchText(next, opts);
    if (raw.kind !== "response" || raw.status !== 200) {
      notes.push(`Sitemap ${next} could not be read.`);
      continue;
    }
    const map = parseSitemap(raw.text);
    // One bad <loc> never stops the crawl: an address that does not parse, or is on another host, is dropped.
    const sameHost = (u: string) => {
      try {
        return new URL(u).host === new URL(origin).host;
      } catch {
        return false;
      }
    };
    if (map.kind === "index") queue.push(...map.locs.filter((u) => sameSite(u, origin)));
    else sitemapUrls.push(...map.locs.filter(sameHost));
  }
  if (sitemapUrls.length === 0) notes.push("No sitemap pages were found.");

  const plan = planPages({ llms: llms.entries, sitemapUrls });
  const source = llms.entries.length > 0 && sitemapUrls.length > 0 ? "both" : llms.entries.length > 0 ? "llms" : "sitemap";
  return {
    baseUrl: origin,
    source,
    plan,
    listedByLlms: llms.entries.length,
    listedBySitemap: sitemapUrls.length,
    mdStyle: detectMdStyle(llms.entries),
    robots,
    notes,
  };
}
