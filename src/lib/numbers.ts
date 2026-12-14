// The figures a page shows, worked out in one place. The status JSON carries the same list, so a number on a page and the same
// number in the JSON cannot differ: both are read from these functions.

export interface Figure {
  key: string;
  label: string;
  value: number;
}

export interface SiteCards {
  /** Red cards as the page shows them: cards that share one fact are one card. */
  red: number;
  redCheckedByHand: number;
  redNotYetChecked: number;
  grey: number;
}

export interface SiteFigureInput {
  listed: number;
  read: number;
  notRead: number;
  snippets: number;
  facts: number;
  pairs: { total: number; strict: number; loose: number; candidate: number };
  cards: SiteCards;
}

/** The numbers of one site, in the order the check page lists them. A figure that is zero and optional is left out. */
export function siteFigures(s: SiteFigureInput): Figure[] {
  const pairsDifferent = s.pairs.strict + s.pairs.loose + s.pairs.candidate;
  const out: Figure[] = [
    { key: "pagesListed", label: "Pages listed", value: s.listed },
    { key: "pagesRead", label: "Pages read", value: s.read },
  ];
  const optional = (key: string, label: string, value: number) => value > 0 && out.push({ key, label, value });
  optional("pagesNotRead", "Pages not read", s.notRead);
  optional("snippetsKept", "Snippets kept", s.snippets);
  optional("factsExtracted", "Facts extracted", s.facts);
  // every count a reader sees is in cards; pairs appear only in the funnel, with the arithmetic
  if (s.cards.red + s.cards.grey > 0) {
    out.push({ key: "redCards", label: "Red cards", value: s.cards.red });
    out.push({ key: "redCardsCheckedByHand", label: "Red cards checked by hand", value: s.cards.redCheckedByHand });
    optional("redCardsNotYetChecked", "Red cards not yet checked by hand", s.cards.redNotYetChecked);
    out.push({ key: "greyCards", label: "Grey cards: different numbers, not the same fact", value: s.cards.grey });
  }
  void pairsDifferent;
  return out;
}

export interface Totals {
  sites: number;
  pagesRead: number;
  facts: number;
  /** Pairs of facts with different numbers, across every site. */
  pairs: number;
  redCardsCheckedByHand: number;
}

/** The strip on the landing page: what the engine has read across every published site. */
export function totalFigures(t: Totals): Figure[] {
  return [
    { key: "sites", label: t.sites === 1 ? "Docs site checked" : "Docs sites checked", value: t.sites },
    { key: "pagesRead", label: "Pages read", value: t.pagesRead },
    { key: "facts", label: "Facts extracted", value: t.facts },
    { key: "redCardsCheckedByHand", label: t.redCardsCheckedByHand === 1 ? "Red card checked by hand" : "Red cards checked by hand", value: t.redCardsCheckedByHand },
  ].filter((f) => f.value > 0);
}

/**
 * From facts to red cards, one step at a time, and the steps add up: every pair with different numbers is in exactly one of the
 * named buckets (set aside as a dated page, called the same fact by the models, grey, waiting for the jury), and a last line holds
 * any pair that is in none, so the lines are always the whole.
 */
export function siteFunnel(i: { facts: number; pairsDifferent: number; redPairs: number; greyPairs: number; datedPairs: number; waiting: number; cards: SiteCards }): Figure[] {
  const otherGrey = Math.max(0, i.greyPairs - i.datedPairs);
  const rest = i.pairsDifferent - i.datedPairs - i.redPairs - otherGrey - i.waiting;
  return [
    { key: "factsExtracted", label: "Facts extracted", value: i.facts },
    { key: "pairsDifferentNumbers", label: "Pairs of facts with different numbers", value: i.pairsDifferent },
    ...(i.datedPairs > 0 ? [{ key: "datedPage", label: "of those, set aside as a dated page (a blog post or changelog entry, not a current rival)", value: i.datedPairs }] : []),
    { key: "pairsGrey", label: "of those, grey: different numbers, not the same fact", value: otherGrey },
    { key: "pairsSameFactSameScope", label: "of those, called the same fact in the same scope by the models", value: i.redPairs },
    ...(i.waiting > 0 ? [{ key: "pairsWaiting", label: `of those, set aside unjudged (the jury judged the ${i.redPairs + i.greyPairs} pairs most likely to be the same fact)`, value: i.waiting }] : []),
    ...(rest > 0 ? [{ key: "pairsOther", label: "of those, changed since the last jury run", value: rest }] : []),
    { key: "redCards", label: `Red cards a reader sees: the ${i.redPairs} red pairs, with pairs about one claim made one card`, value: i.cards.red },
    { key: "greyCards", label: `Grey cards a reader sees: the ${otherGrey + i.datedPairs} grey pairs, with pairs that quote the same two lines made one card`, value: i.cards.grey },
    { key: "redCardsCheckedByHand", label: "Red cards checked by hand", value: i.cards.redCheckedByHand },
  ];
}
