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
}

export type PairKind = "differs" | "unit_wording";
export type MatchLevel = "strict" | "loose";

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
  if (w.length > 4 && /(ses|xes|ches|shes)$/.test(w)) return w.slice(0, -2);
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
}

function prepare(f: PairFact): Prepared {
  const subject = tokens(f.subject);
  const attribute = tokens(f.attribute);
  const topic = new Set([...subject, ...attribute]);
  const polarity = new Set([...topic].filter((t) => t === "maximum" || t === "minimum"));
  return { fact: f, subject, attribute, topic, scope: tokens(f.scope, GENERIC_SCOPE), polarity };
}

type ScopeVerdict = "match" | "both-empty" | "one-empty" | "conflict";

function scopeVerdict(a: Prepared, b: Prepared): ScopeVerdict {
  if (a.scope.size === 0 && b.scope.size === 0) return "both-empty";
  if (a.scope.size === 0 || b.scope.size === 0) return "one-empty";
  return intersectionSize(a.scope, b.scope) > 0 ? "match" : "conflict";
}

/** Facts on one page are paired only when they are not from the same table or paragraph. */
const SAME_PAGE_MIN_DISTANCE = 1500;

function related(a: Prepared, b: Prepared): { level: MatchLevel; why: string } | null {
  // A maximum and a minimum are different facts.
  if (a.polarity.size > 0 && b.polarity.size > 0 && intersectionSize(a.polarity, b.polarity) === 0) return null;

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
  if (!contained && !similar) return null;

  const strict = contained && (scope === "match" || scope === "both-empty");
  const why = `${contained ? "same subject and attribute" : "similar subject and attribute"}; scope ${scope.replace("-", " ")}`;
  return { level: strict ? "strict" : "loose", why };
}

export interface FindPairsOptions {
  /** Keep only candidates of these levels. Default: both. */
  levels?: MatchLevel[];
}

/** Lines up facts about the same thing and returns the pairs whose values differ. */
export function findPairs(facts: PairFact[], opts: FindPairsOptions = {}): PairCandidate[] {
  const prepared = facts.filter((f) => f.norm !== null).map(prepare);
  const out: PairCandidate[] = [];
  const levels = new Set(opts.levels ?? ["strict", "loose"]);
  for (let i = 0; i < prepared.length; i++) {
    for (let j = i + 1; j < prepared.length; j++) {
      const A = prepared[i];
      const B = prepared[j];
      const fa = A.fact;
      const fb = B.fact;
      if (fa.pageKey === fb.pageKey) {
        if (Math.abs(fa.quoteOffset - fb.quoteOffset) < SAME_PAGE_MIN_DISTANCE) continue;
        if (fa.quote === fb.quote) continue;
      }
      const rel = related(A, B);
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
