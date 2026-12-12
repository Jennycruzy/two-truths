// The I/O half of fetching: polite requests with timeouts and size limits, robots.txt, and
// reading one page into plain text. Every page that cannot be read comes back as not_read
// with a plain reason, never as a silent skip.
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
}

export type RawFetch =
  | { kind: "response"; status: number; contentType: string; text: string; finalUrl: string }
  | { kind: "timeout" }
  | { kind: "too_large" }
  | { kind: "network"; message: string };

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

/** One GET with a timeout and a size limit. Never throws. */
export async function fetchText(url: string, opts: FetchOptions): Promise<RawFetch> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs);
  try {
    const res = await opts.fetchImpl(url, {
      headers: { "user-agent": opts.userAgent, accept: "text/markdown, text/plain, text/html;q=0.9, */*;q=0.5" },
      signal: ctrl.signal,
      redirect: "follow",
    });
    const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
    if (!res.ok) {
      void res.body?.cancel().catch(() => undefined);
      return { kind: "response", status: res.status, contentType, text: "", finalUrl: res.url || url };
    }
    const text = await readLimited(res, opts.maxBytes);
    if (text === null) return { kind: "too_large" };
    return { kind: "response", status: res.status, contentType, text, finalUrl: res.url || url };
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
        return { ok: true, url: plan.url, mdUrl, contentKind: "md", httpStatus: 200, sha256: sha256Hex(page.text), page };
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

  const queue = [...robotsFile.sitemaps];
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
    if (map.kind === "index") queue.push(...map.locs);
    else sitemapUrls.push(...map.locs.filter((u) => new URL(u).host === new URL(origin).host));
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
