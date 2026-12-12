// Where a fact's own number sits in its quote, found by code alone (never by the order a model listed its facts in). Two facts
// can share one quote and one number ("100 requests per minute and 100 MB of storage"); the one whose unit follows the number
// owns that occurrence. When the unit does not settle it, the table column or the nearest attribute words do.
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

const wordsOf = (s: string) => (s.toLowerCase().match(/[a-z]{4,}/g) ?? []).filter((w) => !["that", "this", "with", "from", "their", "which", "each", "plan", "tier"].includes(w));

function cellIndex(nq: string, at: number): number {
  return nq.slice(0, at).split(" | ").length - 1;
}

function candidates(nq: string, f: PlaceInput): { spots: number[]; settled: boolean } {
  const v = parseValueText(f.valueText);
  if (!v) return { spots: [], settled: true };
  const hits = [...nq.matchAll(NUMBER)].filter((m) => Number(m[0].replace(/,/g, "")) === v.lo);
  if (hits.length === 0) return { spots: [], settled: true };
  const scored = hits.map((m) => ({ at: m.index!, score: unitScore(nq.slice(m.index! + m[0].length), m[0], f) }));
  const best = Math.max(...scored.map((h) => h.score));
  let pick = scored.filter((h) => h.score === best).map((h) => h.at);
  if (pick.length === 1) return { spots: pick, settled: true };

  // a table row: the cell under the column the fact's scope names
  const cells = nq.split(" | ");
  const header = (f.tableHeader ?? "").toLowerCase().split(" | ").map((c) => c.trim());
  const scope = (f.scope ?? "").toLowerCase().trim();
  if (cells.length > 1 && header.length === cells.length && scope) {
    const byColumn = pick.filter((at) => {
      const h = header[cellIndex(nq, at)] ?? "";
      return h !== "" && (scope.includes(h) || h.includes(scope));
    });
    if (byColumn.length === 1) return { spots: byColumn, settled: true };
    if (byColumn.length > 1) pick = byColumn;
  }

  // prose: each word of the fact's own attribute or subject belongs to the occurrence it stands closest to (measured from the edge
  // of "number unit"); the occurrence that owns the most of the fact's words, and then stands nearest them, is the fact's own
  const words = [...new Set([...wordsOf(f.attribute), ...wordsOf(f.subject ?? "")])];
  const spans = pick.map((at) => ({ at, end: at + (/^\S+(?:\s+\S+)?/.exec(nq.slice(at))?.[0].length ?? 1) }));
  const dist = (w: number, h: { at: number; end: number }) => (w < h.at ? h.at - w : Math.max(0, w - h.end));
  const owned = spans.map(() => ({ n: 0, d: 0 }));
  for (const w of words) {
    for (const m of nq.matchAll(new RegExp(`\\b${w}`, "g"))) {
      const ds = spans.map((h) => dist(m.index!, h));
      const best = Math.min(...ds);
      const owners = ds.flatMap((d, i) => (d === best ? [i] : []));
      if (owners.length === 1) {
        owned[owners[0]].n++;
        owned[owners[0]].d += best;
      }
    }
  }
  if (owned.some((o) => o.n > 0)) {
    const top = Math.max(...owned.map((o) => o.n));
    const lead = owned.flatMap((o, i) => (o.n === top ? [i] : []));
    const nearest = Math.min(...lead.map((i) => owned[i].d));
    const winners = lead.filter((i) => owned[i].d === nearest);
    if (winners.length === 1) return { spots: [spans[winners[0]].at], settled: true };
    pick = winners.map((i) => spans[i].at);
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
