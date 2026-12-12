// Markdown (the .md twin of a docs page) to plain units. Hand-written, line based, and
// forgiving: docs Markdown carries MDX components, HTML tags and odd tables.
import { isLimitCodeLine } from "./filter.ts";
import { decodeEntities, normaliseSpace } from "./text.ts";
import { HeadingTracker, type PageUnit, type ParsedPage } from "./page.ts";

/** Removes Markdown and HTML markup from one line of text, keeping what a reader would see. */
export function cleanInline(raw: string): string {
  let s = raw;
  s = s.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1");
  s = s.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1");
  s = s.replace(/\[([^\]]+)\]\[[^\]]*\]/g, "$1");
  s = s.replace(/<(https?:\/\/[^>\s]+)>/g, "$1");
  s = s.replace(/<br\s*\/?>/gi, " ");
  s = s.replace(/<\/?[A-Za-z][^>]*>/g, " ");
  s = s.replace(/`+([^`]*)`+/g, "$1");
  s = s.replace(/(\*\*|__)(.+?)\1/g, "$2");
  s = s.replace(/(^|[\s(])\*([^*\s][^*]*?)\*(?=$|[\s).,;:!?])/g, "$1$2");
  s = s.replace(/(^|[\s(])_([^_\s][^_]*?)_(?=$|[\s).,;:!?])/g, "$1$2");
  s = s.replace(/~~(.+?)~~/g, "$1");
  s = s.replace(/\\([\\`*_{}\[\]()#+\-.!|<>])/g, "$1");
  s = decodeEntities(s);
  return normaliseSpace(s);
}

function splitFrontMatter(src: string): { meta: Record<string, string>; body: string } {
  const m = src.match(/^﻿?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
  if (!m) return { meta: {}, body: src };
  const meta: Record<string, string> = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
    if (kv) meta[kv[1]] = kv[2].trim().replace(/^(["'])(.*)\1$/, "$2");
  }
  return { meta, body: src.slice(m[0].length) };
}

/** Splits a table line into cells, honouring escaped pipes. */
export function splitTableRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  const cells: string[] = [];
  let cur = "";
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "\\" && s[i + 1] === "|") {
      cur += "|";
      i++;
    } else if (ch === "|") {
      cells.push(cur);
      cur = "";
    } else cur += ch;
  }
  cells.push(cur);
  return cells.map((c) => cleanInline(c));
}

const SEPARATOR = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const FENCE = /^\s*(```|~~~)/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const ITEM = /^(\s*)(?:[-*+]|\d+[.)])\s+(.*)$/;

function looksLikeTableStart(line: string, next: string | undefined): boolean {
  return line.includes("|") && next !== undefined && SEPARATOR.test(next) && next.includes("-");
}

function isOnlyTags(line: string): boolean {
  return /^\s*(?:<\/?[A-Za-z][^>]*>\s*)+$/.test(line);
}

export function parseMarkdown(src: string): ParsedPage {
  const { meta, body } = splitFrontMatter(src);
  const title = meta.title ? cleanInline(meta.title) : null;
  const tracker = new HeadingTracker(title);
  const units: PageUnit[] = [];
  const lines = body.split(/\r?\n/);

  let para: string[] = [];
  let item: { indent: number; parts: string[] } | null = null;
  let fence: string | null = null;

  const flushPara = () => {
    if (para.length > 0) {
      const text = cleanInline(para.join(" "));
      if (text) units.push({ kind: "text", text, headingPath: tracker.path() });
      para = [];
    }
  };
  const flushItem = () => {
    if (item) {
      const text = cleanInline(item.parts.join(" "));
      if (text) units.push({ kind: "item", text, headingPath: tracker.path() });
      item = null;
    }
  };
  const flush = () => {
    flushPara();
    flushItem();
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    if (fence) {
      if (line.trim().startsWith(fence)) fence = null;
      else if (isLimitCodeLine(line)) units.push({ kind: "item", text: line.trim(), headingPath: tracker.path(), code: true });
      continue;
    }
    const f = line.match(FENCE);
    if (f) {
      flush();
      fence = f[1];
      continue;
    }
    if (line.trim() === "") {
      flush();
      continue;
    }
    const h = line.match(HEADING);
    if (h) {
      flush();
      const text = cleanInline(h[2]);
      if (text) {
        tracker.push(h[1].length, text);
        units.push({ kind: "heading", text, headingPath: tracker.path() });
      }
      continue;
    }
    if (looksLikeTableStart(line, lines[i + 1])) {
      flush();
      const header = splitTableRow(line);
      const tableHeader = header.join(" | ");
      i += 1;
      while (i + 1 < lines.length && lines[i + 1].includes("|") && lines[i + 1].trim() !== "") {
        i++;
        const cells = splitTableRow(lines[i]);
        if (cells.every((c) => c === "")) continue;
        units.push({ kind: "row", text: cells.join(" | "), headingPath: tracker.path(), tableHeader });
      }
      continue;
    }
    const li = line.match(ITEM);
    if (li) {
      flushPara();
      flushItem();
      item = { indent: li[1].length, parts: [li[2]] };
      continue;
    }
    if (isOnlyTags(line)) {
      flush();
      continue;
    }
    if (item && /^\s+\S/.test(line)) {
      item.parts.push(line.trim());
      continue;
    }
    flushItem();
    para.push(line.replace(/^\s*>\s?/, "").trim());
  }
  flush();
  return { title, units };
}
