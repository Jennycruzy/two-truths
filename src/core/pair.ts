// The pairer: finds facts that are about the same thing but state different values.
// Pure code with no model: it works on the normalised facts the extractor stored.
import { compareQuantities, isUnitWordingPair, type NormQuantity } from "./units.ts";
import { words } from "./text.ts";

export interface PairFact {
  id: number | string;
  /** The page the fact is on. Two facts on one page are only paired when far apart. */
  pageKey: string;
  quoteOffset: number;
  subject: string;
  attribute: string;
  scope: string;
  valueText: string;
  unit: string;
  quote: string;
  norm: NormQuantity | null;
  /** The snippet the fact came from. Two facts from one snippet are never paired. */
  snippet?: string;
  /** The title of the page the fact is on. Stands in for a scope the fact does not name. */
  pageTitle?: string;
  /** The address of the page, when pageKey is not the address. */
  pageUrl?: string;
  /** Where in the page the quote sits, and the header of its table: context for the jury. */
  headingPath?: string[];
  tableHeader?: string;
}

export type PairKind = "differs" | "unit_wording";
/** strict and loose are lined up by wording; a candidate is lined up only through a small synonym map and page titles, and is left to the jury. */
export type MatchLevel = "strict" | "loose" | "candidate";

export interface PairCandidate {
  a: PairFact;
  b: PairFact;
  kind: PairKind;
  level: MatchLevel;
  /** A plain note on why these two were lined up. */
  note: string;
}

const STOPWORDS = new Set([
  "the", "a", "an", "of", "for", "to", "in", "on", "at", "by", "per", "and", "or", "is", "are", "be", "with",
  "limit", "limits", "allowed", "number", "count", "amount", "value", "each", "every", "can", "may", "up",
  "your", "you", "any", "that", "this", "it", "its", "as", "from", "when", "than", "total",
]);

const GENERIC_SCOPE = new Set([
  "plan", "tier", "account", "accounts", "all", "default", "per", "every", "each", "any", "the", "a", "of",
  "for", "and", "or", "level", "tiers", "plans", "only", "standard", "applies", "apply",
]);

const CANON: Record<string, string> = { max: "maximum", min: "minimum", maximum: "maximum", minimum: "minimum", kept: "retention", retained: "retention", retain: "retention", retention: "retention", ttl: "retention", requests: "request" };

function stem(w: string): string {
  const canon = CANON[w];
  if (canon) return canon;
  if (w.length > 4 && w.endsWith("ies")) return `${w.slice(0, -3)}y`;
  if (w.length > 4 && /(sses|xes|ches|shes)$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") && !w.endsWith("us")) return w.slice(0, -1);
  return w;
}

export function tokens(text: string, stop: Set<string> = STOPWORDS): Set<string> {
  const out = new Set<string>();
  for (const w of words(text)) {
    if (stop.has(w) || /^\d+$/.test(w)) continue;
    out.add(stem(w));
  }
  return out;
}

function intersectionSize(a: Set<string>, b: Set<string>): number {
  let n = 0;
  for (const x of a) if (b.has(x)) n++;
  return n;
}

const isContained = (small: Set<string>, big: Set<string>) => small.size > 0 && intersectionSize(small, big) === small.size;

function jaccard(a: Set<string>, b: Set<string>): number {
  const inter = intersectionSize(a, b);
  const union = a.size + b.size - inter;
  return union === 0 ? 0 : inter / union;
}

interface Prepared {
  fact: PairFact;
  subject: Set<string>;
  attribute: Set<string>;
  topic: Set<string>;
  scope: Set<string>;
  polarity: Set<string>;
  /** What the attribute is measured per: "storage per account" gives {account}. */
  per: Set<string>;
  /** A numeric span in the scope, such as "above 1 million" or "1,000,001 - 2,000,000". */
  range: [number, number] | null;
}

const MAGNITUDE: Record<string, number> = { k: 1e3, thousand: 1e3, m: 1e6, million: 1e6, b: 1e9, billion: 1e9 };

function magnitude(num: string, word?: string): number {
  return Number(num.replace(/,/g, "")) * (word ? MAGNITUDE[word.toLowerCase()] ?? 1 : 1);
}

const NUMBER_WITH_WORD = String.raw`(\d[\d,]*(?:\.\d+)?)\s*(thousand|million|billion|k|m|b)?\b`;
const RANGE_BETWEEN = new RegExp(String.raw`${NUMBER_WITH_WORD}\s*(?:-|–|—|to|and)\s*${NUMBER_WITH_WORD}`, "i");
const RANGE_ABOVE = new RegExp(String.raw`(?:above|over|more than|greater than|exceeding|beyond)\s+${NUMBER_WITH_WORD}|${NUMBER_WITH_WORD}\s*\+`, "i");
const RANGE_BELOW = new RegExp(String.raw`(?:below|under|less than|up to|first)\s+${NUMBER_WITH_WORD}`, "i");

/** Reads a numeric span out of a scope such as "monthly volume 1,000,001 – 2,000,000" or "events above 1 million". */
export function scopeRange(scope: string): [number, number] | null {
  const between = scope.match(RANGE_BETWEEN);
  if (between) {
    const hi = magnitude(between[3], between[4]);
    // "1 - 2 million": the magnitude word at the end applies to both ends.
    const lo = magnitude(between[1], between[2] ?? between[4]);
    // Two years ("2024-2025") are a date, not a span of amounts.
    const years = (n: number) => n >= 1900 && n <= 2100;
    if (years(lo) && years(hi) && !/\d,\d{3}/.test(between[0])) return null;
    if (lo >= 100 || hi >= 100) return [Math.min(lo, hi), Math.max(lo, hi)];
  }
  const above = scope.match(RANGE_ABOVE);
  if (above) {
    const n = above[1] ? magnitude(above[1], above[2]) : magnitude(above[3], above[4]);
    if (n >= 100) return [n, Infinity];
  }
  const below = scope.match(RANGE_BELOW);
  if (below) {
    const n = magnitude(below[1], below[2]);
    if (n >= 100) return [0, n];
  }
  return null;
}

const EXCEPTION = /\b(?:except(?:\s+for)?|other than|excluding|apart from|besides)\b/i;

/** The first three letters of each word of a unit, leaving out joining words: "requests per minute" gives req, min; "/min" gives min. */
function unitStems(text: string): Set<string> {
  const skip = new Set(["per", "a", "an", "each", "the", "of"]);
  return new Set([...text.toLowerCase().matchAll(/[a-z]+/g)].map((m) => m[0]).filter((w) => !skip.has(w)).map((w) => w.slice(0, 3)));
}

/**
 * True when the fact's own value is stated with an exception ("30 per minute for all endpoints except search"). Only the
 * sentence or table cell that holds the value counts, and the value is found as a whole number (not a digit inside another
 * number) that is followed by the fact's unit when it has one: "30/min" is "30 per minute", "130" is not 30.
 */
export function exceptionOnValue(f: { quote: string; valueText: string; unit?: string }): boolean {
  const token = f.valueText.match(/\d+(?:,\d{3})*(?:\.\d+)?/)?.[0];
  if (!token) return false;
  const n = Number(token.replace(/,/g, ""));
  const wanted = unitStems(`${f.unit ?? ""} ${f.valueText.replace(/[\d.,\s]+/, " ")}`);
  const clauses = f.quote.split(/(?<=[.;!?])\s+|\s*\|\s*|\n+/);
  return clauses.some((clause) => {
    if (!EXCEPTION.test(clause)) return false;
    return [...clause.matchAll(/(?<![\d.,])\d+(?:,\d{3})*(?:\.\d+)?(?![\d])/g)].some((m) => {
      if (Number(m[0].replace(/,/g, "")) !== n) return false;
      if (wanted.size === 0) return true;
      const after = unitStems(clause.slice(m.index! + m[0].length).split(/\s+/).slice(0, 4).join(" "));
      return [...wanted].some((w) => after.has(w));
    });
  });
}

function prepare(f: PairFact): Prepared {
  const subject = tokens(f.subject);
  const attribute = tokens(f.attribute);
  const topic = new Set([...subject, ...attribute]);
  const polarity = new Set([...topic].filter((t) => t === "maximum" || t === "minimum"));
  const perMatch = f.attribute.match(/\bper\s+(.+)$/i);
  const per = perMatch ? tokens(perMatch[1]) : new Set<string>();
  return { fact: f, subject, attribute, topic, scope: tokens(f.scope, GENERIC_SCOPE), polarity, per, range: scopeRange(f.scope) };
}

type ScopeVerdict = "match" | "both-empty" | "one-empty" | "conflict";

function scopeVerdict(a: Prepared, b: Prepared): ScopeVerdict {
  // Two volume tiers are the same scope when their spans overlap, whatever words describe them.
  // They are the same tier only when the spans overlap and start in the same place: "above 1 million" is the tier that
  // starts at 1,000,001, not the one that starts at 2,000,001.
  if (a.range && b.range) {
    const overlap = a.range[0] <= b.range[1] && b.range[0] <= a.range[1];
    const sameStart = Math.abs(a.range[0] - b.range[0]) <= Math.max(1, 0.001 * Math.max(a.range[0], b.range[0]));
    return overlap && sameStart ? "match" : "conflict";
  }
  if (a.scope.size === 0 && b.scope.size === 0) return "both-empty";
  if (a.scope.size === 0 || b.scope.size === 0) return "one-empty";
  // Sharing one word is not enough: "Workers Free" and "Workers Paid" share "workers" and are different plans.
  const sameScope = isContained(a.scope, b.scope) || isContained(b.scope, a.scope) || jaccard(a.scope, b.scope) >= 0.5;
  return sameScope ? "match" : "conflict";
}

/**
 * Two facts on one page closer together than this are taken to be parts of one table or paragraph, not two
 * statements. A code line sits beyond the end of the page text, so it is always far from the rest.
 */
const SAME_PAGE_MIN_DISTANCE = 1500;

function related(a: Prepared, b: Prepared): { level: MatchLevel; why: string } | null {
  // A maximum and a minimum are different facts.
  if (a.polarity.size > 0 && b.polarity.size > 0 && intersectionSize(a.polarity, b.polarity) === 0) return null;
  // "Storage per account" and "storage per Durable Object" measure different things.
  if (a.per.size > 0 && b.per.size > 0 && intersectionSize(a.per, b.per) === 0) return null;

  const subjectOk =
    a.subject.size === 0 ||
    b.subject.size === 0 ||
    isContained(a.subject, b.subject) ||
    isContained(b.subject, a.subject) ||
    jaccard(a.subject, b.subject) >= 0.5;
  if (!subjectOk) return null;

  const scope = scopeVerdict(a, b);
  if (scope === "conflict") return null;

  const contained = isContained(a.topic, b.topic) || isContained(b.topic, a.topic);
  const similar = jaccard(a.topic, b.topic) >= 0.55;
  if (!contained && !similar) {
    // The same thing described in different words: same subject, a named scope that matches, and
    // an attribute that shares a word ("price" and "price per event").
    const sameSubject = a.subject.size > 0 && isContained(a.subject, b.subject) && isContained(b.subject, a.subject);
    if (sameSubject && scope === "match" && (a.scope.size > 0 || a.range) && intersectionSize(a.attribute, b.attribute) > 0) {
      return { level: "loose", why: "same subject and scope; attribute worded differently" };
    }
    return null;
  }

  const strict = contained && (scope === "match" || scope === "both-empty");
  const why = `${contained ? "same subject and attribute" : "similar subject and attribute"}; scope ${scope.replace("-", " ")}`;
  return { level: strict ? "strict" : "loose", why };
}

export interface FindPairsOptions {
  /** Checked once per fact; when it returns true, findPairs throws PairingStopped. */
  shouldStop?: () => boolean;
  /** Keep only candidates of these levels. Default: strict and loose. */
  levels?: MatchLevel[];
  /** Compare every fact with every other instead of using the buckets. Slow; for checking the buckets lose nothing. */
  compareAll?: boolean;
}

/** Words that name the same property in docs: how long data is kept, and what the data is. */
const SAME_PROPERTY: Record<string, string> = {
  retention: "retention", kept: "retention", retained: "retention", retain: "retention", keep: "retention", stored: "retention",
  store: "retention", available: "retention", availability: "retention", history: "retention", ttl: "retention", expire: "retention",
  expiry: "retention", expiration: "retention", lifetime: "retention",
  metric: "metrics", metrics: "metrics", data: "metrics", observability: "metrics",
  timeout: "timeout", timeouts: "timeout", duration: "timeout",
};
/** Words too general to say what a fact is about. */
const FILLER = new Set(["period", "range", "window", "time", "length", "span", "data", "type"]);

function propertyWords(attribute: string): Set<string> {
  const out = new Set<string>();
  for (const w of words(attribute)) {
    const mapped = SAME_PROPERTY[w] ?? SAME_PROPERTY[stem(w)];
    if (mapped) out.add(mapped);
    else if (!STOPWORDS.has(w) && !FILLER.has(w) && !/^\d+$/.test(w)) out.add(stem(w));
  }
  return out;
}

/** The properties both attributes name through the synonym map, leaving out words that carry no property of their own. */
function sharedProperty(a: string, b: string): boolean {
  const pa = propertyWords(a);
  const pb = propertyWords(b);
  const named = new Set(Object.values(SAME_PROPERTY));
  for (const w of pa) if (pb.has(w) && named.has(w) && w !== "metrics") return true;
  return false;
}

/** Facts the wording rules did not line up, but that name the same property of the same thing. A model decides these. */
function candidateRelated(a: Prepared, b: Prepared): { level: MatchLevel; why: string } | null {
  if (!sharedProperty(a.fact.attribute, b.fact.attribute)) return null;
  if (a.polarity.size > 0 && b.polarity.size > 0 && intersectionSize(a.polarity, b.polarity) === 0) return null;
  if (a.per.size > 0 && b.per.size > 0 && intersectionSize(a.per, b.per) === 0) return null;

  const ta = tokens(a.fact.pageTitle ?? "", TITLE_STOP);
  const tb = tokens(b.fact.pageTitle ?? "", TITLE_STOP);
  const subjectOk =
    a.subject.size === 0 ||
    b.subject.size === 0 ||
    isContained(a.subject, b.subject) ||
    isContained(b.subject, a.subject) ||
    jaccard(a.subject, b.subject) >= 0.5 ||
    // "Metrics" on a page titled for metrics; "Temporal" on a page titled for Temporal Cloud.
    isContained(a.subject, tb) || isContained(b.subject, ta) ||
    // "Namespace", "project" and "account" name where a setting lives, not what it is.
    // The other subject must then name the product the page is about: "Temporal" in docs.temporal.io.
    (isContained(b.subject, CONTAINER_NOUNS) && isContained(a.subject, urlTokens(b.fact))) ||
    (isContained(a.subject, CONTAINER_NOUNS) && isContained(b.subject, urlTokens(a.fact)));
  if (!subjectOk) return null;

  // Two named scopes must still match. A scope the fact leaves out is not held against it.
  if (a.scope.size > 0 && b.scope.size > 0) {
    if (!(isContained(a.scope, b.scope) || isContained(b.scope, a.scope) || jaccard(a.scope, b.scope) >= 0.5)) return null;
  }
  return { level: "candidate", why: "names the same property of the same thing in different words; left to the jury" };
}

function urlTokens(f: PairFact): Set<string> {
  return tokens((f.pageUrl ?? f.pageKey).replace(/^https?:\/\//, "").replace(/[./_-]+/g, " "), TITLE_STOP);
}

const CONTAINER_NOUNS = new Set(["namespace", "project", "account", "workspace", "service", "system", "platform", "cluster", "instance", "app", "application", "organization", "team", "deployment", "environment"]);

const TITLE_STOP = new Set([...STOPWORDS, "docs", "documentation", "reference", "guide", "overview", "limits", "pricing", "features"]);

/** The smallest share of words two topics must have in common to count as similar (see `similar` in related). */
const SIMILAR_TOPIC = 0.55;

/**
 * Which facts are worth comparing at all, found without comparing every fact with every other. Two facts can only line up when
 * one topic holds the other, when they share most of their words, when they have the same subject and an attribute word, or when
 * they name the same property through the synonym map. Facts are bucketed on those, so a word every fact has ("size") does not
 * put the whole site in one bucket. Returns, for each fact, the later facts to compare it with.
 */
function candidatePairs(prepared: Prepared[], opts: FindPairsOptions): number[][] {
  const n = prepared.length;
  const later: number[][] = prepared.map(() => []);
  if (opts.compareAll) {
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) later[i].push(j);
    return later;
  }
  const df = new Map<string, number>();
  for (const P of prepared) for (const t of P.topic) df.set(t, (df.get(t) ?? 0) + 1);
  const subjectKey = (P: Prepared) => [...P.subject].sort().join(" ");
  const named = new Set(Object.values(SAME_PROPERTY));
  const propertyKeys = (P: Prepared) => [...propertyWords(P.fact.attribute)].filter((w) => named.has(w) && w !== "metrics").map((w) => `p:${w}`);
  const sideKeys = (P: Prepared): string[] => {
    const keys = propertyKeys(P);
    if (P.subject.size > 0) for (const t of P.attribute) keys.push(`sa:${subjectKey(P)}|${t}`);
    return keys;
  };
  // Each fact is filed under its rarest words (enough of them that two topics sharing 55% of their words always meet),
  // and looks itself up with all its words.
  const filed = new Map<string, number[]>();
  const file = (key: string, i: number) => {
    const list = filed.get(key);
    if (list) list.push(i);
    else filed.set(key, [i]);
  };
  prepared.forEach((P, i) => {
    const ordered = [...P.topic].sort((x, y) => (df.get(x)! - df.get(y)!) || (x < y ? -1 : 1));
    const prefix = Math.max(1, ordered.length - Math.ceil(SIMILAR_TOPIC * ordered.length) + 1);
    for (const t of ordered.slice(0, prefix)) file(`t:${t}`, i);
    for (const k of sideKeys(P)) file(k, i);
  });
  const seen = new Set<number>();
  for (let i = 0; i < n; i++) {
    if (opts.shouldStop?.()) throw new PairingStopped("pairing stopped at the deadline");
    const P = prepared[i];
    const keys = [...[...P.topic].map((t) => `t:${t}`), ...sideKeys(P)];
    for (const k of keys) {
      for (const j of filed.get(k) ?? []) {
        if (j === i) continue;
        const [x, y] = i < j ? [i, j] : [j, i];
        const code = x * n + y;
        if (seen.has(code)) continue;
        seen.add(code);
        later[x].push(y);
      }
    }
  }
  for (const list of later) list.sort((x, y) => x - y);
  return later;
}


/** Lines up facts about the same thing and returns the pairs whose values differ. */
/** Thrown by findPairs when its shouldStop hook says the time is up. */
export class PairingStopped extends Error {}

export function findPairs(facts: PairFact[], opts: FindPairsOptions = {}): PairCandidate[] {
  const prepared = facts.filter((f) => f.norm !== null).map(prepare);
  const out: PairCandidate[] = [];
  const levels = new Set(opts.levels ?? ["strict", "loose"]);
  const later = candidatePairs(prepared, opts);
  for (let i = 0; i < prepared.length; i++) {
    if (opts.shouldStop?.()) throw new PairingStopped("pairing stopped at the deadline");
    for (const j of later[i]) {
      const A = prepared[i];
      const B = prepared[j];
      const fa = A.fact;
      const fb = B.fact;
      if (fa.pageKey === fb.pageKey) {
        // Facts from one table row or one sentence are the row's own columns, not two statements.
        if (fa.snippet !== undefined && fa.snippet === fb.snippet) continue;
        if (Math.abs(fa.quoteOffset - fb.quoteOffset) < SAME_PAGE_MIN_DISTANCE) continue;
        if (fa.quote === fb.quote) continue;
      }
      // "30 per minute for all endpoints except search" does not contradict "10 per minute for search".
      if ((exceptionOnValue(fa) || exceptionOnValue(fb)) && !(isContained(A.subject, B.subject) && isContained(B.subject, A.subject))) continue;
      let rel = related(A, B);
      if (!rel && levels.has("candidate")) rel = candidateRelated(A, B);
      if (!rel || !levels.has(rel.level)) continue;
      const cmp = compareQuantities(fa.norm!, fb.norm!);
      if (cmp === "same" || cmp === "incomparable") continue;
      const wording = isUnitWordingPair({ valueText: fa.valueText, unit: fa.unit }, { valueText: fb.valueText, unit: fb.unit });
      const [a, b] = fa.pageKey <= fb.pageKey ? [fa, fb] : [fb, fa];
      out.push({ a, b, kind: wording ? "unit_wording" : "differs", level: rel.level, note: rel.why });
    }
  }
  return out.sort(
    (x, y) =>
      x.a.pageKey.localeCompare(y.a.pageKey) || x.b.pageKey.localeCompare(y.b.pageKey) || x.a.quoteOffset - y.a.quoteOffset || x.b.quoteOffset - y.b.quoteOffset,
  );
}

/**
 * Which side of a pair is in the minority: how many other pages state the same value for the same thing.
 * The side fewer pages agree with is the one a fix is worded for. A tie returns "b".
 */
export function minoritySide(all: PairFact[], pair: { a: PairFact; b: PairFact }): "a" | "b" {
  const prepared = all.filter((f) => f.norm !== null).map(prepare);
  const support = (f: PairFact): number => {
    const P = prepare(f);
    const pages = new Set<string>();
    for (const Q of prepared) {
      if (Q.fact.pageKey === f.pageKey || Q.fact.id === f.id) continue;
      const rel = related(P, Q);
      if (!rel || rel.level === "loose") continue;
      if (compareQuantities(f.norm!, Q.fact.norm!) === "same") pages.add(Q.fact.pageKey);
    }
    return pages.size;
  };
  return support(pair.a) < support(pair.b) ? "a" : "b";
}
