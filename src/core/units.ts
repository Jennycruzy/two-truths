// Unit normaliser: turns a number and the unit written next to it into one comparable value.
// Sizes become bytes, durations become seconds, rates become a count per second,
// money becomes US dollars. Anything else is kept as a plain count of the named thing.

export type Dimension = "bytes" | "seconds" | "rate" | "usd" | "percent" | "count";

export interface Normalised {
  dimension: Dimension;
  value: number;
  unit: string;
}

export interface Quantity {
  value: number;
  unit: string;
}

const BYTE_UNITS: Record<string, number> = {
  b: 1,
  byte: 1,
  bytes: 1,
  kb: 1e3,
  kib: 1024,
  mb: 1e6,
  mib: 1024 ** 2,
  gb: 1e9,
  gib: 1024 ** 3,
  tb: 1e12,
  tib: 1024 ** 4,
  pb: 1e15,
  pib: 1024 ** 5,
};

const TIME_UNITS: Record<string, number> = {
  ms: 0.001,
  millisecond: 0.001,
  milliseconds: 0.001,
  s: 1,
  sec: 1,
  secs: 1,
  second: 1,
  seconds: 1,
  min: 60,
  mins: 60,
  minute: 60,
  minutes: 60,
  h: 3600,
  hr: 3600,
  hrs: 3600,
  hour: 3600,
  hours: 3600,
  d: 86400,
  day: 86400,
  days: 86400,
  week: 604800,
  weeks: 604800,
  month: 30 * 86400,
  months: 30 * 86400,
  year: 365 * 86400,
  years: 365 * 86400,
};

const PERIOD_WORDS: Record<string, number> = {
  s: 1,
  sec: 1,
  second: 1,
  min: 60,
  minute: 60,
  m: 60,
  h: 3600,
  hr: 3600,
  hour: 3600,
  d: 86400,
  day: 86400,
};



function clean(unit: string): string {
  return unit.trim().toLowerCase().replace(/\s+/g, " ");
}

function singular(word: string): string {
  if (word.endsWith("ies")) return word.slice(0, -3) + "y";
  if (word.endsWith("s") && !word.endsWith("ss") && word.length > 3) return word.slice(0, -1);
  return word;
}

/** Splits "requests per minute", "req/s" or "calls / hour" into a thing and a period in seconds. */
export function parseRate(unit: string): { thing: string; periodSeconds: number } | null {
  const u = clean(unit);
  const m = u.match(/^(.*?)(?:\s*\/\s*|(?:^|\s)(?:per|a|each)\s+)(?:1\s+)?([a-z]+)$/);
  if (!m) return null;
  const period = PERIOD_WORDS[singular(m[2])] ?? PERIOD_WORDS[m[2]];
  if (!period) return null;
  const thing = m[1].trim();
  return { thing: thing ? singular(thing) : "unit", periodSeconds: period };
}

/** Converts one value and unit into its comparable form. Returns null for an empty unit. */
export function normalizeUnit(value: number, rawUnit: string): Normalised | null {
  const u = clean(rawUnit);
  if (!Number.isFinite(value)) return null;
  if (u === "") return null;
  if (u === "$" || u === "usd" || u === "dollar" || u === "dollars") return { dimension: "usd", value, unit: "usd" };
  if (u === "cents" || u === "cent" || u === "¢") return { dimension: "usd", value: value / 100, unit: "usd" };
  if (u === "%" || u === "percent") return { dimension: "percent", value, unit: "percent" };

  const rate = parseRate(u);
  if (rate) {
    return { dimension: "rate", value: value / rate.periodSeconds, unit: `${rate.thing}/s` };
  }
  if (u in BYTE_UNITS) return { dimension: "bytes", value: value * BYTE_UNITS[u], unit: "bytes" };
  if (u in TIME_UNITS) return { dimension: "seconds", value: value * TIME_UNITS[u], unit: "seconds" };
  const word = singular(u);
  return { dimension: "count", value, unit: word };
}

const QUANTITY = /(\$)?\s*(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?\s*(%|[A-Za-z¢][A-Za-z]*(?:\s*(?:\/|per)\s*(?:1\s+)?[A-Za-z]+)?(?:\s+(?:per|a)\s+[A-Za-z]+)?)?/;

/** Reads the first quantity in a piece of text: "1,000 requests per minute", "$0.50", "10 MiB". */
export function parseQuantity(text: string): Quantity | null {
  const m = text.match(QUANTITY);
  if (!m) return null;
  const value = Number(`${m[2].replace(/,/g, "")}${m[3] ?? ""}`);
  if (!Number.isFinite(value)) return null;
  if (m[1]) return { value, unit: "$" };
  let unit = (m[4] ?? "").trim();
  // Keep a trailing "per X" only when X is a time period (a rate); "10 MiB per file" is just 10 MiB.
  if (/(?:\/|\bper\b|\ba\b)/i.test(unit) && !parseRate(unit)) {
    unit = unit.replace(/\s*(?:\/|\bper\b|\ba\b).*$/i, "").trim();
  }
  return { value, unit };
}

/** True when two normalised values are the same quantity (within rounding). */
export function sameQuantity(a: Normalised, b: Normalised): boolean {
  if (a.dimension !== b.dimension || a.unit !== b.unit) return false;
  const scale = Math.max(Math.abs(a.value), Math.abs(b.value), 1e-12);
  return Math.abs(a.value - b.value) / scale < 1e-9;
}

/**
 * Same number written with sizes that differ only by 1000 versus 1024 (10 MB and 10 MiB).
 * These are worth showing, but as a wording note rather than a clash.
 */
export function isDecimalBinaryPair(a: Quantity, b: Quantity): boolean {
  const ua = clean(a.unit);
  const ub = clean(b.unit);
  if (!(ua in BYTE_UNITS) || !(ub in BYTE_UNITS)) return false;
  if (a.value !== b.value || ua === ub) return false;
  const stem = (u: string) => u.replace("i", "");
  return stem(ua) === stem(ub);
}
