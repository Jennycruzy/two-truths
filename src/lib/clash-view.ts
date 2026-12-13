// How a stored clash is shown: one fact per quote, duplicate cards grouped, and the state a card is in
// (full red, awaiting a hand check, checked by hand, grey).
import type { ClashSide, ClashView } from "./store.ts";
import { splitAtValue } from "./quote-view.ts";

const cellsOf = (row: string) => row.split(" | ").map((c) => c.trim());
const fold = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

export interface OneFact {
  /** A single fact in a line: row label, column header and cell. */
  line: string;
  /** The whole quote, set when the line is a cut-down table row. */
  whole: string | null;
  /** The table columns the line came from, when the quote is from a table: shows which plan or column a value belongs to. */
  columns: string | null;
}

/**
 * A table row holds a value per column. A card shows the one the fact came from: the row label, the column header
 * and that cell. A quote that is not a row is already one fact and is returned as it is.
 */
export function oneFact(quote: string, tableHeader: string | null | undefined, value: string | null, scope: string | null): OneFact {
  const cells = cellsOf(quote);
  const v = fold(value ?? "");
  const columns = tableHeader && cellsOf(tableHeader).length >= 2 ? cellsOf(tableHeader).join(" | ") : null;
  if (cells.length < 3 || !v) return { line: quote, whole: null, columns };
  const hits = cells.map((c, i) => (i > 0 && fold(c).includes(v) ? i : -1)).filter((i) => i > 0);
  if (hits.length === 0) return { line: quote, whole: null, columns };
  const header = tableHeader ? cellsOf(tableHeader) : [];
  const aligned = header.length === cells.length;
  let idx = hits[0];
  if (hits.length > 1 && aligned && scope) {
    const want = fold(scope);
    const byScope = hits.find((i) => want.includes(fold(header[i])) || fold(header[i]).includes(want));
    if (byScope) idx = byScope;
  }
  const label = cells[0];
  const head = aligned ? header[idx] : "";
  const line = head && fold(head) !== fold(label) ? `${label} · ${head}: ${cells[idx]}` : `${label}: ${cells[idx]}`;
  return { line, whole: quote, columns };
}

export const sideLine = (s: ClashSide): OneFact => oneFact(s.quote, s.tableHeader, s.value, s.scope);

export type CardState = "red" | "awaiting" | "checked" | "grey" | "not_clash";

/**
 * A red is a full red on a visitor's live scan. On a saved edition it stays "awaiting hand check" until a person
 * confirms it. A card a person ruled out is grey with their note.
 */
export function cardState(c: Pick<ClashView, "verdict" | "handChecked" | "checkedNotClash">, edition: boolean): CardState {
  if (c.checkedNotClash) return "not_clash";
  if (c.verdict === "grey") return "grey";
  if (c.handChecked) return "checked";
  return edition ? "awaiting" : "red";
}

export const notClashNote = (note: string | null): string => `checked by hand: not a clash — ${note ?? ""}`.trim();

/** The value as code reads it (number and unit after conversion); the model's wording only when code has none. */
const valueKey = (s: ClashSide) => (s.valueNorm != null ? `n:${s.valueNorm}|${s.unitNorm ?? ""}` : `t:${fold(`${s.value ?? ""} ${s.unit ?? ""}`)}`);
/**
 * A side is a fact row: the same fact id. Two facts that share a quote ("logs and metrics are both kept 7 days"; the Free and Pro
 * cells of one table row) are two sides, as are two rows with the same value on one page. Only when a view carries no fact id
 * (a card built by hand) does the page, quote and value stand in.
 */
const sideKey = (s: ClashSide) => (s.factId != null ? `f${s.factId}` : `${s.url}|${fold(s.quote)}|${valueKey(s)}`);

export interface ClashGroup {
  /** The card with the most votes in favour: its votes and fix wording are shown. */
  lead: ClashView;
  members: ClashView[];
  /** The side with more pages behind it, then the side with fewer. */
  majority: ClashSide[];
  minority: ClashSide[];
}

/**
 * Cards that share one side (the very same fact row) and have the same value on the other side say one thing and are
 * shown once, whatever the model called the subject or attribute on each card:
 * "2 pages say 3 days, 1 page says 7 days". Only red cards are grouped, and only when the group holds exactly two values.
 */
export function groupReds(clashes: ClashView[]): ClashGroup[] {
  const reds = clashes.filter((c) => c.verdict === "red");
  const parent = reds.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let i = 0; i < reds.length; i++) {
    for (let j = i + 1; j < reds.length; j++) {
      const [x, y] = [reds[i], reds[j]];
      const shared =
        (sideKey(x.a) === sideKey(y.a) && valueKey(x.b) === valueKey(y.b)) ||
        (sideKey(x.a) === sideKey(y.b) && valueKey(x.b) === valueKey(y.a)) ||
        (sideKey(x.b) === sideKey(y.a) && valueKey(x.a) === valueKey(y.b)) ||
        (sideKey(x.b) === sideKey(y.b) && valueKey(x.a) === valueKey(y.a));
      if (shared) parent[find(i)] = find(j);
    }
  }
  const comps = new Map<number, ClashView[]>();
  reds.forEach((c, i) => comps.set(find(i), [...(comps.get(find(i)) ?? []), c]));
  const groups: ClashGroup[] = [];
  for (const members of comps.values()) {
    const byValue = new Map<string, Map<string, ClashSide>>();
    for (const c of members) {
      for (const s of [c.a, c.b]) {
        const m = byValue.get(valueKey(s)) ?? new Map<string, ClashSide>();
        m.set(sideKey(s), s);
        byValue.set(valueKey(s), m);
      }
    }
    const lead = [...members].sort((x, y) => y.agreeing - x.agreeing || x.id - y.id)[0];
    if (members.length > 1 && byValue.size === 2) {
      const [first, second] = [...byValue.values()].map((m) => [...m.values()]).sort((x, y) => y.length - x.length);
      groups.push({ lead, members, majority: first, minority: second });
    } else {
      for (const c of members) groups.push({ lead: c, members: [c], majority: [c.a], minority: [c.b] });
    }
  }
  return groups.sort((x, y) => y.lead.agreeing - x.lead.agreeing || x.lead.id - y.lead.id);
}

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

/** "2 pages say 3 days · 1 page says 7 days" */
export function groupHeadline(g: ClashGroup): string {
  const v = (s: ClashSide) => {
    const value = (s.value ?? "").trim();
    const unit = (s.unit ?? "").trim();
    // A value the model wrote as "3 days" already carries its unit.
    return unit && !value.toLowerCase().endsWith(unit.toLowerCase()) ? `${value} ${unit}` : value;
  };
  const pages = (sides: ClashSide[]) => new Set(sides.map((s) => s.url)).size;
  const [m, n] = [pages(g.majority), pages(g.minority)];
  return `${m} ${plural(m, "page says", "pages say")} ${v(g.majority[0])} · ${n} ${plural(n, "page says", "pages say")} ${v(g.minority[0])}`;
}

/** The card's fact in plain words, with the scope when both quotes share one. */
export const plainTitle = (c: Pick<ClashView, "subject" | "attribute" | "a" | "b">): string =>
  `${c.subject}: ${c.attribute}${c.a.scope && c.a.scope === c.b.scope ? ` (${c.a.scope})` : ""}`;

/** "7 days" from a side's value and unit, without saying the unit twice. */
export const valueText = (x: { value: string | null; unit: string | null }): string => {
  const value = (x.value ?? "").trim();
  const unit = (x.unit ?? "").trim();
  return unit && !value.toLowerCase().endsWith(unit.toLowerCase()) ? `${value} ${unit}`.trim() : value;
};

/** A red card that is shown to people and agents by default: a person checked it by hand, or all three models agreed. */
export const isSolidRed = (c: Pick<ClashView, "verdict" | "handChecked" | "checkedNotClash" | "strength">): boolean =>
  c.verdict === "red" && !c.checkedNotClash && (c.handChecked || c.strength === "3of3");

export interface FixOption {
  page: "A" | "B";
  title: string;
  url: string;
  /** The scope the line belongs to (a plan, a product), kept with the wording. */
  scope: string | null;
  /** The line as it would read if this page were the one to change. */
  wording: string;
}

const sameUnit = (a: string | null, b: string | null) => (a ?? "").trim().toLowerCase().replace(/s$/, "") === (b ?? "").trim().toLowerCase().replace(/s$/, "");

/**
 * What each page's line would say if that page were the one to change: the same line, with only its number swapped for the other
 * page's. Nothing else moves, so a table row keeps its row and column and a quote keeps its plan. Neither page is presumed
 * right: both options are given, because the docs themselves do not say which is current.
 */
export function fixOptions(c: Pick<ClashView, "a" | "b">): FixOption[] {
  const out: FixOption[] = [];
  for (const [page, mine, other] of [["A", c.a, c.b], ["B", c.b, c.a]] as const) {
    const q = splitAtValue(sideLine(mine).line, mine.value);
    if (!q.hit || other.value == null) continue;
    let after = q.after;
    let replacement = other.value;
    const unit = (mine.unit ?? "").trim();
    // keep the unit after the number when both say the same unit ("7-day" becomes "3-day"); otherwise swap number and unit together
    if (!sameUnit(mine.unit, other.unit)) {
      const m = unit ? after.match(new RegExp(`^[\\s-]?${unit.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "i")) : null;
      if (m) after = after.slice(m[0].length);
      replacement = valueText(other);
    }
    const wording = `${q.before}${replacement}${after}`;
    // the scope is shown beside the wording only when the wording does not already carry it ("Free · Retention: 7 days" needs no "Free" next to it)
    const carries = !!mine.scope && fold(wording).includes(fold(mine.scope.replace(/\s+plan$/i, "")));
    out.push({ page, title: mine.title ?? "Page", url: mine.url, scope: carries ? null : mine.scope, wording });
  }
  return out;
}
