// The live figures shown on every page: what runs on Netlify AI Gateway and what is stored in Netlify Database.
// Read from the database, worked out at most once a minute and kept in status_cache.
import type { Db } from "./db.ts";
import { creditsFor, sumCostUsd } from "./extract.ts";

export interface Figures {
  /** Calls to Netlify AI Gateway, from the call log. */
  calls: number;
  /** Providers behind those calls (Anthropic, OpenAI, Google). */
  providers: string[];
  credits: number;
  /** Rows kept in Netlify Database across the tables the pages are read from. */
  rows: number;
}

export const FIGURES_CACHE_MS = 60_000;

/** The provider a model name belongs to. */
export const providerOf = (model: string): string => {
  const m = model.toLowerCase().replace(/^.*\//, "");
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

export async function cachedFigures(db: Db, now: () => number = Date.now): Promise<Figures> {
  const [hit] = await db.sql<{ body: Figures; computed_at: Date | string }>`SELECT body, computed_at FROM status_cache WHERE name = 'figures'`;
  if (hit && now() - new Date(hit.computed_at).getTime() < FIGURES_CACHE_MS && now() >= new Date(hit.computed_at).getTime()) return hit.body;
  const f = await figuresNow(db);
  await db.sql`
    INSERT INTO status_cache (name, body, computed_at) VALUES ('figures', ${JSON.stringify(f)}::jsonb, ${new Date(now()).toISOString()})
    ON CONFLICT (name) DO UPDATE SET body = EXCLUDED.body, computed_at = EXCLUDED.computed_at`;
  return f;
}

/** The sentence that opens the landing page and the README. */
export const BUILT_ON_NETLIFY =
  "Built on Netlify: three AI models from Anthropic, OpenAI and Google vote through Netlify AI Gateway; every page, fact, vote and hand check is stored in Netlify Database.";
