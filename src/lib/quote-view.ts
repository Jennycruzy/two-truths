// Splits a stored quote into display segments: plain text, table pipes (shown dimmed) and the
// number being compared (highlighted). The characters are the quote's own, nothing is added.

export interface Segment {
  text: string;
  kind: "text" | "pipe" | "hl";
}

export function quoteSegments(quote: string, days: number): Segment[] {
  const re = new RegExp(`\\b${days}[-\\s]?days?\\b`, "i");
  const m = quote.match(re);
  const parts: Segment[] = [];
  const push = (text: string, kind: Segment["kind"]) => {
    if (text) parts.push({ text, kind });
  };
  const cut = (chunk: string) => {
    chunk.split(/( \| )/).forEach((piece) => push(piece, piece === " | " ? "pipe" : "text"));
  };
  if (!m || m.index === undefined) {
    cut(quote);
    return parts;
  }
  cut(quote.slice(0, m.index));
  push(m[0], "hl");
  cut(quote.slice(m.index + m[0].length));
  return parts;
}

export function daysLabel(days: number): string {
  return `${days} day${days === 1 ? "" : "s"}`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "12 Dec 2026, 14:03 UTC" */
export function seenLabel(iso: string): string {
  const d = new Date(iso);
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${hh}:${mm} UTC`;
}

/** "docs.netlify.com/build/data-and-storage/netlify-database/backup-and-recovery" */
export function shortUrl(url: string): string {
  const u = new URL(url);
  return `${u.host}${u.pathname.replace(/\/$/, "")}`;
}

export interface ValueSplit {
  before: string;
  hit: string;
  after: string;
}

/** Cuts a quote around the first place the stated value appears, so the value can be marked. */
export function splitAtValue(quote: string, value: string | null): ValueSplit {
  const v = (value ?? "").trim();
  if (v) {
    for (const w of new Set([v, showText(v)])) {
      const at = quote.toLowerCase().indexOf(w.toLowerCase());
      if (at >= 0) return { before: quote.slice(0, at), hit: quote.slice(at, at + w.length), after: quote.slice(at + w.length) };
    }
  }
  return { before: quote, hit: "", after: "" };
}

export type JuryId = "claude" | "gpt" | "gemini";

/** Which seat of the jury a stored model name sits in. */
export function juryId(model: string): JuryId {
  if (model.startsWith("claude")) return "claude";
  if (model.startsWith("gpt")) return "gpt";
  return "gemini";
}

export const JURY_LABEL: Record<JuryId, string> = { claude: "Claude", gpt: "GPT", gemini: "Gemini" };

/** "3 of 3" for a strong red card, "2 of 3" otherwise. */
export function agreeLabel(agreeing: number, voted: number): string {
  return `${agreeing} of ${Math.max(voted, 3)}`;
}

/** A credit figure for the check page: two decimals under 10, whole numbers above. */
export function creditsLabel(credits: number): string {
  if (credits <= 0) return "0 credits";
  const n = credits < 10 ? credits.toFixed(2) : String(Math.round(credits));
  return `${n} credits`;
}

/** Markdown escapes that survive in a stored quote ("\\$5", "1\\.5") are shown as the characters they stand for. The stored quote is not changed. */
export const unescapeMd = (t: string): string => t.replace(/\\([\\`*_{}\[\]()#+\-.!$|<>~])/g, "$1");

/**
 * A short form of a line for a stream row: cut at a word boundary with an ellipsis, and when a number that matters is given it stays
 * in view (the window slides to it), so a shortened quote never hides the value it is about.
 */
export function clip(text: string, max: number, keep?: string | null): string {
  const t = text.replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const k = (keep ?? "").trim();
  const at = k ? t.toLowerCase().indexOf(k.toLowerCase()) : -1;
  let start = 0;
  if (at >= 0 && at + k.length > max - 1) start = Math.max(0, at + k.length - Math.floor(max * 0.7));
  if (start > 0) {
    const sp = t.indexOf(" ", start);
    start = sp >= 0 && sp < at ? sp + 1 : start;
  }
  let end = Math.min(t.length, start + max);
  if (end < t.length) {
    const sp = t.lastIndexOf(" ", end);
    if (sp > start + max * 0.5 && !(at >= 0 && sp < at + k.length)) end = sp;
  }
  return `${start > 0 ? "\u2026" : ""}${t.slice(start, end).trim()}${end < t.length ? "\u2026" : ""}`;
}

/**
 * Numbers as a reader expects to see them: "5000000" is "5,000,000" and "5 %" is "5%". Only numbers of five digits or more in running text (a port such as 8000 or a year stays as written; a value with its unit takes four). Anything glued to a letter, a dot or a dash is left too:
 * anything glued to a letter, a dot or a dash (an id, a version, a date). Used wherever text is shown; the stored text is not changed.
 */
export function fmtNumbers(t: string, minDigits = 5): string {
  return t
    .replace(/(\d)\s+%/g, "$1%")
    .replace(/(?<![\w.,/-])(\$?)(\d{4,})(?![\w]|[.,]\d)/g, (m, d: string, n: string) => (n.length < minDigits || /^(19|20)\d\d$/.test(n) ? m : d + n.replace(/\B(?=(\d{3})+$)/g, ",")));
}

/** Text as a reader sees it: no Markdown escapes, numbers with their separators. */
export const showText = (t: string): string => fmtNumbers(unescapeMd(t));
