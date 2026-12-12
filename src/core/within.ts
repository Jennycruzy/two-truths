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
const OPTION_WORDS = /\b(?:options?|choices?|choose|select)\b/i;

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

/**
 * The range or ceiling that is this fact's own value: its value text reads as "5,000 to 20,000" or "up to 20,000", or it is
 * the number written after "up to" in its quote. A range that sits elsewhere in the quote ("retries 1 to 200", "hours 9-17") is
 * about something else and is never used.
 */
function ownSpan(f: WithinFact): { lo: number; hi: number; kind: "range" | "ceiling" } | null {
  const v = parseValueText(f.valueText);
  if (!v) return null;
  if (v.qualifier === "range") return { lo: v.lo, hi: v.hi, kind: "range" };
  if (v.qualifier === "upto") return { lo: 0, hi: v.hi, kind: "ceiling" };
  if (v.qualifier === "exact") {
    const q = statedSpan(f.quote);
    if (q && q.kind === "ceiling" && q.hi === v.lo) return q;
  }
  return null;
}

/**
 * Returns a plain reason when one fact's own value is a range, or a ceiling on a list of options, and the other fact is a
 * single value inside it. A value outside the span is left to the jury, and so is "up to N" with no list of options:
 * "Free tier: up to 100" against "50" is a real question.
 */
export function withinStatedRange(a: WithinFact, b: WithinFact): string | null {
  for (const [list, one] of [[a, b], [b, a]] as const) {
    const n = single(one);
    if (n === null || !sameThing(list, one)) continue;
    const span = ownSpan(list);
    if (!span || n < span.lo || n > span.hi) continue;
    if (span.kind === "range") return OPTION_WORDS.test(list.quote) ? "one side is a list of options" : "within the stated range";
    if (OPTION_WORDS.test(list.quote)) return "within the stated ceiling";
  }
  return null;
}
