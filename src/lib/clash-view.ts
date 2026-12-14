// How a stored clash is shown: one fact per quote, duplicate cards grouped, and the state a card is in
// (full red, awaiting a hand check, checked by hand, grey).
import { fmtNumbers, showText, unescapeMd } from "./quote-view.ts";
import type { ClashSide, ClashView } from "./store.ts";
import { canonUnit, foldQuote, placeFacts } from "../core/position.ts";
import { normalizeUnit, parseValueText } from "../core/units.ts";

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
export function oneFact(rawQuote: string, rawHeader: string | null | undefined, value: string | null, scope: string | null): OneFact {
  // escapes the Markdown source carries ("\\$15") are not shown, and numbers get their separators; the stored quote keeps its text
  const f = factLine(showText(rawQuote), rawHeader == null ? rawHeader : showText(rawHeader), value == null ? value : showText(value), scope);
  return f;
}

/** The same, on text as it is stored: used to find where a number sits, never shown. */
export const storedLine = (quote: string, header: string | null | undefined, value: string | null, scope: string | null): OneFact => factLine(quote, header, value, scope);

function factLine(quote: string, tableHeader: string | null | undefined, value: string | null, scope: string | null): OneFact {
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

/** A side as a reader sees it: the page and the quote. */
// a table row holds a value per column: two cells of one row are two facts, so the value is part of the side; a sentence is one side whatever values were read from it
const readerSide = (s: ClashSide) => `${s.url}|${fold(s.quote)}${s.quote.split(" | ").length >= 3 ? `|${valueKey(s)}` : ""}`;

/** The same two quotes (each on its page), in either order: one card to a reader, whatever fact rows or values they were read as. */
export const twinKey = (c: Pick<ClashView, "a" | "b">): string => [readerSide(c.a), readerSide(c.b)].sort().join("~~");

/** Cards a reader sees: twins are one card (the one a person ruled on, else the one with the most votes, else the lowest id). */
export function uniqueCards<T extends ClashView>(cards: T[]): T[] {
  const best = new Map<string, T>();
  // a twin read with the facts' own numbers shows before a twin read with a word ("Unlimited") for one side
  const numeric = (c: ClashView) => [c.a, c.b].filter((s) => s.valueNorm != null && Number.isFinite(s.valueNorm) && /\d/.test(s.value ?? "")).length;
  const rank = (c: ClashView) => (c.checkedNotClash || c.handChecked ? 1 : 0) * 10000 + numeric(c) * 1000 + c.agreeing;
  for (const c of cards) {
    const k = twinKey(c);
    const had = best.get(k);
    if (!had || rank(c) > rank(had) || (rank(c) === rank(had) && c.id < had.id)) best.set(k, c);
  }
  return cards.filter((c) => best.get(twinKey(c)) === c);
}

/** The cards that are twins of this one (including itself), by id. */
export const twinIds = (cards: ClashView[], c: ClashView): number[] => cards.filter((x) => twinKey(x) === twinKey(c)).map((x) => x.id);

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
  const allReds = clashes.filter((c) => c.verdict === "red");
  // twins are one card: the groups are built from one of each, and every twin is listed among the group's members
  const reds = uniqueCards(allReds);
  const twinsOf = (c: ClashView) => allReds.filter((x) => twinKey(x) === twinKey(c));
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
    // the card shows the pair whose two values are the facts' own numbers; a twin read with a word for a value comes after it
    const numeric = (m: ClashView) => [m.a, m.b].filter((s) => s.valueNorm != null && /\d/.test(s.value ?? "")).length;
    const lead = [...members].sort((x, y) => numeric(y) - numeric(x) || y.agreeing - x.agreeing || x.id - y.id)[0];
    if (members.length > 1 && byValue.size === 2) {
      const [first, second] = [...byValue.values()].map((m) => [...m.values()]).sort((x, y) => y.length - x.length);
      groups.push({ lead, members: members.flatMap(twinsOf), majority: first, minority: second });
    } else {
      for (const c of members) groups.push({ lead: c, members: twinsOf(c), majority: [c.a], minority: [c.b] });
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
  const value = fmtNumbers(unescapeMd((x.value ?? "").trim()), 4);
  const unit = (x.unit ?? "").trim();
  // money is written as money: "100.00" in USD is "$100.00", and "1 USD" is "$1"
  const usd = /^(?:USD|US\$|\$|US dollars?|dollars?)$/i;
  const trailingUsd = /^\$?\s*([\d.,]+)\s*(?:USD|US\$|dollars?)?$/i.exec(value);
  if (trailingUsd && (usd.test(unit) || (unit === "" && /USD|\$/i.test(value)))) return `$${trailingUsd[1]}`;
  return unit && !value.toLowerCase().endsWith(unit.toLowerCase()) ? `${value} ${unit}`.trim() : value;
};

/** A name for a page that is never "Page" and never a bare slug: its title, or the path of its address in title case. */
export function pageLabel(title: string | null | undefined, url: string): string {
  const t = (title ?? "").trim();
  const slugLike = !t || (/^[a-z0-9 ._/-]+$/.test(t) && !/[A-Z]/.test(t)) || /\.(txt|md|json|ya?ml)$/i.test(t) || /^llms/i.test(t);
  if (!slugLike) return t;
  let path = "";
  let host = "";
  try {
    const u = new URL(url);
    host = u.hostname.replace(/^(docs|www|developers)\./, "");
    path = u.pathname;
  } catch {
    return t || "A docs page";
  }
  const parts = path.split("/").filter(Boolean).map((p) => decodeURIComponent(p).replace(/\.(md|html?|txt|json|ya?ml)$/i, ""));
  const real = parts.filter((p) => !/^llms(-full|-ctx)?$/i.test(p) && !/^(index|readme)$/i.test(p));
  if (real.length === 0) return `${host} docs, full text`;
  const words = real.slice(-2).map((p) => p.replace(/[-_]+/g, " ").replace(/\b\w/g, (m) => m.toUpperCase()));
  return words.join(" · ");
}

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

/** The leading number of a value as written ("30", "1,000", "0.5", "125k"), or null when the value is not one plain number. */
const numberToken = (value: string): string | null => {
  const m = [...value.matchAll(/\d+(?:,\d{3})*(?:\.\d+)?(?:[kKmM](?![a-zA-Z]))?/g)];
  return m.length === 1 ? m[0][0] : null;
};

/** Index in the quote as written of the offset (1 plus) found in the folded quote, or -1. */
function unfoldedIndex(quote: string, pos: number): number {
  const target = pos - 1;
  let at = 0;
  for (let i = 0; i < quote.length; i++) {
    if (at === target) return i;
    if (/\s/.test(quote[i])) {
      while (i + 1 < quote.length && /\s/.test(quote[i + 1])) i++;
    }
    at++;
  }
  return -1;
}

const escapeRe = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const NUMBER_AT = /^\d+(?:,\d{3})*(?:\.\d+)?(?:[kKmM](?![a-zA-Z]))?/;

/** The kind of thing a unit measures (time, bytes, a rate, money, a count of one thing), or null when code cannot tell. */
const unitKind = (unit: string | null, norm: string | null | undefined): string | null => {
  if (norm) return `n:${norm}`;
  const u = (unit ?? "").trim();
  if (!u) return "none";
  const q = normalizeUnit(1, u);
  return q ? `${q.dimension}:${q.unit}` : `w:${canonUnit(u)}`;
};

/**
 * The same line with only the fact's own number swapped. The number is found where code placed it (the stored position of the
 * fact's own number, or the same rules run again), never by looking for its digits anywhere in the line, so "1" does not match
 * inside "100". Returns null when the number cannot be placed safely or the two sides do not measure the same thing.
 */
function swapOwnNumber(c: Pick<ClashView, "a" | "b"> & { attribute?: string; subject?: string }, mine: ClashSide, other: ClashSide): string | null {
  if (mine.value == null || other.value == null) return null;
  const line = storedLine(mine.quote, mine.tableHeader, mine.value, mine.scope).line;
  const token = numberToken(other.value);
  const want = parseValueText(mine.value);
  if (!token || !want) return null;
  // a side shown as one cell of a row is placed in the row's own text
  const quote = mine.quote;
  let pos = mine.valuePos ?? null;
  let occ = mine.valueOcc ?? null;
  {
    // the place is worked out again from the quote: a position stored by an older run is used only when code cannot settle it now
    const p = placeFacts([{ quote, valueText: mine.value, unit: mine.unit ?? "", unitNorm: mine.unitNorm ?? null, attribute: c.attribute ?? "", subject: c.subject ?? "", scope: mine.scope ?? "", tableHeader: mine.tableHeader }])[0];
    if (p.occ === 0 || pos == null || occ == null) {
      pos = p.pos;
      occ = p.occ;
    }
  }
  if (pos == null || occ == null || pos <= 0 || occ === -1) return null;
  const at = unfoldedIndex(quote, pos);
  if (at < 0) return null;
  const mineTok = NUMBER_AT.exec(quote.slice(at))?.[0];
  if (!mineTok) return null;
  const mineValue = parseValueText(mineTok);
  if (!mineValue || mineValue.lo !== want.lo) return null;
  // the line shown is the quote, or a row cut down to its label, column and one cell: the number is then found in that cell
  let lineAt = -1;
  if (line === quote) lineAt = at;
  else {
    let offset = 0;
    for (const cell of quote.split(" | ")) {
      if (at >= offset && at < offset + cell.length) {
        const trimmed = cell.trim();
        const start = line.lastIndexOf(trimmed);
        if (trimmed && start >= 0) lineAt = start + (at - offset - (cell.length - cell.trimStart().length));
        break;
      }
      offset += cell.length + 3;
    }
  }
  if (lineAt < 0 || NUMBER_AT.exec(line.slice(lineAt))?.[0] !== mineTok) return null;
  return finish(line, lineAt, mineTok, mine, other, token);
}

function finish(line: string, at: number, mineTok: string, mine: ClashSide, other: ClashSide, token: string): string | null {
  const before = line.slice(0, at);
  let after = line.slice(at + mineTok.length);
  const [km, ko] = [unitKind(mine.unit, mine.unitNorm), unitKind(other.unit, other.unitNorm)];
  if (km == null || ko == null) return null;
  const textSame = canonUnit(mine.unit ?? "") === canonUnit(other.unit ?? "");
  if (textSame || (km === ko && !km.startsWith("w:") && km !== "none" && canonUnit(mine.unit ?? "") === canonUnit(other.unit ?? ""))) return `${before}${token}${after}`;
  // another unit of the same kind (24 hours, 7 days): the number and its unit are swapped together, and only when the unit is written right after the number
  const sameKind = km.split(":")[0] === ko.split(":")[0] && ["seconds", "bytes", "rate", "usd", "percent"].includes(km.split(":")[0]);
  const unit = (mine.unit ?? "").trim();
  const otherUnit = (other.unit ?? "").trim();
  if (!sameKind || !unit || !otherUnit) return null;
  const m = after.match(new RegExp(`^[\\s-]?${escapeRe(unit.replace(/s$/i, ""))}s?\\b`, "i"));
  if (!m) return null;
  after = after.slice(m[0].length);
  return `${before}${token} ${otherUnit}${after}`;
}

/**
 * What each page's line would say if that page were the one to change: the same line, with only its own number swapped for the
 * other page's, kept as that page wrote it. Nothing else moves, so a table row keeps its row and column and a quote keeps its plan.
 * A side whose number cannot be placed safely, or whose unit measures another kind of thing than the other side's, is left out.
 * A card ruled not a clash, or set aside as a dated page, has no lines at all. Neither page is presumed right.
 */
export function fixOptions(c: Pick<ClashView, "a" | "b"> & { attribute?: string; subject?: string; checkedNotClash?: boolean; greyNote?: string | null; verdict?: string }): FixOption[] {
  if (c.checkedNotClash || (c.greyNote ?? "").startsWith("dated page")) return [];
  const out: FixOption[] = [];
  for (const [page, mine, other] of [["A", c.a, c.b], ["B", c.b, c.a]] as const) {
    const wording = swapOwnNumber(c, mine, other);
    if (!wording) continue;
    // the scope is shown beside the wording only when the wording does not already carry it ("Free · Retention: 7 days" needs no "Free" next to it)
    const carries = !!mine.scope && fold(wording).includes(fold(mine.scope.replace(/\s+plan$/i, "")));
    out.push({ page, title: mine.title ?? "Page", url: mine.url, scope: carries ? null : mine.scope, wording: showText(wording) });
  }
  return out;
}
