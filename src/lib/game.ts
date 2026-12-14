// The game: "two pages, two answers". Each round shows two quotes from one docs site and asks: a clash, or not a clash?
// Rounds come from every red card a person checked (or all three models agreed on) and every strong grey card, across all sites.
// The deck sent to the browser carries no answers; the answer comes back from the server when a player picks, and is stored.
import type { Db } from "./db.ts";
import { listClashes, type ClashView } from "./store.ts";
import { groupReds, uniqueCards, isSolidRed, plainTitle, sideLine, valueText } from "./clash-view.ts";
import { splitAtValue } from "./quote-view.ts";
import { cachedJson } from "./cache.ts";

export type Truth = "clash" | "not_clash";

export interface RoundSide {
  title: string;
  url: string;
  before: string;
  hit: string;
  after: string;
}

export interface GameRound {
  id: number;
  site: string;
  question: string;
  a: RoundSide;
  b: RoundSide;
}

interface Eligible {
  round: GameRound;
  truth: Truth;
  view: ClashView;
}

const MAX_LINE = 260;
export const MIN_ROUNDS = 5;
export const MAX_ROUNDS = 10;
export const DEFAULT_ROUNDS = 8;

/** A grey card is a strong grey when a person ruled it out, or all three models said it is not a clash. */
export const isStrongGrey = (c: Pick<ClashView, "verdict" | "checkedNotClash" | "voted" | "agreeing">): boolean =>
  c.checkedNotClash || (c.verdict === "grey" && c.voted >= 3 && c.agreeing === 0);

function sideOf(c: ClashView, which: "a" | "b"): RoundSide {
  const s = c[which];
  const one = sideLine(s);
  const q = splitAtValue(one.line, s.value);
  return { title: s.title ?? "Page", url: s.url, before: q.before, hit: q.hit ?? "", after: q.after };
}

const lineLength = (c: ClashView) => Math.max(sideLine(c.a).line.length, sideLine(c.b).line.length);

/**
 * A round is dealt only from a card somebody reviewed. A red card needs a person's hand check, on any site: a census edition's red
 * cards wait for it like every other. A grey card of a census edition (read and judged in full by the three models) is dealt without one;
 * a grey card of another site needs a person to have ruled it not a clash. A live-check card nobody has reviewed is never used.
 */
export const isReviewed = (c: Pick<ClashView, "handChecked" | "checkedNotClash" | "verdict">, censusSite: boolean): boolean =>
  c.handChecked || c.checkedNotClash || (censusSite && c.verdict === "grey");

function toEligible(c: ClashView, site: string, censusSite: boolean): Eligible | null {
  const truth: Truth | null = isSolidRed(c) ? "clash" : isStrongGrey(c) ? "not_clash" : null;
  if (!truth || lineLength(c) > MAX_LINE || !isReviewed(c, censusSite)) return null;
  // a card whose two sides show the same words says nothing to compare
  if (sideLine(c.a).line.trim() === sideLine(c.b).line.trim()) return null;
  return { truth, view: c, round: { id: c.id, site, question: plainTitle(c), a: sideOf(c, "a"), b: sideOf(c, "b") } };
}

/** Every round the game can deal, from all published sites. */
export async function eligibleRounds(db: Db): Promise<Eligible[]> {
  const sites = await db.sql<{ id: number; domain: string; census: boolean }>`
    SELECT s.id, s.domain, EXISTS (SELECT 1 FROM scans sc WHERE sc.site_id = s.id AND sc.kind = 'census' AND sc.import_batch IS NULL) AS census
    FROM sites s WHERE s.published_at IS NOT NULL AND s.import_batch IS NULL ORDER BY s.id`;
  const out: Eligible[] = [];
  for (const s of sites) {
    const all = await listClashes(db, s.id);
    const reds = groupReds(all.filter(isSolidRed)).map((g) => g.lead);
    for (const c of [...reds, ...uniqueCards(all.filter((c) => c.verdict === "grey"))]) {
      const e = toEligible(c, s.domain, s.census);
      if (e) out.push(e);
    }
  }
  return out;
}

export const ROUNDS_CACHE_MS = 5 * 60_000;

/** The rounds the game can deal, kept for five minutes so a page load does not read every site's cards. */
export const cachedRounds = async (db: Db, now: () => number = Date.now): Promise<{ round: GameRound; truth: Truth }[]> =>
  cachedJson(db, "game-rounds", ROUNDS_CACHE_MS, async () => (await eligibleRounds(db)).map((e) => ({ round: e.round, truth: e.truth })), { now, timeoutMs: 8000 });

const shuffle = <T>(xs: T[], rng: () => number): T[] => {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

/**
 * A deck of `n` rounds (5 to 10, or fewer when fewer exist): about half clashes and half cards that are not, in a random order.
 * The first round is never one that `avoidFirst` names, so a page that shows a clash up front does not give away round one.
 */
export function pickDeck(rounds: { round: GameRound; truth: Truth }[], n: number, rng: () => number = Math.random, avoidFirst: (r: GameRound) => boolean = () => false): GameRound[] {
  const want = Math.max(MIN_ROUNDS, Math.min(MAX_ROUNDS, Math.floor(n) || DEFAULT_ROUNDS));
  const reds = shuffle(rounds.filter((r) => r.truth === "clash"), rng);
  const greys = shuffle(rounds.filter((r) => r.truth === "not_clash"), rng);
  const takeReds = Math.min(reds.length, Math.ceil(want / 2));
  const takeGreys = Math.min(greys.length, want - takeReds);
  const chosen = [...reds.slice(0, takeReds), ...greys.slice(0, takeGreys)];
  // a short deck is topped up from the other kind
  for (const extra of [...reds.slice(takeReds), ...greys.slice(takeGreys)]) if (chosen.length < want) chosen.push(extra);
  let deck = shuffle(chosen, rng);
  const ok = deck.findIndex((r) => !avoidFirst(r.round));
  if (ok > 0) [deck[0], deck[ok]] = [deck[ok], deck[0]];
  return deck.map((r) => r.round);
}

export interface PlayStats {
  plays: number;
  spotted: number;
  /** Share of players who got this round right, in whole percent; null until enough have played. */
  percent: number | null;
}

export const MIN_PLAYS_FOR_PERCENT = 5;

export async function playStats(db: Db, clashId: number): Promise<PlayStats> {
  const [r] = await db.sql<{ plays: number; right: number }>`SELECT count(*)::int AS plays, (count(*) FILTER (WHERE correct))::int AS right FROM plays WHERE clash_id = ${clashId}`;
  return { plays: r.plays, spotted: r.right, percent: r.plays >= MIN_PLAYS_FOR_PERCENT ? Math.round((r.right / r.plays) * 100) : null };
}

export interface Answer {
  correct: boolean;
  truth: Truth;
  headline: string;
  explanation: string;
  sides: { title: string; url: string; value: string }[];
  stats: PlayStats;
  handChecked: boolean;
}

/** Stores one play (no personal data: the card, the pick and whether it was right) and returns the answer. Null for a card that is not in the game. */
export async function answerRound(db: Db, clashId: number, pick: string): Promise<Answer | null> {
  if (pick !== "clash" && pick !== "not_clash") return null;
  const [row] = await db.sql<{ site_id: number; domain: string; census: boolean }>`
    SELECT pr.site_id, s.domain, EXISTS (SELECT 1 FROM scans sc WHERE sc.site_id = s.id AND sc.kind = 'census' AND sc.import_batch IS NULL) AS census FROM clashes c JOIN pairs pr ON pr.id = c.pair_id JOIN sites s ON s.id = pr.site_id
    WHERE c.id = ${clashId} AND c.import_batch IS NULL AND pr.import_batch IS NULL AND s.published_at IS NOT NULL`;
  if (!row) return null;
  const [view] = await listClashes(db, row.site_id, { offset: 0, limit: 1, id: clashId });
  const e = view ? toEligible(view, row.domain, row.census) : null;
  if (!e) return null;
  const correct = pick === e.truth;
  await db.sql`INSERT INTO plays (clash_id, picked, correct) VALUES (${clashId}, ${pick}, ${correct})`;
  const c = e.view;
  const reason = c.checkedNotClash ? c.checkNote : c.greyNote ?? c.votes.find((v) => v.reason)?.reason ?? null;
  const explanation =
    e.truth === "clash"
      ? `Both pages are live. One says ${valueText(c.a)} and the other says ${valueText(c.b)}, about the same thing. ${c.handChecked ? "A person checked both pages by hand." : "All three models agreed it is the same fact."}`
      : `${reason ? `${reason.replace(/\.?$/, ".")} ` : ""}The numbers differ (${valueText(c.a)} and ${valueText(c.b)}), but the pages are not answering the same question.`.trim();
  return {
    correct,
    truth: e.truth,
    headline: e.truth === "clash" ? "A clash" : "Not a clash",
    explanation,
    sides: [c.a, c.b].map((s) => ({ title: s.title ?? "Page", url: s.url, value: valueText(s) })),
    stats: await playStats(db, clashId),
    handChecked: c.handChecked || c.checkedNotClash,
  };
}
