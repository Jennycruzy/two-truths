// HTML to the same plain units the Markdown parser produces. Used when a docs site has
// no Markdown twin. Navigation, scripts, styles and code blocks are dropped.
import { parse, HTMLElement, TextNode, type Node } from "node-html-parser";
import { decodeEntities, normaliseSpace } from "./text.ts";
import { isLimitCodeLine } from "./filter.ts";
import { HeadingTracker, type PageUnit, type ParsedPage } from "./page.ts";

const SKIP = new Set([
  "script", "style", "noscript", "svg", "template", "iframe", "canvas", "nav", "header", "footer",
  "aside", "form", "button", "select", "option", "dialog", "head", "pre",
]);
const BLOCK = new Set([
  "p", "div", "section", "article", "main", "ul", "ol", "dl", "dd", "dt", "blockquote", "figure",
  "figcaption", "details", "summary", "tr", "address", "fieldset", "hr", "body", "html",
]);

function textOf(node: Node): string {
  if (node instanceof TextNode) return node.text;
  if (!(node instanceof HTMLElement)) return "";
  const tag = node.rawTagName?.toLowerCase() ?? "";
  if (SKIP.has(tag)) return "";
  if (tag === "br") return " ";
  return node.childNodes.map(textOf).join("");
}

function inlineText(node: Node): string {
  return normaliseSpace(textOf(node));
}

/** Picks the part of the page that holds the content. */
function contentRoot(root: HTMLElement): HTMLElement {
  return (
    root.querySelector("main") ??
    root.querySelector("article") ??
    root.querySelector("[role=main]") ??
    root.querySelector("body") ??
    root
  );
}

function rowCells(tr: HTMLElement): { cells: string[]; hasHeaderCell: boolean } {
  const cells: string[] = [];
  let hasHeaderCell = false;
  for (const c of tr.childNodes) {
    if (!(c instanceof HTMLElement)) continue;
    const tag = c.rawTagName?.toLowerCase();
    if (tag === "th" || tag === "td") {
      if (tag === "th") hasHeaderCell = true;
      cells.push(inlineText(c));
    }
  }
  return { cells, hasHeaderCell };
}

const NESTED_BLOCK = "p,section,article,ul,ol,li,table,h1,h2,h3,h4,h5,h6,dl,pre";

/**
 * A grid built from divs instead of a table: one parent whose children are three or more short
 * cells. Pricing pages are often laid out this way. Returns the cells, or null when it is not one.
 */
function gridCells(node: HTMLElement): string[] | null {
  const kids = node.childNodes.filter((c): c is HTMLElement => c instanceof HTMLElement);
  if (kids.length < 3 || kids.length > 12) return null;
  const cells: string[] = [];
  for (const k of kids) {
    const tag = k.rawTagName?.toLowerCase() ?? "";
    if (tag !== "div" && tag !== "p" && tag !== "span") return null;
    if (k.querySelector(NESTED_BLOCK)) return null;
    const text = inlineText(k);
    if (text.length > 80) return null;
    cells.push(text);
  }
  const filled = cells.filter((c) => c !== "");
  if (filled.length < 3 || !filled.some((c) => /\d/.test(c))) return null;
  return cells;
}

export function parseHtml(html: string): ParsedPage {
  const root = parse(html, { blockTextElements: { script: false, noscript: false, style: false, pre: true } });
  const docTitle = root.querySelector("title")?.text;
  const content = contentRoot(root);
  const h1 = content.querySelector("h1");
  const title = normaliseSpace(h1 ? inlineText(h1) : docTitle ?? "") || null;
  const tracker = new HeadingTracker(null);
  const units: PageUnit[] = [];
  let buf = "";

  const flush = () => {
    const text = normaliseSpace(buf);
    buf = "";
    if (text) units.push({ kind: "text", text, headingPath: tracker.path() });
  };

  const handleTable = (table: HTMLElement) => {
    let header: string | undefined;
    for (const tr of table.querySelectorAll("tr")) {
      const { cells, hasHeaderCell } = rowCells(tr);
      if (cells.length === 0) continue;
      const allHeader = tr.childNodes.every(
        (c) => !(c instanceof HTMLElement) || c.rawTagName?.toLowerCase() === "th",
      );
      if (header === undefined && (allHeader || (hasHeaderCell && tr.parentNode && (tr.parentNode as HTMLElement).rawTagName === "thead"))) {
        header = cells.join(" | ");
        continue;
      }
      if (cells.every((c) => c === "")) continue;
      units.push({ kind: "row", text: cells.join(" | "), headingPath: tracker.path(), tableHeader: header });
    }
  };

  const pushCode = (pre: HTMLElement) => {
    // With pre kept as raw text the markup inside it is still there, so it is stripped here.
    const text = decodeEntities(pre.rawText.replace(/<[^>]+>/g, ""));
    for (const line of text.split(/\r?\n/)) {
      if (isLimitCodeLine(line)) units.push({ kind: "item", text: normaliseSpace(line), headingPath: tracker.path(), code: true });
    }
  };

  const walk = (node: Node): void => {
    if (node instanceof TextNode) {
      buf += node.text;
      return;
    }
    if (!(node instanceof HTMLElement)) return;
    const tag = node.rawTagName?.toLowerCase() ?? "";
    if (SKIP.has(tag)) {
      if (tag === "pre" || tag === "header" || tag === "nav" || tag === "footer" || tag === "aside") flush();
      if (tag === "pre") pushCode(node);
      return;
    }
    if (/^h[1-6]$/.test(tag)) {
      flush();
      const text = inlineText(node);
      if (text) {
        tracker.push(Number(tag[1]), text);
        units.push({ kind: "heading", text, headingPath: tracker.path() });
      }
      return;
    }
    if (tag === "table") {
      flush();
      handleTable(node);
      return;
    }
    if (tag === "li") {
      flush();
      const nested: HTMLElement[] = [];
      let own = "";
      for (const c of node.childNodes) {
        if (c instanceof HTMLElement && ["ul", "ol"].includes(c.rawTagName?.toLowerCase() ?? "")) nested.push(c);
        else {
          own += textOf(c);
          // A step that shows a transcript: the code block sits inside the list item, which textOf skips.
          if (c instanceof HTMLElement) for (const pre of c.rawTagName?.toLowerCase() === "pre" ? [c] : c.querySelectorAll("pre")) pushCode(pre);
        }
      }
      const text = normaliseSpace(own);
      if (text) units.push({ kind: "item", text, headingPath: tracker.path() });
      nested.forEach(walk);
      return;
    }
    if (tag === "br") {
      buf += " ";
      return;
    }
    if (tag === "div") {
      const cells = gridCells(node);
      if (cells) {
        flush();
        units.push({ kind: "row", text: cells.filter((c) => c !== "").join(" | "), headingPath: tracker.path() });
        return;
      }
    }
    if (BLOCK.has(tag)) {
      flush();
      node.childNodes.forEach(walk);
      flush();
      return;
    }
    node.childNodes.forEach(walk);
  };

  content.childNodes.forEach(walk);
  flush();
  return { title, units };
}

/** True when the markup is a page shell with almost no text: the content is rendered by script. */
export function looksLikeEmptyShell(html: string, units: PageUnit[]): boolean {
  const chars = units.reduce((n, u) => n + u.text.length, 0);
  return chars < 200 && /<script/i.test(html);
}
