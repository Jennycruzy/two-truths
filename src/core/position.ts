// Where a fact's own number sits in its quote, found by code alone (never by the order a model listed its facts in). Two facts
// can share one quote and one number ("100 requests per minute and 100 MB of storage"); the one whose unit follows the number
// owns that occurrence. When the unit does not settle it, the table column or the nearest attribute words do.
import { normaliseFactValue, parseValueText } from "./units.ts";

// A number, with a glued k or M suffix ("125k", "2M") but not a unit that starts with those letters ("5MB").
const NUMBER = /\d+(?:,\d{3})*(?:\.\d+)?(?:[kKmM](?![a-zA-Z]))?/g;
const valueOf = (hit: string): number[] => {
  const m = /^(\d+(?:,\d{3})*(?:\.\d+)?)([kKmM])?$/.exec(hit)!;
  const n = Number(m[1].replace(/,/g, ""));
  return m[2] ? [n * (m[2].toLowerCase() === "k" ? 1e3 : 1e6), n] : [n];
};

/** The quote as the key writes it: lower case, runs of spaces made one. */
export const foldQuote = (q: string): string => q.toLowerCase().replace(/\s+/g, " ");

export interface PlaceInput {
  quote: string;
  valueText: string;
  unit: string;
  unitNorm: string | null;
  attribute: string;
  subject?: string;
  scope?: string;
  /** The header of the table the quote came from, when it is a row. */
  tableHeader?: string | null;
}

export interface Placement {
  /** 1 plus the offset of the fact's number in the folded quote; 0 when the quote holds no such number. */
  pos: number;
  /** 0 when code settled which occurrence is the fact's own; -1 when two or more fit equally and nothing in the text tells them apart. */
  occ: number;
}

const ALIASES: Record<string, string> = {
  megabyte: "mb", megabytes: "mb", kilobyte: "kb", kilobytes: "kb", gigabyte: "gb", gigabytes: "gb", terabyte: "tb", terabytes: "tb",
  millisecond: "ms", milliseconds: "ms", second: "s", seconds: "s", sec: "s", secs: "s", minute: "min", minutes: "min", mins: "min",
  hour: "h", hours: "h", hr: "h", hrs: "h", day: "d", days: "d", month: "mo", months: "mo", year: "y", years: "y", week: "w", weeks: "w",
};
const singular = (w: string) => (w.length > 3 && w.endsWith("s") && !(w in ALIASES) ? w.slice(0, -1) : w);

/** A unit written one way: "megabytes" and "MB" are the same, "per month" and "/month" are the same, a plural is its singular. */
export function canonUnit(text: string): string {
  const t = text.toLowerCase().replace(/\bper\b/g, "/").replace(/\s*\/\s*/g, "/").replace(/[^a-z/\s]/g, "").trim();
  return t.split("/").map((part) => part.trim().split(/\s+/).filter(Boolean).map((w) => ALIASES[w] ?? singular(w)).join(" ")).join("/").replace(/^\/$/, "");
}

/** How well the words right after a number are the fact's unit: 3 the unit itself (a whole token or alias, same rate form), 2 the same unit by what code makes of them, 1 a fact with no unit and none follows, 0 no. */
function unitScore(after: string, token: string, f: PlaceInput): number {
  const follow = after.replace(/^\s+/, "");
  const words = follow.slice(0, 60).split(/\s+/).map((w) => w.replace(/[,;:.)(]+$/g, "")).filter(Boolean);
  const hasUnit = f.unit.trim() !== "";
  if (!hasUnit && !f.unitNorm) return words.length === 0 || !/^[a-z/]/.test(follow) ? 1 : 0;
  const want = canonUnit(f.unit);
  // the unit may be glued to the number ("5MB") or follow a slash ("100/min")
  const lead = /^[a-z]+/.exec(follow);
  if (hasUnit && want) {
    const cands: string[] = [];
    for (let k = 1; k <= 4 && k <= words.length; k++) cands.push(words.slice(0, k).join(" "));
    if (follow.startsWith("/")) for (let k = 1; k <= 3 && k <= words.length; k++) cands.push(words.slice(0, k).join(" "));
    if (lead) cands.push(lead[0]);
    if (cands.some((c) => canonUnit(c) === want)) return 3;
  }
  if (f.unitNorm) {
    for (let k = 1; k <= 3 && k <= words.length; k++) {
      if (normaliseFactValue(token, words.slice(0, k).join(" "), f.attribute)?.unit === f.unitNorm) return 2;
    }
  }
  return 0;
}

const SKIP = new Set(["that", "this", "with", "from", "their", "which", "each", "plan", "tier", "the", "and", "for", "per", "are", "its", "all", "any", "can", "not", "use", "too", "has", "have", "was", "you", "one", "limit", "limits", "timeout", "timeouts", "maximum", "default", "duration"]);
const wordsOf = (s: string) => (s.toLowerCase().match(/[a-z]{3,}/g) ?? []).filter((w) => !SKIP.has(w));

/**
 * A whole word with its plural forms: "function" finds "functions", "process" finds "processes", "policy" finds "policies",
 * "access" finds "accesses", and "pro" never finds "production".
 */
const wordRe = (w: string, flags = ""): RegExp => {
  const bases = new Set([w, w.replace(/s$/, ""), w.replace(/es$/, ""), w.replace(/ies$/, "y")]);
  const forms = new Set<string>();
  for (const b of bases) {
    if (b.length < 3) continue;
    forms.add(b);
    forms.add(`${b}s`);
    forms.add(`${b}es`);
    if (b.endsWith("y")) forms.add(`${b.slice(0, -1)}ies`);
  }
  return new RegExp(`\\b(?:${[...forms].join("|")})\\b`, flags);
};

/** The words of a header cell or a scope, case-folded; a column matches a scope by whole words, never by part of one ("pro" is not "production"). */
const tokensOf = (t: string): string[] => (t.toLowerCase().match(/[a-z0-9]+/g) ?? []).map((w) => (w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w));

function cellIndex(nq: string, at: number): number {
  return nq.slice(0, at).split(" | ").length - 1;
}

function candidates(nq: string, f: PlaceInput): { spots: number[]; settled: boolean } {
  const v = parseValueText(f.valueText);
  if (!v) return { spots: [], settled: true };
  const hits = [...nq.matchAll(NUMBER)].filter((m) => valueOf(m[0]).includes(v.lo));
  if (hits.length === 0) return { spots: [], settled: true };
  const scored = hits.map((m) => ({ at: m.index!, score: unitScore(nq.slice(m.index! + m[0].length), m[0], f) }));
  const best = Math.max(...scored.map((h) => h.score));
  let pick = scored.filter((h) => h.score === best).map((h) => h.at);
  if (pick.length === 1) return { spots: pick, settled: true };

  // a number that follows "above", "over" or "more than" marks where something else begins (a price per extra bucket), not the limit itself
  const notThreshold = pick.filter((at) => !/(?:above|over|more than|exceeding|exceeds|beyond|greater than)\s*$/.test(nq.slice(Math.max(0, at - 16), at)));
  if (notThreshold.length > 0 && notThreshold.length < pick.length) pick = notThreshold;
  if (pick.length === 1) return { spots: pick, settled: true };

  // the number written as the fact wrote it ("125k" against "125,000") when only one place is written that way
  const written = f.valueText.replace(/\s+/g, "").toLowerCase();
  const literal = pick.filter((at) => nq.slice(at).replace(/\s+/g, "").startsWith(written));
  if (literal.length === 1) return { spots: literal, settled: true };

  // a table row: the cell under the column the fact's scope names
  const cells = nq.split(" | ");
  const header = (f.tableHeader ?? "").toLowerCase().split(" | ").map((c) => c.trim());
  const scope = (f.scope ?? "").toLowerCase().trim();
  if (cells.length > 1 && header.length === cells.length && scope) {
    const byColumn = pick.filter((at) => {
      const h = header[cellIndex(nq, at)] ?? "";
      if (h === "") return false;
      const [ht, st] = [tokensOf(h), tokensOf(scope)];
      // whole words, either way round: scope "Free" under "Free plan", or header "Pro" under scope "Pro plan limits"
      return h === scope || (st.length > 0 && st.every((t) => ht.includes(t))) || (ht.length > 0 && ht.every((t) => st.includes(t)));
    });
    if (byColumn.length === 1) return { spots: byColumn, settled: true };
    if (byColumn.length > 1) pick = byColumn;
  }

  // prose: inside its own clause (clauses end at "," ";" "." and, while, whereas, but or a table cell; never inside a number such as
  // "125,000" or "2.5"), the fact's own attribute and scope words decide, whether they come before or after the number. A word
  // that stands in every candidate's clause (a subject both clauses share) carries no weight. The subject's words are asked only
  // when the attribute and scope leave the choice open.
  const cuts = [...nq.matchAll(/[;|]|(?<!\d)[,.]|[,.](?!\d)|\b(?:and|while|whereas|but)\b/g)].map((m) => m.index!);
  const clauseOf = (i: number) => cuts.filter((c) => c < i).length;
  // a label that opens the sentence ("Free plan: ...") speaks for every clause after it, so its words tell the clauses apart by nothing
  const colon = nq.indexOf(":");
  const label = colon >= 0 && colon < Math.min(...pick) ? nq.slice(0, colon) : "";
  const inClause = (w: string, c: number) => [...nq.matchAll(wordRe(w, "g"))].some((m) => clauseOf(m.index!) === c);
  const clauses = pick.map(clauseOf);
  const decide = (words: string[]): number[] | null => {
    const told = words.filter((w) => !wordRe(w).test(label) && !clauses.every((c) => inClause(w, c)));
    const score = clauses.map((c) => told.filter((w) => inClause(w, c)).length);
    const top = Math.max(0, ...score);
    if (top === 0) return null;
    const winners = pick.filter((_, i) => score[i] === top);
    return winners;
  };
  // Words that name what the number is about come first: the subject and scope words that stand in one clause and not the other
  // (a subject that opens the whole sentence, before the first number, speaks for every clause and only breaks a tie at the end).
  // Then the attribute words. When the two point at different clauses nothing in the text settles it, and the fact is marked.
  const opening = clauseOf(Math.min(...pick)) === 0 ? nq.slice(0, Math.min(...pick)) : "";
  const named = [...new Set([...wordsOf(f.subject ?? ""), ...wordsOf(f.scope ?? "")])];
  const inOpening = (w: string) => wordRe(w).test(opening);
  const bySubject = decide(named.filter((w) => !inOpening(w)));
  const byAttribute = decide(wordsOf(f.attribute));
  if (bySubject && byAttribute) {
    const agree = bySubject.length === 1 && byAttribute.length === 1 && bySubject[0] === byAttribute[0];
    return agree ? { spots: bySubject, settled: true } : { spots: [bySubject[0]], settled: false };
  }
  const own = bySubject ?? byAttribute ?? decide(named.filter(inOpening));
  if (own) {
    if (own.length === 1) return { spots: own, settled: true };
    pick = own;
  }
  return { spots: pick, settled: false };
}

/**
 * The own occurrence of every fact in a list. Each fact is placed on its own, from its own text and unit; the order of the list
 * changes nothing. A fact that two or more occurrences fit equally is marked (occ -1) and its check is kept apart by its wording.
 */
export function placeFacts(items: PlaceInput[]): Placement[] {
  return items.map((f) => {
    const { spots, settled } = candidates(foldQuote(f.quote), f);
    if (spots.length === 0) return { pos: 0, occ: 0 };
    return { pos: spots[0] + 1, occ: settled ? 0 : -1 };
  });
}
