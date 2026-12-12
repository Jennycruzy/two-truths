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
  const m = u.match(/^(.*?)(?:\s*\/\s*|(?:^|\s)(?:per|a|each)\s+)(?:(\d+)\s+)?([a-z]+)$/);
  if (!m) return null;
  const period = PERIOD_WORDS[singular(m[3])] ?? PERIOD_WORDS[m[3]];
  if (!period) return null;
  const thing = m[1].trim();
  // "requests per 10 seconds" is a window of 10 seconds.
  return { thing: thing ? singular(thing) : "unit", periodSeconds: period * (m[2] ? Number(m[2]) : 1) };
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

// ---------------------------------------------------------------------------------------
// Facts as written in docs: "3", "1-90", "up to 10", "unlimited", "$0.000015", "1-2M".
// A value and its unit become one comparable quantity: an exact number, a range, a
// ceiling ("up to"), a floor ("at least") or "unlimited".

export type Qualifier = "exact" | "range" | "upto" | "atleast" | "unlimited";

export interface ParsedValue {
  qualifier: Qualifier;
  lo: number;
  hi: number;
  /** A currency symbol written on the value, such as "$". */
  currency?: string;
}

const MULTIPLIERS: Record<string, number> = {
  k: 1e3,
  thousand: 1e3,
  m: 1e6,
  million: 1e6,
  b: 1e9,
  billion: 1e9,
};

const NUMBER = String.raw`(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?`;
const SUFFIX = String.raw`(?:\s?(thousand|million|billion|[KMB]))?`;
const CURRENCY = String.raw`([$€£])?\s?`;

function toNumber(whole: string, frac: string | undefined, suffix: string | undefined): number {
  const base = Number(`${whole.replace(/,/g, "")}${frac ?? ""}`);
  if (!suffix) return base;
  return base * (MULTIPLIERS[suffix.toLowerCase()] ?? 1);
}

const UNLIMITED_WORDS = /^(?:unlimited|no\s+limits?|no\s+maximum|no\s+cap|none|not\s+limited|infinite)\.?$/i;

/** "2019-2025", "2024-06", "06-2024": two years, or a year and a month, are a date and not a range of amounts. */
function looksLikeDateRange(a: string, b: string, whole: string): boolean {
  if (/[,$€£]/.test(whole)) return false;
  const year = (x: string) => /^(?:19|20)\d\d$/.test(x);
  const month = (x: string) => /^(?:0?[1-9]|1[0-2])$/.test(x);
  return (year(a) && (year(b) || month(b))) || (month(a) && year(b));
}

/** Reads the value text a model returned. Returns null when it holds no usable number. */
export function parseValueText(raw: string): ParsedValue | null {
  const text = raw.trim().replace(/[–—−]/g, "-").replace(/\s+/g, " ");
  if (text === "") return null;
  if (UNLIMITED_WORDS.test(text)) return { qualifier: "unlimited", lo: Infinity, hi: Infinity };
  if (/^(?:19|20)\d\d-\d\d-\d\d(?:[T ].*)?$/.test(text)) return null; // an ISO date

  let m: RegExpMatchArray | null;

  m = text.match(new RegExp(String.raw`^(?:up to|at most|max(?:imum)?(?: of)?|no more than|<=?|≤)\s*${CURRENCY}${NUMBER}${SUFFIX}$`, "i"));
  if (m) {
    const n = toNumber(m[2], m[3], m[4]);
    return { qualifier: "upto", lo: n, hi: n, currency: m[1] };
  }
  m = text.match(new RegExp(String.raw`^(?:at least|min(?:imum)?(?: of)?|no fewer than|more than|over|>=?|≥)\s*${CURRENCY}${NUMBER}${SUFFIX}$`, "i"));
  if (m) {
    const n = toNumber(m[2], m[3], m[4]);
    return { qualifier: "atleast", lo: n, hi: n, currency: m[1] };
  }
  m = text.match(new RegExp(String.raw`^${CURRENCY}${NUMBER}${SUFFIX}\s?\+$`, "i"));
  if (m) {
    const n = toNumber(m[2], m[3], m[4]);
    return { qualifier: "atleast", lo: n, hi: n, currency: m[1] };
  }
  // A range: "1-90", "1 to 90", "between 1 and 90", "1-2M" (the suffix applies to both ends).
  m = text.match(
    new RegExp(
      String.raw`^(?:between\s+)?${CURRENCY}${NUMBER}${SUFFIX}\s*(?:-|to|and)\s*${CURRENCY}${NUMBER}${SUFFIX}$`,
      "i",
    ),
  );
  if (m) {
    if (looksLikeDateRange(m[2], m[6], m[0])) return null;
    const suffixA = m[4] ?? m[8];
    const suffixB = m[8] ?? m[4];
    const a = toNumber(m[2], m[3], suffixA);
    const b = toNumber(m[6], m[7], suffixB);
    return { qualifier: "range", lo: Math.min(a, b), hi: Math.max(a, b), currency: m[1] ?? m[5] };
  }
  m = text.match(new RegExp(String.raw`^(?:about|around|approximately|~|exactly)?\s*${CURRENCY}${NUMBER}${SUFFIX}$`, "i"));
  if (m) {
    const n = toNumber(m[2], m[3], m[4]);
    return { qualifier: "exact", lo: n, hi: n, currency: m[1] };
  }
  return null;
}

export interface NormQuantity {
  qualifier: Qualifier;
  /** Lower end in the normalised unit; for an exact value, the value. */
  lo: number;
  hi: number;
  /** One of: bytes, seconds, rate, usd, percent, count, any. */
  dimension: Dimension | "any";
  /** The normalised unit: "bytes", "seconds", "request/s", "usd/event", "database". */
  unit: string;
}

const CURRENCY_NAMES: Record<string, string> = { $: "usd", "€": "eur", "£": "gbp" };

/** Splits "per 1,000 requests" or "/month" into a multiplier and a thing. */
function parsePerUnit(unit: string): { per: string; multiplier: number } {
  const u = unit.trim().toLowerCase().replace(/\s+/g, " ");
  const m = u.match(new RegExp(String.raw`(?:^|\s)(?:per|/|a|each)\s*(?:(\d[\d,]*(?:\.\d+)?\s?(?:k|m|thousand|million)?)\s+)?([a-z][a-z -]*)$`));
  if (!m) return { per: "", multiplier: 1 };
  const mult = m[1] ? parseValueText(m[1].replace(/\s+/g, ""))?.lo ?? 1 : 1;
  return { per: singular(m[2].trim()), multiplier: mult };
}

/**
 * Turns the value text and unit text of one fact into a quantity that can be compared with another.
 * Returns null when the value holds no number and is not "unlimited".
 */
export function normaliseFactValue(valueText: string, unitText: string, attribute = ""): NormQuantity | null {
  const pv = parseValueText(valueText);
  if (!pv) return null;
  // A bare number against a "size" attribute, as in an SMTP "SIZE 5242880" line, is a count of bytes.
  if (unitText.trim() === "" && pv.qualifier !== "unlimited" && /\bsize\b/i.test(attribute) && pv.lo >= 1024) {
    unitText = "bytes";
  }
  if (pv.qualifier === "unlimited") return { qualifier: "unlimited", lo: Infinity, hi: Infinity, dimension: "any", unit: "any" };

  const unit = unitText.trim();
  const make = (dimension: Dimension, unitName: string, scale: (n: number) => number): NormQuantity => ({
    qualifier: pv.qualifier,
    lo: scale(pv.lo),
    hi: scale(pv.hi),
    dimension,
    unit: unitName,
  });

  if (pv.currency) {
    const { per, multiplier } = parsePerUnit(unit);
    const code = CURRENCY_NAMES[pv.currency] ?? "usd";
    return make("usd", per ? `${code}/${per}` : code, (n) => n / multiplier);
  }
  if (/^(?:usd|eur|gbp|dollars?|euros?|cents?)\b/i.test(unit)) {
    const { per, multiplier } = parsePerUnit(unit);
    const cents = /^cents?\b/i.test(unit);
    const code = /^eur/i.test(unit) ? "eur" : /^gbp/i.test(unit) ? "gbp" : "usd";
    return make("usd", per ? `${code}/${per}` : code, (n) => (cents ? n / 100 : n) / multiplier);
  }
  if (unit === "") {
    return { qualifier: pv.qualifier, lo: pv.lo, hi: pv.hi, dimension: "count", unit: "" };
  }
  const probe = normalizeUnit(1, unit);
  if (!probe) return { qualifier: pv.qualifier, lo: pv.lo, hi: pv.hi, dimension: "count", unit: "" };
  return make(probe.dimension, probe.unit, (n) => normalizeUnit(n, unit)!.value);
}

export type Comparison = "same" | "differ" | "unit_wording" | "incomparable";

const close = (a: number, b: number) => {
  if (a === b) return true;
  const scale = Math.max(Math.abs(a), Math.abs(b), 1e-12);
  return Math.abs(a - b) / scale < 1e-9;
};

const unitWords = (unit: string): Set<string> =>
  new Set(unit.split(" ").filter((w) => w && w !== "per" && w !== "a" && w !== "each").map(singular));

/** "subrequests per request" and "per request" name the same count; so do "databases per account" and "database". */
export function countUnitsOverlap(a: string, b: string): boolean {
  const x = unitWords(a);
  const y = unitWords(b);
  if (x.size === 0 || y.size === 0) return false;
  const [small, big] = x.size <= y.size ? [x, y] : [y, x];
  return [...small].every((w) => big.has(w));
}

function sameUnitClass(a: NormQuantity, b: NormQuantity): boolean {
  if (a.dimension === "any" || b.dimension === "any") return true;
  if (a.dimension !== b.dimension) return false;
  if (a.dimension === "count") return a.unit === "" || b.unit === "" || a.unit === b.unit || countUnitsOverlap(a.unit, b.unit);
  if (a.dimension === "rate" && (a.unit.startsWith("unit/") || b.unit.startsWith("unit/"))) {
    return a.unit.split("/")[1] === b.unit.split("/")[1];
  }
  return a.unit === b.unit;
}

/**
 * Compares two quantities. Ranges are compared as ranges, "up to" as a ceiling, and a
 * number inside a range is treated as agreeing with it.
 */
export function compareQuantities(a: NormQuantity, b: NormQuantity): Comparison {
  if (!sameUnitClass(a, b)) return "incomparable";
  const q = [a.qualifier, b.qualifier].sort().join("+");
  const inRange = (n: number, r: NormQuantity) => n >= r.lo * (1 - 1e-9) && n <= r.hi * (1 + 1e-9);

  if (a.qualifier === "unlimited" || b.qualifier === "unlimited") {
    return a.qualifier === b.qualifier ? "same" : "differ";
  }
  switch (q) {
    case "exact+exact":
    case "upto+upto":
    case "atleast+atleast":
      return close(a.lo, b.lo) ? "same" : "differ";
    case "range+range":
      return close(a.lo, b.lo) && close(a.hi, b.hi) ? "same" : "differ";
    case "exact+range": {
      const [ex, r] = a.qualifier === "exact" ? [a, b] : [b, a];
      return inRange(ex.lo, r) ? "same" : "differ";
    }
    case "exact+upto": {
      const [ex, cap] = a.qualifier === "exact" ? [a, b] : [b, a];
      return ex.lo <= cap.lo * (1 + 1e-9) ? "same" : "differ";
    }
    case "atleast+exact": {
      const [floor, ex] = a.qualifier === "atleast" ? [a, b] : [b, a];
      return ex.lo >= floor.lo * (1 - 1e-9) ? "same" : "differ";
    }
    case "range+upto": {
      const [r, cap] = a.qualifier === "range" ? [a, b] : [b, a];
      return close(r.hi, cap.lo) ? "same" : "differ";
    }
    case "atleast+range": {
      const [floor, r] = a.qualifier === "atleast" ? [a, b] : [b, a];
      return close(r.lo, floor.lo) ? "same" : "differ";
    }
    case "atleast+upto":
      return "differ";
    default:
      return "differ";
  }
}

/** The same number written with units that differ only by 1000 versus 1024, such as 10 MB and 10 MiB. */
export function isUnitWordingPair(
  a: { valueText: string; unit: string },
  b: { valueText: string; unit: string },
): boolean {
  const qa = parseValueText(a.valueText);
  const qb = parseValueText(b.valueText);
  if (!qa || !qb || qa.qualifier !== qb.qualifier || qa.lo !== qb.lo || qa.hi !== qb.hi) return false;
  const ua = a.unit.trim().toLowerCase();
  const ub = b.unit.trim().toLowerCase();
  if (!(ua in BYTE_UNITS) || !(ub in BYTE_UNITS) || ua === ub) return false;
  return ua.replace("i", "") === ub.replace("i", "");
}
