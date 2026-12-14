// A fact from a dated page (a blog post, a changelog entry, release notes, an announcement) says what was true on that day. It is
// not a rival to a current reference page, so a pair with one never reaches the jury and never makes a red card. Found by code
// alone: from the address, from a published date in the page's own metadata, and, for a file that holds many pages in one
// (llms-full.txt), from the dated heading the fact sits under.

export interface DatedInput {
  url: string;
  /** The date the page says it was published (YYYY-MM-DD), from its metadata, when it has one. */
  publishedOn?: string | null;
  /** The headings above the fact, outermost first. */
  headingPath?: string[];
}

const DATED_PATH = /\/(?:blog|changelog|release-notes?|releases|news|announcements?|whats-new|what-s-new)(?:\/|$|\.)/i;
const MONTH = "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
// "November 25th, 2025", "25 November 2025", "Nov 2025", "2025-11-25", "2025/11/25"
const DATED_HEADING = new RegExp(
  `\\b${MONTH}\\.?\\s+(?:\\d{1,2}(?:st|nd|rd|th)?,?\\s+)?20\\d{2}\\b|\\b\\d{1,2}(?:st|nd|rd|th)?\\s+${MONTH}\\.?,?\\s+20\\d{2}\\b|\\b20\\d{2}[-/.]\\d{2}[-/.]\\d{2}\\b`,
  "i",
);
const LOG_HEADING = /\b(?:changelog|change log|release notes?|what'?s new|announcements?)\b/i;
const AGGREGATE_FILE = /\/llms-full[^/]*\.txt$|\/llms-ctx[^/]*\.txt$/i;

export interface DatedVerdict {
  dated: true;
  /** One line, in plain words, for the card: what made the page dated. */
  why: string;
}

export function datedReason(p: DatedInput): DatedVerdict | null {
  let path = p.url;
  try {
    path = decodeURIComponent(new URL(p.url).pathname);
  } catch {
    /* keep the address as it is */
  }
  const hit = path.match(DATED_PATH);
  if (hit) return { dated: true, why: `the address has /${hit[0].replace(/^\/|[/.]$/g, "")}` };
  if (p.publishedOn && /^\d{4}-\d{2}-\d{2}$/.test(p.publishedOn)) return { dated: true, why: `the page says it was published on ${p.publishedOn}` };
  if (AGGREGATE_FILE.test(path) && p.headingPath) {
    const h = p.headingPath.find((x) => DATED_HEADING.test(x));
    if (h) return { dated: true, why: `it sits under the dated heading "${h}"` };
    const log = p.headingPath.find((x) => LOG_HEADING.test(x));
    if (log) return { dated: true, why: `it sits under the heading "${log}"` };
  }
  return null;
}

/** The note a pair gets when a side is a dated page. The word "dated page" is the reason shown on the card and counted in the funnel. */
export const DATED_NOTE_PREFIX = "dated page: ";

export function datedNote(sideLabel: "A" | "B" | "both", v: DatedVerdict): string {
  return `${DATED_NOTE_PREFIX}${sideLabel === "both" ? "both pages are dated" : `page ${sideLabel} is dated`} (${v.why}), so it cannot be a current rival to a reference page.`;
}

const ISO = /(\d{4}-\d{2}-\d{2})/;

/**
 * The date a page says it was published, from its own metadata: <meta property="article:published_time">, itemprop
 * datePublished, a JSON-LD "datePublished", or a "date"/"published" line in the front matter of a Markdown page. A modified or
 * updated date is not a published date and is not read.
 */
export function publishedFrom(raw: string, kind: "html" | "md"): string | null {
  const head = raw.slice(0, 200_000);
  if (kind === "md") {
    const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(head);
    if (!fm) return null;
    const line = /^\s*(?:published|date|publishedat|datepublished|published_at|pubdate)\s*:\s*["']?(\d{4}-\d{2}-\d{2})/im.exec(fm[1]);
    return line ? line[1] : null;
  }
  const metas = head.match(/<meta\b[^>]*>/gi) ?? [];
  for (const m of metas) {
    if (/(?:property|name|itemprop)\s*=\s*["'](?:article:published_time|og:article:published_time|datePublished|date\.published|publish[-_]?date|pubdate)["']/i.test(m)) {
      const c = /content\s*=\s*["']([^"']+)["']/i.exec(m);
      const d = c && ISO.exec(c[1]);
      if (d) return d[1];
    }
  }
  const ld = /"datePublished"\s*:\s*"(\d{4}-\d{2}-\d{2})/.exec(head);
  if (ld) return ld[1];
  return null;
}
