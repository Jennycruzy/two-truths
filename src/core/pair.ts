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
  /** Whether the quote says anything about an exception, worked out once. */
  hasException: boolean;
  /** The properties the attribute names through the synonym map, worked out once. */
  props: Set<string>;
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
  if (!EXCEPTION.test(f.quote)) return false;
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
  return { fact: f, subject, attribute, topic, scope: tokens(f.scope, GENERIC_SCOPE), polarity, per, hasException: EXCEPTION.test(f.quote), props: propertyWords(f.attribute), range: scopeRange(f.scope) };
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
  /** The most candidate pairs looked at before pairing stops with what it has found (default 400 million, about ten minutes). */
  maxWork?: number;
  /** The most pairs kept before pairing stops with what it has (default 50,000): one write holds them all. */
  maxPairs?: number;
  /** Start at this bucket key and wrap round to the start, so runs that stop early do not all stop at the same place. */
  from?: string | null;
  /** After the last bucket, go on from the first up to `from` (default true). Pass false to resume a pass without redoing its first part. */
  wrap?: boolean;
  /** Pairs already stored (by `pairIdentity`). They are returned like any other but do not count towards maxPairs, so every run that stops adds new pairs. */
  known?: Set<string>;
}

/** The identity of a pair of facts, whichever side is first. */
export const pairIdentity = (a: { id: number | string }, b: { id: number | string }): string => (Number(a.id) < Number(b.id) ? `${a.id}-${b.id}` : `${b.id}-${a.id}`);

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
const NAMED_PROPERTIES = new Set(Object.values(SAME_PROPERTY));
function sharedProperty(pa: Set<string>, pb: Set<string>): boolean {
  for (const w of pa) if (pb.has(w) && NAMED_PROPERTIES.has(w) && w !== "metrics") return true;
  return false;
}

/** Facts the wording rules did not line up, but that name the same property of the same thing. A model decides these. */
function candidateRelated(a: Prepared, b: Prepared): { level: MatchLevel; why: string } | null {
  if (!sharedProperty(a.props, b.props)) return null;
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

const dimensionOf = (P: Prepared) => P.fact.norm!.dimension;

/**
 * Walks every pair of facts that could line up, once, without comparing every fact with every other and without remembering the
 * pairs it has seen. Two facts can only line up when one topic holds the other, when they share most of their words, when they
 * have the same subject and an attribute word, or when they name the same property. Each fact is filed under some keys
 * and looks itself up under others. A pair can meet under several keys; it is visited only under the smallest of them, so no
 * list of visited pairs is needed. Inside a key, facts are split by dimension (a duration is never compared with a size), and
 * `tick` is called for every candidate so the deadline and the work limit are checked inside the biggest bucket too.
 */
function forEachCandidate(prepared: Prepared[], opts: FindPairsOptions, visit: (i: number, j: number) => void, tick: (now?: boolean) => void, onBucket: (key: string, next: string | null) => void, position: (n: number) => void): void {
  const n = prepared.length;
  if (opts.compareAll) {
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) { tick(); visit(i, j); }
    return;
  }
  const df = new Map<string, number>();
  for (const P of prepared) for (const t of P.topic) df.set(t, (df.get(t) ?? 0) + 1);
  const subjectKey = (P: Prepared) => [...P.subject].sort().join(" ");
  const sideKeys = (P: Prepared): string[] => {
    const keys = [...P.props].filter((w) => NAMED_PROPERTIES.has(w) && w !== "metrics").map((w) => `p:${w}`);
    if (P.subject.size > 0) for (const t of P.attribute) keys.push(`sa:${subjectKey(P)}|${t}`);
    return keys;
  };
  // F(i): the keys a fact is filed under, its rarest words (enough that two topics sharing 55% of their words always meet) and
  // its side keys. Q(i): the keys it looks itself up under, all its words and its side keys.
  const filedKeys: Set<string>[] = [];
  const queryKeys: Set<string>[] = [];
  const filed = new Map<string, number[]>();
  const queried = new Map<string, number[]>();
  const add = (m: Map<string, number[]>, k: string, i: number) => {
    const list = m.get(k);
    if (list) list.push(i);
    else m.set(k, [i]);
  };
  prepared.forEach((P, i) => {
    const ordered = [...P.topic].sort((x, y) => (df.get(x)! - df.get(y)!) || (x < y ? -1 : 1));
    const prefix = Math.max(1, ordered.length - Math.ceil(SIMILAR_TOPIC * ordered.length) + 1);
    const side = sideKeys(P);
    const f = new Set([...ordered.slice(0, prefix).map((t) => `t:${t}`), ...side]);
    const q = new Set([...ordered.map((t) => `t:${t}`), ...side]);
    filedKeys.push(f);
    queryKeys.push(q);
    for (const k of f) add(filed, k, i);
    for (const k of q) add(queried, k, i);
  });
  const queryList = queryKeys.map((q) => [...q].sort());
  /** True when facts i and j also meet under a key smaller than `key`, so another bucket owns the pair. */
  const metEarlier = (i: number, j: number, key: string): boolean => {
    for (const k of queryList[j]) {
      if (k >= key) break;
      if (filedKeys[i].has(k)) return true;
    }
    for (const k of queryList[i]) {
      if (k >= key) break;
      if (filedKeys[j].has(k)) return true;
    }
    return false;
  };
  const sorted = [...filed.keys()].sort();
  // A cursor is a bucket key, or a bucket key and how many of its candidate pairs were already handled (a bucket bigger than one
  // run's budget is finished over several runs).
  const [fromKey, fromSkip] = opts.from ? opts.from.split(CURSOR_SEP) : [null, "0"];
  const start = fromKey ? Math.max(0, sorted.findIndex((k) => k >= fromKey)) : 0;
  const skipHere = fromKey && sorted[start] === fromKey ? Number(fromSkip) || 0 : 0;
  // A pass resumed from a cursor goes on to the end and stops: the buckets before the cursor were done by the runs before it.
  const order = opts.wrap === false ? sorted.slice(start) : [...sorted.slice(start), ...sorted.slice(0, start)];
  for (const [at, key] of order.entries()) {
    onBucket(key, order[at + 1] ?? null);
    position(0);
    const skip = at === 0 ? skipHere : 0;
    let seen = 0;
    tick(true);
    const F = filed.get(key)!;
    const Q = queried.get(key) ?? [];
    // facts of one dimension meet; a fact with no fixed dimension ("any") meets all
    const byDim = (list: number[]) => {
      const m = new Map<string, number[]>();
      for (const i of list) {
        const d = dimensionOf(prepared[i]);
        const l = m.get(d);
        if (l) l.push(i);
        else m.set(d, [i]);
      }
      return m;
    };
    const fd = byDim(F);
    const qd = byDim(Q);
    const anyF = fd.get("any") ?? [];
    const anyQ = qd.get("any") ?? [];
    const run = (fs: number[], qs: number[]) => {
      for (const f of fs) {
        for (const q of qs) {
          if (f === q) continue;
          seen++;
          if (seen <= skip) continue;
          position(seen - 1);
          tick();
          if (metEarlier(f, q, key)) continue;
          // met in both directions under this key: visit once
          if (f > q && filedKeys[q].has(key) && queryKeys[f].has(key)) continue;
          visit(Math.min(f, q), Math.max(f, q));
        }
      }
    };
    for (const [d, fs] of fd) {
      if (d === "any") continue;
      run(fs, qd.get(d) ?? []);
      run(fs, anyQ);
    }
    for (const [d, qs] of qd) {
      if (d === "any") continue;
      run(anyF, qs);
    }
    run(anyF, anyQ);
  }
}

const CURSOR_SEP = "\u0001";

/** Thrown by findPairs when time or work runs out. `partial` holds the pairs found until then. */
export class PairingStopped extends Error {
  partial: PairCandidate[];
  /** The bucket the next run should start at (the one that was running when time ran out, or the one after it when the pair limit was hit); null to start over. */
  resumeAt: string | null;
  /** How many candidate pairs were looked at. */
  work: number;
  constructor(message: string, partial: PairCandidate[] = [], resumeAt: string | null = null, work = 0) {
    super(message);
    this.partial = partial;
    this.resumeAt = resumeAt;
    this.work = work;
  }
}

const sortPairs = (out: PairCandidate[]) =>
  out.sort((x, y) => x.a.pageKey.localeCompare(y.a.pageKey) || x.b.pageKey.localeCompare(y.b.pageKey) || x.a.quoteOffset - y.a.quoteOffset || x.b.quoteOffset - y.b.quoteOffset);

/** Lines up facts about the same thing and returns the pairs whose values differ. */
export function findPairs(facts: PairFact[], opts: FindPairsOptions = {}): PairCandidate[] {
  const prepared = facts.filter((f) => f.norm !== null).map(prepare);
  const out: PairCandidate[] = [];
  const levels = new Set(opts.levels ?? ["strict", "loose"]);
  const maxWork = opts.maxWork ?? 400_000_000;
  const maxPairs = opts.maxPairs ?? 50_000;
  let work = 0;
  let fresh = 0;
  let here: string | null = null;
  let after: string | null = null;
  let inside = 0;
  const onBucket = (key: string, next: string | null) => {
    here = key;
    after = next;
  };
  const position = (n: number) => {
    inside = n;
  };
  const cursor = () => (here === null ? null : inside > 0 ? `${here}${CURSOR_SEP}${inside}` : here);
  // The work limit is checked at every candidate; the clock only now and then, since reading it costs more than a comparison.
  const tick = (now = false) => {
    if (!now) {
      if (work >= maxWork) throw new PairingStopped(`pairing stopped after ${maxWork} candidate pairs; the pairs found so far are kept`, sortPairs(out), cursor(), work);
      work++;
    }
    if ((now || (work & 1023) === 0) && opts.shouldStop?.()) throw new PairingStopped("pairing stopped at the deadline", sortPairs(out), cursor(), work);
  };
  const visit = (i: number, j: number) => {
    const A = prepared[i];
    const B = prepared[j];
    const fa = A.fact;
    const fb = B.fact;
    if (fa.pageKey === fb.pageKey) {
      // Facts from one table row or one sentence are the row's own columns, not two statements.
      if (fa.snippet !== undefined && fa.snippet === fb.snippet) return;
      if (Math.abs(fa.quoteOffset - fb.quoteOffset) < SAME_PAGE_MIN_DISTANCE) return;
      if (fa.quote === fb.quote) return;
    }
    // "30 per minute for all endpoints except search" does not contradict "10 per minute for search".
    if (((A.hasException && exceptionOnValue(fa)) || (B.hasException && exceptionOnValue(fb))) && !(isContained(A.subject, B.subject) && isContained(B.subject, A.subject))) return;
    let rel = related(A, B);
    if (!rel && levels.has("candidate")) rel = candidateRelated(A, B);
    if (!rel || !levels.has(rel.level)) return;
    const cmp = compareQuantities(fa.norm!, fb.norm!);
    if (cmp === "same" || cmp === "incomparable") return;
    const wording = isUnitWordingPair({ valueText: fa.valueText, unit: fa.unit }, { valueText: fb.valueText, unit: fb.unit });
    const [a, b] = fa.pageKey <= fb.pageKey ? [fa, fb] : [fb, fa];
    // The limit is hit only by a pair that does not fit: a site with exactly the limit finishes as a normal run.
    const isNew = !opts.known?.has(pairIdentity(fa, fb));
    if (isNew && fresh >= maxPairs) throw new PairingStopped(`pairing stopped after ${maxPairs} new pairs; the pairs found so far are kept`, sortPairs(out), cursor(), work);
    if (isNew) fresh++;
    out.push({ a, b, kind: wording ? "unit_wording" : "differs", level: rel.level, note: rel.why });
  };
  forEachCandidate(prepared, opts, visit, tick, onBucket, position);
  return sortPairs(out);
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

/**
 * The closest candidates, for a site where the strict rules found no pair: facts on different pages whose subject and attribute
 * share words, that are measured in the same kind of unit and whose numbers differ. Strongest word overlap first. The jury
 * decides them like any other pair; they only make sure it has something to decide.
 */
export function closestPairs(facts: PairFact[], count = 3, known: Set<string> = new Set()): PairCandidate[] {
  const prepared = facts.filter((f) => f.norm !== null).slice(0, 1500).map((f) => ({ f, t: tokens(`${f.subject} ${f.attribute}`), h: (f.headingPath ?? []).join(" > ") }));
  const scored: { a: PairFact; b: PairFact; score: number }[] = [];
  for (let i = 0; i < prepared.length; i++) {
    for (let j = i + 1; j < prepared.length; j++) {
      const A = prepared[i], B = prepared[j];
      // two pages, or two different sections of one page, count as different places
      if (A.f.pageKey === B.f.pageKey && !(A.h && B.h && A.h !== B.h)) continue;
      if (A.f.snippet && A.f.snippet === B.f.snippet) continue;
      if (known.has(pairIdentity(A.f, B.f))) continue;
      const shared = [...A.t].filter((x) => B.t.has(x)).length;
      if (shared === 0) continue;
      const cmp = compareQuantities(A.f.norm!, B.f.norm!);
      if (cmp === "same") continue;
      // facts in different units still go to the jury when they share attribute words, after the ones that compare directly
      scored.push({ a: A.f, b: B.f, score: (shared / (A.t.size + B.t.size - shared)) * (cmp === "incomparable" ? 0.5 : 1) });
    }
  }
  scored.sort((x, y) => y.score - x.score || Number(x.a.id) - Number(y.a.id));
  const out: PairCandidate[] = [];
  const usedFacts = new Set<string>();
  for (const s of scored) {
    if (out.length >= count) break;
    if (usedFacts.has(String(s.a.id)) || usedFacts.has(String(s.b.id))) continue;
    usedFacts.add(String(s.a.id));
    usedFacts.add(String(s.b.id));
    const wording = isUnitWordingPair({ valueText: s.a.valueText, unit: s.a.unit }, { valueText: s.b.valueText, unit: s.b.unit });
    out.push({ a: s.a, b: s.b, kind: wording ? "unit_wording" : "differs", level: "candidate", note: "the closest facts in two places that use the same words and unit, put to the jury because the strict rules found no pair" });
  }
  return out;
}
