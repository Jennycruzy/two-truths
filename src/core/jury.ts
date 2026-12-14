// The jury, the parts that need no network: what each model is asked, the strict shape of what it
// answers, how its votes are counted, and the red-card rule. Code decides what is on the page and
// whether the values differ; the models only judge whether two quotes are about the same thing.
import { z } from "zod";
import { sha256Hex } from "./text.ts";

/** Bump when the questions change, so cached votes from an older prompt are never reused. */
export const JURY_PROMPT_VERSION = "j3";
export const FIX_PROMPT_VERSION = "f1";

export interface JurySide {
  url: string;
  title: string | null;
  headingPath: string[];
  tableHeader?: string;
  quote: string;
  /** How the fact was read from the quote. */
  subject: string;
  attribute: string;
  scope: string;
  value: string;
  unit: string;
}

export interface JuryPair {
  a: JurySide;
  b: JurySide;
}

export const JURY_SYSTEM = `You compare two quotes from software documentation and judge whether they contradict each other.

Code has already checked that both quotes are on their pages and that the numbers differ. You judge only the meaning. Answer three yes/no questions:
- same_fact: do both quotes state the same measurable thing about the same product, feature or resource? "Backup retention" and "log retention" are different things.
- same_scope: do they apply to the same plan, tier, environment, region or period? A Free-plan figure and a Paid-plan figure have different scopes. A general rule and the exception it names have different scopes. Figures for different sizes or editions of a product (8 vCPU per replica and 48 vCPU per replica on a pricing page) are for different scopes unless the quotes say they are the same one.
- conflict: if both quotes describe the same thing in the same scope, can they not both be right at once?

Answer true for conflict only when same_fact and same_scope are both true and the two figures cannot both hold. A figure that is the same value written in other units, or a range that contains the other figure, is not a conflict.

Return one JSON object and nothing else:
{"same_fact":true,"same_scope":true,"conflict":true,"reason":"at most 20 words, plain words"}`;

const sideBlock = (label: string, s: JurySide): string =>
  [
    `Quote ${label}: ${s.quote}`,
    `Page: ${s.title ?? "(untitled)"} (${s.url})`,
    `Heading: ${s.headingPath.length ? s.headingPath.join(" > ") : "(none)"}`,
    ...(s.tableHeader ? [`Table header: ${s.tableHeader}`] : []),
    `Read as: ${s.subject} | ${s.attribute} | scope: ${s.scope || "(none)"} | ${s.value}${s.unit ? ` ${s.unit}` : ""}`,
  ].join("\n");

export function buildJuryPrompt(pair: JuryPair): string {
  return `${sideBlock("A", pair.a)}\n\n${sideBlock("B", pair.b)}`;
}

/** The same two quotes in the same context always give the same hash, in either order. */
export function pairHash(pair: JuryPair): string {
  const key = (s: JurySide) => JSON.stringify([s.url, s.quote, s.headingPath, s.tableHeader ?? "", s.subject, s.attribute, s.scope, s.value, s.unit]);
  const [x, y] = [key(pair.a), key(pair.b)].sort();
  return sha256Hex(`${JURY_PROMPT_VERSION}\n${x}\n${y}`);
}

const wordCount = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;

const flag = z.union([z.boolean(), z.enum(["true", "false", "yes", "no"]).transform((v) => v === "true" || v === "yes")]);
/** A reason longer than 20 words is cut to its first 20: the verdict is what matters, and a long reason is not a reason to ask again. */
const shortReason = (r: string) => (wordCount(r) <= 20 ? r : `${r.split(/\s+/).slice(0, 20).join(" ")}\u2026`);

export const VoteSchema = z.object({
  same_fact: flag,
  same_scope: flag,
  conflict: flag,
  reason: z.string().trim().min(1).transform(shortReason).catch("no reason given"),
});

export type Vote = z.infer<typeof VoteSchema>;

export type ParsedVote = { ok: true; vote: Vote } | { ok: false; error: string };

/** Reads a model's answer: one JSON object, possibly inside a code fence. Anything else is not a vote. */
export function parseVote(text: string): ParsedVote {
  // fenced, or with a sentence before or after the object, or with trailing commas and typographic quotes: all read
  const body = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const tidy = (s: string) => s.replace(/[\u201c\u201d]/g, '"').replace(/,\s*([}\]])/g, "$1");
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    const m = body.match(/\{[\s\S]*\}/) ?? body.match(/\{[\s\S]*/);
    if (!m) return { ok: false, error: "no JSON object" };
    const cands = [m[0], tidy(m[0]), tidy(m[0]) + "}", tidy(m[0]).replace(/,?\s*"reason"\s*:\s*"[^"]*$/, "") + "}"];
    for (const c of cands) {
      try {
        json = JSON.parse(c);
        break;
      } catch {
        /* try the next form */
      }
    }
    if (json === undefined) return { ok: false, error: "bad JSON" };
  }
  const r = VoteSchema.safeParse(json);
  return r.success ? { ok: true, vote: r.data } : { ok: false, error: r.error.issues.map((i) => i.message).join("; ").slice(0, 200) };
}

export const agrees = (v: Vote) => v.same_fact && v.same_scope && v.conflict;

export interface Verdict {
  verdict: "red" | "grey";
  strength: "3of3" | "2of3" | null;
  /** Votes that said same fact, same scope and conflict. */
  agreeing: number;
  /** Votes that arrived and were valid. */
  voted: number;
}

/**
 * The red-card rule. Code has already shown that both quotes are on their pages and the values differ,
 * so a pair that reaches this function passed those checks. It is red when at least two of three models
 * say same fact, same scope and conflict; three of three is strong. Anything else is grey.
 */
export function decide(votes: (Vote | null)[]): Verdict {
  const valid = votes.filter((v): v is Vote => v !== null);
  const agreeing = valid.filter(agrees).length;
  if (agreeing >= 2) return { verdict: "red", strength: agreeing === 3 && votes.length === 3 ? "3of3" : "2of3", agreeing, voted: valid.length };
  return { verdict: "grey", strength: null, agreeing, voted: valid.length };
}

export const FIX_SYSTEM = `You help a documentation team make two pages agree. You are given two quotes that state different values for the same thing, and which one to reword.

Write one replacement sentence for the quote to reword so that it says what the other quote says. Keep the style of the original. Do not say either quote is wrong, incorrect, outdated or a mistake: the team decides which value is right, and the sentence is a starting point.

Return one JSON object and nothing else: {"sentence":"..."}`;

const BANNED_IN_FIX = /\b(wrong|incorrect|mistake|mistaken|error|outdated|stale|inaccurate|bug)\b/i;

export const FixSchema = z
  .object({
    sentence: z
      .string()
      .trim()
      .min(8)
      .refine((t) => wordCount(t) <= 60, "more than one short sentence")
      .refine((t) => !BANNED_IN_FIX.test(t), "calls a side wrong"),
  })
  .strict();

export function buildFixPrompt(pair: JuryPair, reword: "a" | "b"): string {
  const [mine, other] = reword === "a" ? [pair.a, pair.b] : [pair.b, pair.a];
  return `Quote to reword: ${mine.quote}\nPage: ${mine.title ?? "(untitled)"} (${mine.url})\n\nQuote to agree with: ${other.quote}\nPage: ${other.title ?? "(untitled)"} (${other.url})\n\nThe quotes are about: ${mine.attribute} (${mine.scope || "no scope named"}).`;
}

export function parseFix(text: string): { ok: true; sentence: string } | { ok: false; error: string } {
  const body = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const m = body.match(/\{[\s\S]*\}/);
  if (!m) return { ok: false, error: "no JSON object" };
  try {
    const r = FixSchema.safeParse(JSON.parse(m[0]));
    return r.success ? { ok: true, sentence: r.data.sentence } : { ok: false, error: r.error.issues.map((i) => i.message).join("; ").slice(0, 200) };
  } catch {
    return { ok: false, error: "bad JSON" };
  }
}

/** The jury, with each seat's fixed colour on the site. */
export interface JuryMember {
  id: "claude" | "gpt" | "gemini";
  provider: "anthropic" | "openai" | "gemini";
  model: string;
  label: string;
}

/** The cheap jury asks every pair. */
export const JURY_MEMBERS: JuryMember[] = [
  { id: "claude", provider: "anthropic", model: "claude-haiku-5-5", label: "Claude" },
  { id: "gpt", provider: "openai", model: "gpt-5.4-nano", label: "GPT" },
  { id: "gemini", provider: "gemini", model: "gemini-3.8-flash", label: "Gemini" },
];

/** The stronger jury, asked only about pairs the cheap jury could not settle. */
export const STRONG_MEMBERS: JuryMember[] = [
  { id: "claude", provider: "anthropic", model: "claude-sonnet-5-5", label: "Claude" },
  { id: "gpt", provider: "openai", model: "gpt-5.4-mini", label: "GPT" },
  { id: "gemini", provider: "gemini", model: "gemini-3.8-flash", label: "Gemini" },
];

/**
 * A pair goes to the stronger jury when the cheap one split (one or two of three said conflict) or when it was
 * lined up only as a candidate and the cheap jury was not unanimous. A unanimous cheap answer stands.
 */
export function needsEscalation(level: string, agreeing: number): boolean {
  return agreeing === 1 || agreeing === 2 || (level === "candidate" && agreeing < 3);
}

export interface FinalVerdict extends Verdict {
  escalated: boolean;
}

/** The cheap jury's verdict, or the stronger jury's when the pair was escalated. */
export function decideWithEscalation(level: string, cheap: (Vote | null)[], strong: (Vote | null)[] | null): FinalVerdict {
  const first = decide(cheap);
  if (strong && needsEscalation(level, first.agreeing)) return { ...decide(strong), escalated: true };
  return { ...first, escalated: false };
}
