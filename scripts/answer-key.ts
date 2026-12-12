// Loads the answer-key fixtures: real docs pages, the contradictions known to be in them,
// and look-alike facts that are not contradictions. Used by the recorder and by the recall test.
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseHtml } from "../src/core/html.ts";
import { parseMarkdown } from "../src/core/markdown.ts";
import { layoutPage } from "../src/core/page.ts";
import { buildSnippets, type Snippet } from "../src/core/snippets.ts";
import { sha256Hex } from "../src/core/text.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "tests", "fixtures", "answer-key");

export interface KeyPage {
  file: string;
  kind: "md" | "html";
  url: string;
  source: "live" | "wayback";
  fetched?: string;
  snapshot?: string;
  note?: string;
  /** Only snippets that contain one of these (case-insensitive) are sent to the model. */
  focus?: string[];
}

export interface Side {
  page: string;
  /** Text that must be inside the fact's quote, whitespace and case ignored. */
  quote: string;
  /** Text that must be inside the fact's scope. */
  scope?: string;
}

export interface Clash {
  id: string;
  company: string;
  summary: string;
  pages: string[];
  a: Side;
  b: Side;
  report?: string;
  note?: string;
}

export interface FalseAlarm {
  id: string;
  why: string;
  pages: string[];
  a: Side;
  b: Side;
}

export interface AnswerKey {
  pages: Record<string, KeyPage>;
  clashes: Clash[];
  falseAlarms: FalseAlarm[];
}

export function loadKey(): AnswerKey {
  return JSON.parse(readFileSync(join(ROOT, "key.json"), "utf8")) as AnswerKey;
}

export interface LoadedPage {
  id: string;
  url: string;
  sha: string;
  title: string | null;
  snippets: Snippet[];
  /** Every snippet the filter kept, before the focus. */
  allSnippets: number;
}

const flat = (s: Snippet) => `${s.headingPath.join(" > ")} ${s.tableHeader ?? ""} ${s.text}`.toLowerCase();

export function loadPage(id: string, key: AnswerKey = loadKey()): LoadedPage {
  const meta = key.pages[id];
  if (!meta) throw new Error(`no page ${id} in the answer key`);
  // Page files are stored gzip-compressed, byte for byte as fetched.
  const raw = gunzipSync(readFileSync(join(ROOT, "pages", meta.file))).toString("utf8");
  const parsed = meta.kind === "md" ? parseMarkdown(raw) : parseHtml(raw);
  const page = layoutPage(parsed);
  const all = buildSnippets(page);
  const focus = meta.focus?.map((f) => f.toLowerCase());
  const snippets = focus ? all.filter((s) => focus.some((f) => flat(s).includes(f))) : all;
  return { id, url: meta.url, sha: sha256Hex(page.text), title: parsed.title ?? null, snippets, allSnippets: all.length };
}

export function recordingPath(id: string): string {
  return join(ROOT, "recordings", `${id}.json`);
}

export function loadRecording(id: string): { entries: Record<string, { subject: string; attribute: string; scope?: string | null; value: string | number; unit?: string | null; quote: string }[]> } | null {
  try {
    return JSON.parse(readFileSync(recordingPath(id), "utf8"));
  } catch {
    return null;
  }
}
