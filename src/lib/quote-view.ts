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
