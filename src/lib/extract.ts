// Fact extraction for one page: batches the snippets that have no cached answer, asks the
// model, retries bad JSON once, and checks every returned quote against the page text.
import { runPool } from "./pool.ts";
import {
  buildUserPrompt, FOLLOW_UP_NOTE, parseExtractionOutput, uncoveredFigures, verifyFact, PROMPT_VERSION, SYSTEM_PROMPT,
  type ExtractedFact, type ModelSnippet, type Rejection, type VerifiedFact,
} from "../core/facts.ts";
import type { Snippet } from "../core/snippets.ts";

export interface ModelCallResult {
  ok: boolean;
  text: string;
  tokensIn: number;
  tokensOut: number;
  ms: number;
  error?: string;
}

export interface ExtractCache {
  get(pageSha: string, snippetHash: string): Promise<ExtractedFact[] | null>;
  put(pageSha: string, snippetHash: string, facts: ExtractedFact[]): Promise<void>;
}

export interface CallLogEntry {
  purpose: "extract" | "follow_up" | "jury" | "fix";
  snippets: number;
  tokensIn: number;
  tokensOut: number;
  ms: number;
  ok: boolean;
  retry: boolean;
  note?: string;
}

export interface ExtractDeps {
  call(system: string, user: string, maxTokens: number): Promise<ModelCallResult>;
  cache: ExtractCache;
  log?(entry: CallLogEntry): Promise<void> | void;
  /** Called before each model call; returning false stops further calls (budget or deadline). */
  allowCall?(): boolean;
  sleep?(ms: number): Promise<void>;
  /** Batches of one page asked at the same time (default one after another). */
  batchConcurrency?: number;
}

export interface PageExtractionStats {
  snippets: number;
  cacheHits: number;
  calls: number;
  retries: number;
  tokensIn: number;
  tokensOut: number;
  factsReturned: number;
  factsInvalid: number;
  rejected: Record<Rejection, number>;
  /** Snippets that could not be answered (bad JSON after retry, call failed, or stopped). */
  unanswered: number;
  /** Snippets with a figure no fact covered, asked about a second time. */
  followUps: number;
  /** Facts that the second ask added. */
  followUpFacts: number;
}

export interface PageExtraction {
  facts: (VerifiedFact & { snippetHash: string })[];
  stats: PageExtractionStats;
}

const BATCH_CHARS = 12000;
const BATCH_MAX = 40;
const MAX_OUT = 8000;

export const emptyStats = (): PageExtractionStats => ({
  snippets: 0, cacheHits: 0, calls: 0, retries: 0, tokensIn: 0, tokensOut: 0, factsReturned: 0, factsInvalid: 0,
  rejected: { quote_not_on_page: 0, value_not_in_quote: 0 }, unanswered: 0, followUps: 0, followUpFacts: 0,
});

export function addStats(into: PageExtractionStats, from: PageExtractionStats): void {
  into.snippets += from.snippets;
  into.cacheHits += from.cacheHits;
  into.calls += from.calls;
  into.retries += from.retries;
  into.tokensIn += from.tokensIn;
  into.tokensOut += from.tokensOut;
  into.factsReturned += from.factsReturned;
  into.factsInvalid += from.factsInvalid;
  into.rejected.quote_not_on_page += from.rejected.quote_not_on_page;
  into.rejected.value_not_in_quote += from.rejected.value_not_in_quote;
  into.unanswered += from.unanswered;
  into.followUps += from.followUps;
  into.followUpFacts += from.followUpFacts;
}

function sizeOf(s: Snippet): number {
  return s.text.length + (s.tableHeader?.length ?? 0) + (s.lead?.length ?? 0) + s.headingPath.join(" > ").length + 40;
}

export function makeBatches(snippets: Snippet[]): Snippet[][] {
  const batches: Snippet[][] = [];
  let cur: Snippet[] = [];
  let chars = 0;
  for (const s of snippets) {
    if (cur.length > 0 && (chars + sizeOf(s) > BATCH_CHARS || cur.length >= BATCH_MAX)) {
      batches.push(cur);
      cur = [];
      chars = 0;
    }
    cur.push(s);
    chars += sizeOf(s);
  }
  if (cur.length > 0) batches.push(cur);
  return batches;
}

interface BatchOutcome {
  answered: Map<string, ExtractedFact[]>;
}

async function askBatch(
  deps: ExtractDeps,
  page: { url: string; title: string | null },
  batch: Snippet[],
  stats: PageExtractionStats,
  depth = 0,
  followUp?: Map<string, string[]>,
): Promise<BatchOutcome> {
  const answered = new Map<string, ExtractedFact[]>();
  const forModel: ModelSnippet[] = batch.map((s, i) => ({
    id: i + 1, text: s.text, headingPath: s.headingPath, tableHeader: s.tableHeader, lead: s.lead, notListed: followUp?.get(s.hash),
  }));
  const system = followUp ? `${SYSTEM_PROMPT}\n\n${FOLLOW_UP_NOTE}` : SYSTEM_PROMPT;
  const purpose = followUp ? "follow_up" : "extract";
  const base = buildUserPrompt(page, forModel);
  let user = base;

  for (let attempt = 0; attempt < 2; attempt++) {
    if (deps.allowCall && !deps.allowCall()) return { answered };
    const res = await deps.call(system, user, MAX_OUT);
    stats.calls++;
    stats.tokensIn += res.tokensIn;
    stats.tokensOut += res.tokensOut;
    const retry = attempt > 0;
    if (retry) stats.retries++;
    if (!res.ok) {
      await deps.log?.({ purpose, snippets: batch.length, tokensIn: res.tokensIn, tokensOut: res.tokensOut, ms: res.ms, ok: false, retry, note: res.error?.slice(0, 160) });
      if (/429|rate|overloaded|529|503/i.test(res.error ?? "")) await (deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))))(4000);
      continue;
    }
    const parsed = parseExtractionOutput(res.text);
    await deps.log?.({
      purpose, snippets: batch.length, tokensIn: res.tokensIn, tokensOut: res.tokensOut, ms: res.ms,
      ok: parsed.ok, retry, note: parsed.ok ? undefined : parsed.error,
    });
    if (!parsed.ok) {
      user = `${base}\n\nYour previous reply was rejected (${parsed.error}). Reply with only the JSON object described.`;
      continue;
    }
    for (let i = 0; i < batch.length; i++) {
      const got = parsed.bySnippet.get(i + 1);
      if (!got) continue;
      stats.factsInvalid += got.invalid;
      answered.set(batch[i].hash, got.facts);
    }
    break;
  }

  // Anything still unanswered from a multi-snippet batch is asked again in halves, once.
  const missing = batch.filter((s) => !answered.has(s.hash));
  if (missing.length > 0 && batch.length > 1 && depth < 2 && (!deps.allowCall || deps.allowCall())) {
    const mid = Math.ceil(missing.length / 2);
    for (const half of [missing.slice(0, mid), missing.slice(mid)]) {
      if (half.length === 0) continue;
      const sub = await askBatch(deps, page, half, stats, depth + 1, followUp);
      for (const [k, v] of sub.answered) answered.set(k, v);
    }
  }
  return { answered };
}

/** Extracts the facts of one page. Cached snippets cost nothing. */
export async function extractPage(
  deps: ExtractDeps,
  page: { url: string; title: string | null; sha: string },
  snippets: Snippet[],
): Promise<PageExtraction> {
  const stats = emptyStats();
  stats.snippets = snippets.length;
  const raw = new Map<string, ExtractedFact[]>();
  const todo: Snippet[] = [];
  for (const s of snippets) {
    const hit = await deps.cache.get(page.sha, s.hash);
    if (hit) {
      raw.set(s.hash, hit);
      stats.cacheHits++;
    } else todo.push(s);
  }

  await runPool(
    makeBatches(todo),
    async (batch) => {
      const { answered } = await askBatch(deps, page, batch, stats);
      for (const [hash, facts] of answered) {
        await deps.cache.put(page.sha, hash, facts);
        raw.set(hash, facts);
      }
    },
    { concurrency: deps.batchConcurrency ?? 1, delayMs: 0 },
  );

  // Completeness check: a figure in the text that no fact covers is asked about once more.
  // The second answer is cached apart from the first, so a repeat run costs nothing.
  const extra = new Map<string, ExtractedFact[]>();
  const gaps = new Map<string, string[]>();
  const gapTodo: Snippet[] = [];
  for (const s of snippets) {
    const first = raw.get(s.hash);
    if (!first) continue;
    const missing = uncoveredFigures(s.text, first);
    if (missing.length === 0) continue;
    const hit = await deps.cache.get(page.sha, `${s.hash}:follow-up`);
    if (hit) {
      extra.set(s.hash, hit);
      continue;
    }
    gaps.set(s.hash, missing);
    gapTodo.push(s);
  }
  stats.followUps += gapTodo.length;
  await runPool(
    makeBatches(gapTodo),
    async (batch) => {
      const { answered } = await askBatch(deps, page, batch, stats, 0, gaps);
      for (const [hash, found] of answered) {
        await deps.cache.put(page.sha, `${hash}:follow-up`, found);
        extra.set(hash, found);
      }
    },
    { concurrency: deps.batchConcurrency ?? 1, delayMs: 0 },
  );

  const facts: PageExtraction["facts"] = [];
  const seen = new Set<string>();
  for (const s of snippets) {
    const got = raw.get(s.hash);
    if (!got) {
      stats.unanswered++;
      continue;
    }
    const added = extra.get(s.hash) ?? [];
    stats.followUpFacts += added.length;
    got.push(...added);
    stats.factsReturned += got.length;
    for (const f of got) {
      const v = verifyFact(f, s);
      if (!v.ok) {
        stats.rejected[v.reason]++;
        continue;
      }
      const key = `${s.hash}|${v.fact.attribute}|${v.fact.scope}|${v.fact.value}|${v.fact.quote}`;
      if (seen.has(key)) continue;
      seen.add(key);
      facts.push({ ...v.fact, snippetHash: s.hash });
    }
  }
  return { facts, stats };
}

export const MODEL_KEY = (model: string) => `${model}/${PROMPT_VERSION}`;

/** Dollars for a call at the model's published per-million-token rates. */
export const PRICES_PER_MILLION: Record<string, { in: number; out: number }> = {
  "claude-haiku-5-5": { in: 0.1, out: 0.5 },
  "gpt-5.4-nano": { in: 0.2, out: 1.25 },
  "gpt-5.4-mini": { in: 0.75, out: 4.5 },
  "claude-sonnet-5-5": { in: 2, out: 10 },
  "gemini-3.8-flash": { in: 0.75, out: 3.75 },
  "gemini-3.5-flash-lite": { in: 0.3, out: 2.5 },
};

export function costUsd(model: string, tokensIn: number, tokensOut: number): number {
  const p = PRICES_PER_MILLION[model];
  // A model with no price would count as free and never hit the budget, so it is refused.
  if (!p) throw new Error(`no price is known for model ${model}`);
  return (tokensIn * p.in + tokensOut * p.out) / 1e6;
}

export const hasPrice = (model: string): boolean => Object.prototype.hasOwnProperty.call(PRICES_PER_MILLION, model);

/** Refuses, before anything is asked, when a model about to be paid for has no price: its cost could not be counted against the budget. */
export function requirePrices(models: string[]): void {
  const missing = [...new Set(models)].filter((m) => !hasPrice(m));
  if (missing.length) throw new Error(`no price is known for ${missing.join(", ")}, so nothing was asked`);
}

/** Dollars for calls already made, leaving out models with no price. Old rows can name a model that is no longer priced. */
export function sumCostUsd(rows: { model: string; tokensIn: number; tokensOut: number }[]): { usd: number; unpriced: string[] } {
  let usd = 0;
  const unpriced = new Set<string>();
  for (const r of rows) {
    const model = r.model.split("/")[0];
    if (hasPrice(model)) usd += costUsd(model, r.tokensIn, r.tokensOut);
    else unpriced.add(r.model);
  }
  return { usd, unpriced: [...unpriced].sort() };
}

/** Netlify converts $1 of model use to 180 credits. */
export const creditsFor = (usd: number): number => usd * 180;
