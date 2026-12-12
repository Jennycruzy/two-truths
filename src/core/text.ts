// Text helpers shared by the page parsers, the snippet filter and the quote check.
import { createHash } from "node:crypto";

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** Collapses every run of whitespace (including non-breaking spaces) to one space. */
export function normaliseSpace(text: string): string {
  return text.replace(/[\s   ]+/g, " ").trim();
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  check: "✓",
  rarr: "→",
  copy: "©",
};

/** Decodes the handful of HTML entities that show up in Markdown docs. */
export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body: string) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : whole;
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? whole;
  });
}

function foldChar(ch: string): string | null {
  switch (ch) {
    case "‘":
    case "’":
    case "ʼ":
      return "'";
    case "“":
    case "”":
      return '"';
    case "–":
    case "—":
    case "−":
      return "-";
    case "​":
    case "‌":
    case "‍":
    case "­":
    case "﻿":
      return null;
    default:
      return ch;
  }
}

interface Folded {
  text: string;
  /** map[i] is the index in the original string of folded character i; map[length] is the original length. */
  map: number[];
}

/** Folds spacing, curly quotes and dash variants so a model's quote can be matched against the page. */
function fold(text: string): Folded {
  let out = "";
  const map: number[] = [];
  let pendingSpace = -1;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (/[\s   ]/.test(ch)) {
      if (out.length > 0 && pendingSpace < 0) pendingSpace = i;
      continue;
    }
    const f = foldChar(ch);
    if (f === null) continue;
    if (pendingSpace >= 0) {
      out += " ";
      map.push(pendingSpace);
      pendingSpace = -1;
    }
    out += f;
    map.push(i);
  }
  map.push(text.length);
  return { text: out, map };
}

export interface QuoteMatch {
  start: number;
  end: number;
  /** The text as it is written on the page. */
  text: string;
}

/**
 * Finds a quote on a page. The match is word for word: only spacing, curly quotes and
 * dash variants are ignored. Returns where it sits in the original page text.
 */
export function findQuote(pageText: string, quote: string): QuoteMatch | null {
  const q = fold(quote).text;
  if (q.length === 0) return null;
  const page = fold(pageText);
  const at = page.text.indexOf(q);
  if (at < 0) return null;
  const start = page.map[at];
  const end = page.map[at + q.length - 1] + 1;
  return { start, end, text: pageText.slice(start, end) };
}

/** Lower-case words of a text, with punctuation removed. */
export function words(text: string): string[] {
  return text.toLowerCase().match(/[a-z0-9À-ɏ]+/g) ?? [];
}

/** Truncates at a word boundary with an ellipsis. */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}
