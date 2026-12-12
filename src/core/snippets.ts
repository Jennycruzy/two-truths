// Turns a parsed page into the snippets that can hold a fact. Each snippet is one sentence,
// one list item or one table row, with the heading path and table header it sits under.
import { judgeSnippet } from "./filter.ts";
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
  /** Hash of the snippet and its context. The cache key for model output. */
  hash: string;
}

const MAX_ITEM_FOR_WHOLE = 600;
const MAX_SNIPPET = 1500;

export function snippetHash(headingPath: string[], tableHeader: string | undefined, text: string): string {
  return sha256Hex(`${headingPath.join(" > ")}\n${tableHeader ?? ""}\n${text}`).slice(0, 32);
}

export function buildSnippets(page: PageText): Snippet[] {
  const out: Snippet[] = [];
  const add = (
    kind: Snippet["kind"],
    text: string,
    offset: number,
    headingPath: string[],
    tableHeader?: string,
  ) => {
    const clipped = text.length > MAX_SNIPPET ? text.slice(0, MAX_SNIPPET) : text;
    if (!judgeSnippet(clipped).keep) return;
    out.push({
      idx: out.length,
      text: clipped,
      offset,
      kind,
      headingPath,
      tableHeader,
      hash: snippetHash(headingPath, tableHeader, clipped),
    });
  };

  for (const u of page.units) {
    switch (u.kind) {
      case "heading":
        add("heading", u.text, u.offset, u.headingPath.slice(0, -1));
        break;
      case "row":
        add("row", u.text, u.offset, u.headingPath, u.tableHeader);
        break;
      case "item":
        if (u.text.length <= MAX_ITEM_FOR_WHOLE) add("item", u.text, u.offset, u.headingPath);
        else for (const s of splitSentences(u.text)) add("sentence", s.text, u.offset + s.offset, u.headingPath);
        break;
      case "text":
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
