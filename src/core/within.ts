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
const RANGE = new RegExp(String.raw`\$?${NUM}\s*(?:to|-|–|—)\s*\$?${NUM}`, "i");
const UP_TO = new RegExp(String.raw`\bup to\s+\$?${NUM}`, "i");
const OPTION_WORDS = /\b(?:options?|choices?|choose (?:from|between)|upgrades?|tiers?)\b/i;

const toNumber = (s: string) => Number(s.replace(/,/g, ""));

/** The span a quote states: "from 5,000 to 20,000", "between 1 and 90", "up to 20,000". */
export function statedSpan(text: string): { lo: number; hi: number; kind: "range" | "ceiling" } | null {
  const m = text.match(FROM_TO) ?? text.match(RANGE);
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
 * Returns a plain reason when one quote states a range, ceiling or list of options and the other fact is a
 * single value inside it (or one option of such a list), otherwise null.
 */
export function withinStatedRange(a: WithinFact, b: WithinFact): string | null {
  for (const [list, one] of [[a, b], [b, a]] as const) {
    const n = single(one);
    if (n === null || !sameThing(list, one)) continue;
    const span = statedSpan(list.quote);
    if (!span) continue;
    if (n >= span.lo && n <= span.hi) return span.kind === "range" ? "within the stated range" : "within the stated ceiling";
    if (OPTION_WORDS.test(list.quote)) return "one side is a list of options";
  }
  return null;
}
