// The live figures shown on every page: what runs on Netlify AI Gateway and what is stored in Netlify Database.
// Read from the database, worked out at most once a minute and kept in status_cache.
import type { Db } from "./db.ts";
import { creditsFor, sumCostUsd } from "./extract.ts";
import { cachedJson } from "./cache.ts";

export interface Figures {
  /** Calls to Netlify AI Gateway, from the call log. */
  calls: number;
  /** Providers behind those calls (Anthropic, OpenAI, Google). */
  providers: string[];
  credits: number;
  /** Rows kept in Netlify Database across the tables the pages are read from. */
  rows: number;
}

export const FIGURES_CACHE_MS = 5 * 60_000;

/** The provider a model name belongs to. */
export const providerOf = (model: string): string => {
  // only a leading provider name is dropped ("openai/gpt-5.4"); a model name that has a slash in it ("claude-haiku-5-5/p1") is read as it is
  const m = model.toLowerCase().replace(/^(?:anthropic|openai|google|gemini|vertex|azure)\//, "");
  if (m.startsWith("claude")) return "Anthropic";
  if (m.startsWith("gpt") || m.startsWith("o1") || m.startsWith("o3")) return "OpenAI";
  if (m.startsWith("gemini")) return "Google";
  return "other";
};

export async function figuresNow(db: Db): Promise<Figures> {
  const perModel = await db.sql<{ model: string; calls: number; tin: number; tout: number }>`
    SELECT model, count(*)::int AS calls, coalesce(sum(tokens_in), 0)::int AS tin, coalesce(sum(tokens_out), 0)::int AS tout
    FROM model_calls WHERE import_batch IS NULL GROUP BY model`;
  const credits = creditsFor(sumCostUsd(perModel.map((m) => ({ model: m.model, tokensIn: m.tin, tokensOut: m.tout }))).usd);
  const [r] = await db.sql<{ n: number }>`
    SELECT (
      (SELECT count(*) FROM sites) +
      (SELECT count(*) FROM pages WHERE import_batch IS NULL) +
      (SELECT count(*) FROM snippets) +
      (SELECT count(*) FROM facts WHERE import_batch IS NULL) +
      (SELECT count(*) FROM pairs WHERE import_batch IS NULL) +
      (SELECT count(*) FROM votes) +
      (SELECT count(*) FROM clashes WHERE import_batch IS NULL) +
      (SELECT count(*) FROM hand_checks) +
      (SELECT count(*) FROM scans WHERE import_batch IS NULL) +
      (SELECT count(*) FROM runs WHERE import_batch IS NULL) +
      (SELECT count(*) FROM model_calls WHERE import_batch IS NULL) +
      (SELECT count(*) FROM model_cache)
    )::int AS n`;
  const providers = [...new Set(perModel.map((m) => providerOf(m.model)).filter((p) => p !== "other"))].sort();
  return { calls: perModel.reduce((n, m) => n + m.calls, 0), providers, credits: Number(credits.toFixed(2)), rows: r.n };
}

/** The figures worked out at most once a minute; one request recomputes them when the copy is old, and the query is given 4 seconds. */
export const cachedFigures = (db: Db, now: () => number = Date.now): Promise<Figures> => cachedJson(db, "figures", FIGURES_CACHE_MS, () => figuresNow(db), { now, timeoutMs: 4000 });

/** The sentence that opens the landing page and the README. */
export const BUILT_ON_NETLIFY =
  "Built on Netlify: three AI models from Anthropic, OpenAI and Google vote through Netlify AI Gateway; every page, fact, vote and hand check is stored in Netlify Database.";
