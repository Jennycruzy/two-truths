// Turns a parsed page into the snippets that can hold a fact. Each snippet is one sentence,
// one list item or one table row, with the heading path and table header it sits under.
import { hasPlainNumber, judgeSnippet, mentionsLimit } from "./filter.ts";
import type { PageText } from "./page.ts";
import { splitSentences } from "./sentences.ts";
import { sha256Hex } from "./text.ts";

export interface Snippet {
  /** Position among the kept snippets of the page. */
  idx: number;
  text: string;
  /** Where the snippet starts in the page text. */
  offset: number;
  kind: "sentence" | "item" | "row" | "heading";
  headingPath: string[];
  tableHeader?: string;
  /** For a list item that states a bare number: the line above it that says what the list is ("Limits:"). */
  lead?: string;
  /** Hash of the snippet and its context. The cache key for model output. */
  hash: string;
}

/** Bumped whenever the filter or the readers change what a page turns into, so stored pages are read again. */
export const FILTER_VERSION = 2;

const MAX_ITEM_FOR_WHOLE = 600;
const MAX_SNIPPET = 1500;

export function snippetHash(headingPath: string[], tableHeader: string | undefined, text: string, lead?: string): string {
  // A snippet with no lead-in hashes exactly as it always has, so earlier model answers stay valid.
  const base = `${headingPath.join(" > ")}\n${tableHeader ?? ""}\n${text}`;
  return sha256Hex(lead ? `${base}\n${lead}` : base).slice(0, 32);
}

export function buildSnippets(page: PageText): Snippet[] {
  const out: Snippet[] = [];
  const add = (
    kind: Snippet["kind"],
    text: string,
    offset: number,
    headingPath: string[],
    tableHeader?: string,
    opts: { force?: boolean; lead?: string } = {},
  ) => {
    const clipped = text.length > MAX_SNIPPET ? text.slice(0, MAX_SNIPPET) : text;
    if (!opts.force && !judgeSnippet(clipped).keep) return;
    out.push({
      idx: out.length,
      text: clipped,
      offset,
      kind,
      headingPath,
      tableHeader,
      ...(opts.lead ? { lead: opts.lead } : {}),
      hash: snippetHash(headingPath, tableHeader, clipped, opts.lead),
    });
  };

  // The paragraph just above a list, when it ends with a colon: "Limits:".
  let lead: string | undefined;

  for (const u of page.units) {
    if (u.code) {
      add("item", u.text, u.offset, u.headingPath, undefined, { force: true });
      continue;
    }
    switch (u.kind) {
      case "heading":
        lead = undefined;
        add("heading", u.text, u.offset, u.headingPath.slice(0, -1));
        break;
      case "row":
        lead = undefined;
        add("row", u.text, u.offset, u.headingPath, u.tableHeader);
        break;
      case "item":
        if (u.text.length <= MAX_ITEM_FOR_WHOLE) {
          const before = out.length;
          add("item", u.text, u.offset, u.headingPath);
          // "Limits:" over "Security update pull requests: 10" - the number is a limit only because of the line above.
          if (out.length === before && lead && hasPlainNumber(u.text) && /\d/.test(u.text)) {
            add("item", u.text, u.offset, u.headingPath, undefined, { force: true, lead });
          }
        } else for (const s of splitSentences(u.text)) add("sentence", s.text, u.offset + s.offset, u.headingPath);
        break;
      case "text":
        lead = u.text.length <= 160 && u.text.trimEnd().endsWith(":") && mentionsLimit(u.text) ? u.text : undefined;
        for (const s of splitSentences(u.text)) add("sentence", s.text, u.offset + s.offset, u.headingPath);
        break;
    }
  }
  return out;
}

export interface FilterStats {
  charsBefore: number;
  charsAfter: number;
  snippets: number;
  /** charsBefore / charsAfter; 0 when nothing was kept. */
  ratio: number;
}

export function filterStats(page: PageText, snippets: Snippet[]): FilterStats {
  const charsBefore = page.text.length;
  const charsAfter = snippets.reduce((n, s) => n + s.text.length, 0);
  return { charsBefore, charsAfter, snippets: snippets.length, ratio: charsAfter > 0 ? charsBefore / charsAfter : 0 };
}
