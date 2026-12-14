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
  if (s.cards.red + s.cards.grey > 0) {
    out.push({ key: "redCardsCheckedByHand", label: "Red cards checked by hand", value: s.cards.redCheckedByHand });
    optional("redCardsNotYetChecked", "Red cards not yet checked by hand", s.cards.redNotYetChecked);
    out.push({ key: "greyCards", label: "Grey cards: different numbers, not the same fact", value: s.cards.grey });
  }
  // the pair count comes last: most pairs with different numbers are grey, so it is not the headline of a site
  optional("pairsDifferentNumbers", "Pairs of facts with different numbers", pairsDifferent);
  optional("pairsViaSynonyms", "Of those, lined up through a synonym map", s.pairs.candidate);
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
 * From facts to red cards, one step at a time. Most pairs with different numbers are grey ("different numbers, but not the same
 * fact"), so the first line of a site is what survives the steps, not the number of pairs.
 */
export function siteFunnel(i: { facts: number; pairsDifferent: number; redPairs: number; datedPages?: number; cards: SiteCards }): Figure[] {
  return [
    { key: "factsExtracted", label: "Facts extracted", value: i.facts },
    { key: "pairsDifferentNumbers", label: "Pairs of facts with different numbers", value: i.pairsDifferent },
    ...((i.datedPages ?? 0) > 0 ? [{ key: "datedPage", label: "Set aside as a dated page (a blog post or changelog entry, not a current rival)", value: i.datedPages! }] : []),
    { key: "pairsSameFactSameScope", label: "Pairs the models call the same fact in the same scope", value: i.redPairs },
    { key: "redCardsCheckedByHand", label: "Red cards checked by hand", value: i.cards.redCheckedByHand },
  ];
}
