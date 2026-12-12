// Where a fact's own number sits in its quote, found by code. Two facts can share one quote and one number ("100 requests per
// minute and 100 MB of storage"); the one whose unit follows the number owns that occurrence.
import { normaliseFactValue, parseValueText } from "./units.ts";

const NUMBER = /\d+(?:,\d{3})*(?:\.\d+)?/g;

/** The quote as the key writes it: lower case, runs of spaces made one. */
export const foldQuote = (q: string): string => q.toLowerCase().replace(/\s+/g, " ");

export interface PlaceInput {
  quote: string;
  valueText: string;
  unit: string;
  unitNorm: string | null;
  attribute: string;
}

export interface Placement {
  /** 1 plus the offset of the fact's number in the folded quote; 0 when the quote holds no such number. */
  pos: number;
  /** Which of several equally fitting occurrences this fact was given (0 when only one fits). */
  occ: number;
}

const LONG_UNIT: Record<string, string> = { kb: "kilobyte", mb: "megabyte", gb: "gigabyte", tb: "terabyte", ms: "millisecond", s: "second", sec: "second", min: "minute", h: "hour", hr: "hour" };
const letters = (s: string) => s.toLowerCase().replace(/[^a-z]/g, "");

/** True when the words right after a number are the fact's unit, by its prefix or by what code makes of them. */
function unitFollows(after: string, token: string, f: PlaceInput): boolean {
  const follow = after.replace(/^\s+/, "");
  const prefix = letters(f.unit).slice(0, 4);
  if (prefix && letters(follow).startsWith(prefix)) return true;
  const long = LONG_UNIT[letters(f.unit)];
  if (long && letters(follow).startsWith(long)) return true;
  const words = follow.slice(0, 48).split(/\s+/).map((w) => w.replace(/[,;:.)]+$/, "")).filter(Boolean);
  if (words.length === 0) return !f.unit && !f.unitNorm;
  if (f.unitNorm) {
    for (let k = 1; k <= 3 && k <= words.length; k++) {
      const cand = words.slice(0, k).join(" ");
      if (normaliseFactValue(token, cand, f.attribute)?.unit === f.unitNorm) return true;
    }
  }
  return !f.unit && !f.unitNorm && !/^[a-z]/.test(follow);
}

function candidates(nq: string, f: PlaceInput): number[] {
  const v = parseValueText(f.valueText);
  if (!v) return [];
  const all = [...nq.matchAll(NUMBER)].filter((m) => Number(m[0].replace(/,/g, "")) === v.lo);
  const fits = all.filter((m) => unitFollows(nq.slice(m.index! + m[0].length), m[0], f));
  return (fits.length ? fits : all).map((m) => m.index!);
}

/**
 * The own occurrence of every fact in a list (the facts of one page and one model, in order). Facts that share one number
 * and one unit in one quote are given successive occurrences, and carry that index so a check of one never lands on the other.
 */
export function placeFacts(items: PlaceInput[]): Placement[] {
  const used = new Map<string, number>();
  return items.map((f) => {
    const nq = foldQuote(f.quote);
    const spots = candidates(nq, f);
    if (spots.length === 0) return { pos: 0, occ: 0 };
    const key = `${nq}|${parseValueText(f.valueText)?.lo}|${f.unitNorm ?? ""}`;
    const k = used.get(key) ?? 0;
    used.set(key, k + 1);
    const idx = spots.length > 1 ? Math.min(k, spots.length - 1) : 0;
    return { pos: spots[idx] + 1, occ: spots.length > 1 ? idx : 0 };
  });
}
