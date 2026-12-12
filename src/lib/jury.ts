// Runs the jury for one pair: three models, each asked the same question, each answer checked
// against a strict shape and cached by (pair hash, model) so the same pair is never asked twice.
import {
  buildFixPrompt, buildJuryPrompt, FIX_PROMPT_VERSION, FIX_SYSTEM, JURY_SYSTEM, JURY_PROMPT_VERSION, pairHash, parseFix, parseVote,
  type JuryMember, type JuryPair, type Vote,
} from "../core/jury.ts";
import type { ModelCallResult } from "./extract.ts";

export interface JuryCache {
  get(hash: string, key: string): Promise<string | null>;
  put(hash: string, key: string, text: string): Promise<void>;
}

export interface JuryCallLog {
  member: JuryMember;
  purpose: "jury" | "fix";
  tokensIn: number;
  tokensOut: number;
  ms: number;
  ok: boolean;
  retry: boolean;
}

export interface JuryDeps {
  call(member: JuryMember, system: string, user: string, maxTokens: number): Promise<ModelCallResult>;
  cache: JuryCache;
  log?(e: JuryCallLog): Promise<void> | void;
  /** Checked before every model call; returning false stops asking. */
  allowCall?(): boolean;
  sleep?(ms: number): Promise<void>;
}

export interface VoteRecord {
  member: JuryMember;
  /** null when the model never gave a valid answer. */
  vote: Vote | null;
  error?: string;
  tokensIn: number;
  tokensOut: number;
  ms: number;
  cached: boolean;
}

export const voteKey = (m: JuryMember) => `${m.model}/${JURY_PROMPT_VERSION}`;
export const fixKey = (reword: "a" | "b") => `claude-haiku-5-5/${FIX_PROMPT_VERSION}/${reword}`;

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/** Room for a short answer and the model's own reasoning before it. */
const MAX_TOKENS = 600;

async function askOne(deps: JuryDeps, member: JuryMember, hash: string, user: string): Promise<VoteRecord> {
  const key = voteKey(member);
  const cached = await deps.cache.get(hash, key);
  if (cached !== null) {
    const c = JSON.parse(cached) as { vote: Vote; tokensIn: number; tokensOut: number; ms: number };
    return { member, vote: c.vote, tokensIn: c.tokensIn, tokensOut: c.tokensOut, ms: c.ms, cached: true };
  }
  const sleep = deps.sleep ?? realSleep;
  let tokensIn = 0;
  let tokensOut = 0;
  let ms = 0;
  let error = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    if (deps.allowCall && !deps.allowCall()) return { member, vote: null, error: "stopped by budget", tokensIn, tokensOut, ms, cached: false };
    const r = await deps.call(member, JURY_SYSTEM, user, MAX_TOKENS);
    tokensIn += r.tokensIn;
    tokensOut += r.tokensOut;
    ms += r.ms;
    const parsed = r.ok ? parseVote(r.text) : { ok: false as const, error: r.error ?? "call failed" };
    await deps.log?.({ member, purpose: "jury", tokensIn: r.tokensIn, tokensOut: r.tokensOut, ms: r.ms, ok: parsed.ok, retry: attempt > 0 });
    if (parsed.ok) {
      await deps.cache.put(hash, key, JSON.stringify({ vote: parsed.vote, tokensIn, tokensOut, ms }));
      return { member, vote: parsed.vote, tokensIn, tokensOut, ms, cached: false };
    }
    error = parsed.ok ? "" : `${parsed.error}: ${r.ok ? r.text.slice(0, 160) : ""}`;
    if (attempt === 0) await sleep(800);
  }
  return { member, vote: null, error, tokensIn, tokensOut, ms, cached: false };
}

/** Asks all three models about one pair, at the same time. */
export async function judgePair(deps: JuryDeps, members: JuryMember[], pair: JuryPair): Promise<VoteRecord[]> {
  const hash = pairHash(pair);
  const user = buildJuryPrompt(pair);
  return Promise.all(members.map((m) => askOne(deps, m, hash, user)));
}

export interface FixResult {
  sentence: string | null;
  reword: "a" | "b";
  tokensIn: number;
  tokensOut: number;
  cached: boolean;
}

/** One replacement sentence for the side to reword, worded as "make these agree". Only asked for red cards. */
export async function writeFix(deps: JuryDeps, member: JuryMember, pair: JuryPair, reword: "a" | "b"): Promise<FixResult> {
  const hash = pairHash(pair);
  const key = fixKey(reword);
  const cached = await deps.cache.get(hash, key);
  if (cached !== null) {
    const c = JSON.parse(cached) as { sentence: string; tokensIn: number; tokensOut: number };
    return { sentence: c.sentence, reword, tokensIn: c.tokensIn, tokensOut: c.tokensOut, cached: true };
  }
  let tokensIn = 0;
  let tokensOut = 0;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (deps.allowCall && !deps.allowCall()) break;
    const r = await deps.call(member, FIX_SYSTEM, buildFixPrompt(pair, reword), 400);
    tokensIn += r.tokensIn;
    tokensOut += r.tokensOut;
    const parsed = r.ok ? parseFix(r.text) : { ok: false as const, error: r.error ?? "call failed" };
    await deps.log?.({ member, purpose: "fix", tokensIn: r.tokensIn, tokensOut: r.tokensOut, ms: r.ms, ok: parsed.ok, retry: attempt > 0 });
    if (parsed.ok) {
      await deps.cache.put(hash, key, JSON.stringify({ sentence: parsed.sentence, tokensIn, tokensOut }));
      return { sentence: parsed.sentence, reword, tokensIn, tokensOut, cached: false };
    }
  }
  return { sentence: null, reword, tokensIn, tokensOut, cached: false };
}
