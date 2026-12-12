// A value inside a stated range or option list is not a contradiction of that list. A page that
// says "options from 5,000 to 20,000" and another that names 3,000 or 15,000 do not disagree.
// This is code, so it holds whatever the models say.
import { countUnitsOverlap, parseValueText } from "./units.ts";

export interface WithinFact {
  quote: string;
  valueText: string;
  unit: string;
}

const NUM = String.raw`(\d[\d,]*(?:\.\d+)?)`;
const FROM_TO = new RegExp(String.raw`\b(?:from|between)\s+\$?${NUM}\s*(?:to|and|-|–|—)\s*\$?${NUM}`, "i");
// A bare range never starts in the middle of a date or a longer number ("2024-06-15", "1,000-2,000-3,000").
const RANGE = new RegExp(String.raw`(?<![\d,.\-–—/])\$?${NUM}\s*(?:to|-|–|—)\s*\$?${NUM}(?![\d\-–—/])`, "i");
const UP_TO = new RegExp(String.raw`\bup to\s+\$?${NUM}`, "i");
// A quote that offers a choice. "Free tier" is not one: it names a plan, not a list of options.
const OPTION_WORDS = /^(?:options?|choices?|choose|select|tiers?-?options?)$/i;

const toNumber = (s: string) => Number(s.replace(/,/g, ""));

/** "2024-06", "2025 to 2026", "06-2024": a year with a month or another year is a date, not a range of amounts. */
function looksLikeDate(a: string, b: string): boolean {
  const year = (x: string) => /^(?:19|20)\d\d$/.test(x);
  const month = (x: string) => /^(?:0?[1-9]|1[0-2])$/.test(x);
  return (year(a) && (year(b) || /^\d{2}$/.test(b))) || (month(a) && year(b));
}

/** The span a quote states: "from 5,000 to 20,000", "between 1 and 90", "up to 20,000". */
export function statedSpan(text: string): { lo: number; hi: number; kind: "range" | "ceiling" } | null {
  const m = [text.match(FROM_TO), text.match(RANGE)].find((x) => x && !looksLikeDate(x[1], x[2]));
  if (m) {
    const a = toNumber(m[1]);
    const b = toNumber(m[2]);
    return { lo: Math.min(a, b), hi: Math.max(a, b), kind: "range" };
  }
  const u = text.match(UP_TO);
  if (u) return { lo: 0, hi: toNumber(u[1]), kind: "ceiling" };
  return null;
}

function single(f: WithinFact): number | null {
  const v = parseValueText(f.valueText);
  return v && v.qualifier === "exact" ? v.lo : null;
}

function sameThing(a: WithinFact, b: WithinFact): boolean {
  const ua = a.unit.trim().toLowerCase();
  const ub = b.unit.trim().toLowerCase();
  return ua === ub || ua === "" || ub === "" || countUnitsOverlap(ua.replace(/\//g, " per "), ub.replace(/\//g, " per "));
}

const ANY_NUMBER = /\d+(?:,\d{3})*(?:\.\d+)?/g;
const CEILING_BEFORE = /(?:\bup to|\bat most|\bno more than|\bmax(?:imum)?(?: of)?)\s*[$€£]?\s*$/i;

/**
 * Where the fact's own number sits in its quote: the occurrence of the number that has the fact's unit right after it, or else
 * the first occurrence of that number. Found by code, never by the model.
 */
function locateValue(f: WithinFact, n: number): { start: number; end: number } | null {
  const hits = [...f.quote.matchAll(ANY_NUMBER)].filter((m) => Number(m[0].replace(/,/g, "")) === n);
  if (hits.length === 0) return null;
  const unit = f.unit.trim().toLowerCase().replace(/[^a-z]/g, "").slice(0, 4);
  const withUnit = unit ? hits.find((m) => f.quote.slice(m.index! + m[0].length).replace(/^\s*/, "").toLowerCase().replace(/^[^a-z]*/, "").startsWith(unit)) : undefined;
  const hit = withUnit ?? hits[0];
  return { start: hit.index!, end: hit.index! + hit[0].length };
}

/** The sentence or table cell around a position: split on ; . | and line ends. */
function clauseBefore(quote: string, at: number): string {
  const before = quote.slice(0, at);
  const cut = Math.max(before.lastIndexOf(";"), before.lastIndexOf("|"), before.lastIndexOf("\n"), before.search(/\.\s(?!.*\.\s)/));
  return before.slice(cut + 1);
}

/** True when a word that offers a choice stands in the three words right before the span, in the same clause. */
function optionsJustBefore(quote: string, at: number): boolean {
  const words = clauseBefore(quote, at).trim().split(/\s+/).filter(Boolean).slice(-3).map((w) => w.replace(/[^\p{L}-]/gu, ""));
  return words.some((w) => OPTION_WORDS.test(w));
}

interface Span { lo: number; hi: number; kind: "range" | "ceiling"; options: boolean }

/**
 * The range or ceiling that is this fact's own value, found at the place the fact's own number sits in its quote. A ceiling
 * is "up to N" written right before that number; a range is the fact's own value text. A range, ceiling or option word
 * anywhere else in the quote is about something else and is never used.
 */
function ownSpan(f: WithinFact): Span | null {
  const v = parseValueText(f.valueText);
  if (!v) return null;
  if (v.qualifier === "range") {
    const at = locateValue(f, v.lo);
    return { lo: v.lo, hi: v.hi, kind: "range", options: at ? optionsJustBefore(f.quote, rangeStart(f.quote, at.start)) : false };
  }
  const n = v.qualifier === "upto" || v.qualifier === "exact" ? v.lo : null;
  if (n === null) return null;
  const at = locateValue(f, n);
  if (!at) return null;
  const before = f.quote.slice(0, at.start);
  const m = CEILING_BEFORE.exec(before);
  if (!m) return null;
  return { lo: 0, hi: n, kind: "ceiling", options: optionsJustBefore(f.quote, m.index) };
}

/** A range written "from 5 to 20" starts at "from"; one written "5-20" starts at the number. */
function rangeStart(quote: string, at: number): number {
  const m = /(?:\bfrom|\bbetween)\s*[$€£]?\s*$/i.exec(quote.slice(0, at));
  return m ? m.index : at;
}

/**
 * Returns a plain reason when one fact's own value is a range, or a ceiling on a list of options, and the other fact is a
 * single value inside it. A value outside the span is left to the jury, and so is "up to N" unless an option word stands
 * right before it ("credit options up to 20,000"): "Free tier: up to 100" against "50" is a real question.
 */
export function withinStatedRange(a: WithinFact, b: WithinFact): string | null {
  for (const [list, one] of [[a, b], [b, a]] as const) {
    const n = single(one);
    if (n === null || !sameThing(list, one)) continue;
    const span = ownSpan(list);
    if (!span || n < span.lo || n > span.hi) continue;
    if (span.kind === "range") return span.options ? "one side is a list of options" : "within the stated range";
    if (span.options) return "within the stated ceiling";
  }
  return null;
}
