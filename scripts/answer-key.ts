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
import type { PairCandidate, PairFact } from "../src/core/pair.ts";
import { decide, JURY_MEMBERS, pairHash, type JuryPair, type JurySide, type Verdict, type Vote } from "../src/core/jury.ts";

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
  /** False for a clash the engine is not built to find (no number in it, or it needs arithmetic). */
  inScope: boolean;
  outOfScopeReason?: string;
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

// ---- Replay: the pair stage run on recorded model answers, with no model call ----

import { extractPage, emptyStats, type PageExtractionStats } from "../src/lib/extract.ts";
import type { ExtractedFact } from "../src/core/facts.ts";
import type { PairFact } from "../src/core/pair.ts";

export interface Replayed {
  facts: PairFact[];
  stats: PageExtractionStats;
  /** Pages that have no recording yet. */
  missing: string[];
}

/** Runs the extraction path over the recorded answers of every page that has one. */
export async function replayAll(key: AnswerKey = loadKey()): Promise<Replayed> {
  const facts: PairFact[] = [];
  const missing: string[] = [];
  const total = emptyStats();
  let nextId = 1;
  for (const id of Object.keys(key.pages)) {
    const rec = loadRecording(id);
    const page = loadPage(id, key);
    if (!rec) {
      missing.push(id);
      continue;
    }
    const entries = rec.entries as Record<string, ExtractedFact[]>;
    const result = await extractPage(
      {
        cache: { get: async (_sha, hash) => entries[hash] ?? null, put: async () => undefined },
        call: async () => ({ ok: false, text: "", tokensIn: 0, tokensOut: 0, ms: 0, error: "replay makes no model calls" }),
        allowCall: () => false,
      },
      { url: page.url, title: page.title, sha: page.sha },
      page.snippets,
    );
    for (const k of Object.keys(total) as (keyof PageExtractionStats)[]) {
      const v = result.stats[k];
      if (typeof v === "number") (total[k] as number) += v;
    }
    total.rejected.quote_not_on_page += result.stats.rejected.quote_not_on_page;
    total.rejected.value_not_in_quote += result.stats.rejected.value_not_in_quote;
    const snippetOf = new Map(page.snippets.map((sn) => [sn.hash, sn]));
    for (const f of result.facts) {
      facts.push({
        id: nextId++,
        pageKey: id,
        quoteOffset: f.quoteOffset,
        subject: f.subject,
        attribute: f.attribute,
        scope: f.scope,
        valueText: f.value,
        unit: f.unit,
        quote: f.quote,
        norm: f.norm,
        snippet: f.snippetHash,
        pageTitle: page.title ?? undefined,
        pageUrl: page.url,
        headingPath: snippetOf.get(f.snippetHash)?.headingPath ?? [],
        tableHeader: snippetOf.get(f.snippetHash)?.tableHeader,
      });
    }
  }
  return { facts, stats: total, missing };
}

const fold = (s: string) => s.replace(/\s+/g, " ").toLowerCase();

/** True when a fact is on the side's page, its quote holds the side's text, and its scope matches when one is given. */
export function matchesSide(fact: PairFact, side: Side): boolean {
  if (fact.pageKey !== side.page) return false;
  if (!fold(fact.quote).includes(fold(side.quote))) return false;
  return !side.scope || fold(fact.scope).includes(fold(side.scope));
}

export function pairMatches(pair: { a: PairFact; b: PairFact }, x: Side, y: Side): boolean {
  return (matchesSide(pair.a, x) && matchesSide(pair.b, y)) || (matchesSide(pair.a, y) && matchesSide(pair.b, x));
}

// ---- The jury, replayed ----------------------------------------------------------------------

export function toJurySide(f: PairFact): JurySide {
  return {
    url: f.pageUrl ?? f.pageKey, title: f.pageTitle ?? null, headingPath: f.headingPath ?? [], tableHeader: f.tableHeader,
    quote: f.quote, subject: f.subject, attribute: f.attribute, scope: f.scope, value: f.valueText, unit: f.unit,
  };
}

export const toJuryPair = (p: { a: PairFact; b: PairFact }): JuryPair => ({ a: toJurySide(p.a), b: toJurySide(p.b) });

/** The pairs a jury is asked about: values differ, and not a pair that only words the same value in other units. */
export const juryCandidates = (pairs: PairCandidate[]): PairCandidate[] => pairs.filter((p) => p.kind === "differs");

export interface JuryRecording {
  recordedAt: string;
  members: string[];
  entries: Record<string, { votes: Record<string, { vote: Vote | null; error: string | null; tokensIn: number; tokensOut: number; ms: number }> }>;
}

export const juryRecordingPath = () => join(ROOT, "jury.json");

export function loadJuryRecording(): JuryRecording | null {
  try {
    return JSON.parse(readFileSync(juryRecordingPath(), "utf8")) as JuryRecording;
  } catch {
    return null;
  }
}

/** The verdict the recorded votes give a pair, or null when the recording has no votes for it. */
export function replayVerdict(rec: JuryRecording, pair: JuryPair): (Verdict & { votes: (Vote | null)[] }) | null {
  const entry = rec.entries[pairHash(pair)];
  if (!entry) return null;
  const votes = JURY_MEMBERS.map((m) => entry.votes[m.id]?.vote ?? null);
  return { ...decide(votes), votes };
}
