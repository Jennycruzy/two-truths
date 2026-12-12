// Fact extraction, the parts that need no network: the prompt, the strict JSON shape,
// and the checks code applies to whatever a model returns.
import { z } from "zod";
import { normaliseFactValue, type NormQuantity } from "./units.ts";
import { findQuote } from "./text.ts";
import { findFigures, hasUnlimitedWord } from "./filter.ts";

/** Bump when the prompt changes, so cached output from an older prompt is never reused. */
export const PROMPT_VERSION = "p1";

export const FactSchema = z.object({
  subject: z.string().trim().min(1),
  attribute: z.string().trim().min(1),
  scope: z.string().nullish().transform((v) => (v ?? "").trim()),
  value: z.union([z.string(), z.number()]).transform((v) => String(v).trim()),
  unit: z.string().nullish().transform((v) => (v ?? "").trim()),
  quote: z.string().trim().min(1),
});

export type ExtractedFact = z.infer<typeof FactSchema>;

export interface ModelSnippet {
  id: number;
  text: string;
  headingPath: string[];
  tableHeader?: string;
  /** The line above a list item that says what the list is, for example "Limits:". */
  lead?: string;
  /** Figures in the text that no fact has covered yet. Set only on a follow-up ask. */
  notListed?: string[];
}

export const SYSTEM_PROMPT = `You read snippets from a software company's documentation and list the hard facts they state.

A hard fact is a number that states a limit, quota, price, rate, size, duration, retention period, count or default. Ignore version numbers, dates, years, HTTP status codes, step numbers and anything that is not a measurable value.

Return one JSON object and nothing else:
{"snippets":[{"id":1,"facts":[{"subject":"...","attribute":"...","scope":"...","value":"...","unit":"...","quote":"..."}]}]}

Include every snippet id, with "facts":[] when it states no hard fact. Fields:
- subject: the product, feature or resource the fact is about, as the page names it ("Netlify Database", "Workers", "R2 buckets").
- attribute: what is measured, as a short lower-case noun phrase without the number ("on-schedule backup retention", "maximum request body size", "subrequests per request"). Use the same wording a reader would use for the same measure on another page.
- scope: who or what the number applies to: a plan or tier ("Free plan", "Paid plan", "Enterprise"), an environment, or a variant. For a table, take it from the column header and the row label. Use "" when the snippet names none.
- value: the number exactly as written: "3", "1,000", "1-90" for a range, "up to 10", "at least 5", "unlimited", "$0.000015". Never invent a number.
- unit: the unit as written: "days", "MiB", "requests per minute", "databases". For a price put what it is charged per ("per event", "per month"). Use "" when there is no unit.
- quote: the shortest text copied character for character from the snippet that contains the value and its unit (at most 200 characters). For a table row, copy the whole row.

One snippet can hold several facts: a table row with a value per plan gives one fact per plan. Do not repeat the same fact twice. Do not guess; if a number is not a hard fact, leave it out.

Example snippet:
[1] Heading: Limits > Free
Table header: Limit | Free | Pro
Text: Max upload size | 5 MB | 50 MB
Example facts for it:
{"id":1,"facts":[{"subject":"uploads","attribute":"maximum upload size","scope":"Free plan","value":"5","unit":"MB","quote":"Max upload size | 5 MB | 50 MB"},{"subject":"uploads","attribute":"maximum upload size","scope":"Pro plan","value":"50","unit":"MB","quote":"Max upload size | 5 MB | 50 MB"}]}`;

export function buildUserPrompt(page: { url: string; title: string | null }, snippets: ModelSnippet[]): string {
  const head = `Page: ${page.title ?? "(untitled)"} (${page.url})`;
  const body = snippets.map((s) => {
    const lines = [`[${s.id}] Heading: ${s.headingPath.length ? s.headingPath.join(" > ") : "(none)"}`];
    if (s.tableHeader) lines.push(`Table header: ${s.tableHeader}`);
    if (s.lead) lines.push(`Lead-in: ${s.lead}`);
    lines.push(`Text: ${s.text}`);
    if (s.notListed && s.notListed.length > 0) lines.push(`Not listed yet: ${s.notListed.join("; ")}`);
    return lines.join("\n");
  });
  return `${head}\n\n${body.join("\n\n")}`;
}

/** Added to the system prompt on a follow-up ask. */
export const FOLLOW_UP_NOTE =
  'Some snippets end with a "Not listed yet" line. Those figures are in the text but were left out of an earlier answer. For each snippet, return facts only for the listed figures that are hard facts, and "facts":[] when none of them is one. Do not repeat anything else.';

const digitsInValue = (value: string): string[] => (value.replace(/,/g, "").match(/\d+(?:\.\d+)?/g) ?? []).map((d) => String(Number(d)));

/**
 * The figures in a snippet that none of its facts accounts for. A fact accounts for a figure when its
 * value holds the figure's number. This is code's completeness check on the model's answer.
 */
export function uncoveredFigures(snippetText: string, facts: { value: string }[]): string[] {
  const have = new Set<string>();
  let unlimited = false;
  for (const f of facts) {
    for (const d of digitsInValue(f.value)) have.add(d);
    if (/unlimited|no limit/i.test(f.value)) unlimited = true;
  }
  const missing: string[] = [];
  for (const fig of findFigures(snippetText)) {
    if (!fig.numbers.some((n) => have.has(n)) && !missing.includes(fig.text)) missing.push(fig.text);
  }
  if (hasUnlimitedWord(snippetText) && !unlimited && facts.length === 0) missing.push("unlimited");
  return missing;
}

export type ParsedOutput =
  | { ok: true; bySnippet: Map<number, { facts: ExtractedFact[]; invalid: number }> }
  | { ok: false; error: string };

function sliceJson(text: string): string {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fenced ? fenced[1] : text;
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  return start >= 0 && end > start ? body.slice(start, end + 1) : body;
}

const Container = z.object({
  snippets: z.array(z.object({ id: z.number().int(), facts: z.array(z.unknown()) })),
});

/** Parses a model reply. A reply that is not the expected JSON is an error; a single bad fact is only counted. */
export function parseExtractionOutput(text: string): ParsedOutput {
  let raw: unknown;
  try {
    raw = JSON.parse(sliceJson(text));
  } catch (err) {
    return { ok: false, error: `not valid JSON: ${String((err as Error).message).slice(0, 120)}` };
  }
  const container = Container.safeParse(raw);
  if (!container.success) return { ok: false, error: `wrong shape: ${container.error.issues[0]?.message ?? "unknown"}` };
  const bySnippet = new Map<number, { facts: ExtractedFact[]; invalid: number }>();
  for (const s of container.data.snippets) {
    const entry = bySnippet.get(s.id) ?? { facts: [], invalid: 0 };
    for (const f of s.facts) {
      const parsed = FactSchema.safeParse(f);
      if (parsed.success) entry.facts.push(parsed.data);
      else entry.invalid++;
    }
    bySnippet.set(s.id, entry);
  }
  return { ok: true, bySnippet };
}

export type Rejection = "quote_not_on_page" | "value_not_in_quote";

export interface VerifiedFact extends ExtractedFact {
  /** Where the quote starts in the page text. */
  quoteOffset: number;
  /** The quote as written on the page. */
  quote: string;
  norm: NormQuantity | null;
}

const digitsOf = (s: string): string[] => (s.replace(/,/g, "").match(/\d+(?:\.\d+)?/g) ?? []).map((d) => String(Number(d)));

/**
 * Code's checks on one fact: the quote must be word for word in its snippet (and so on the page),
 * and every number in the value must be in the quote. Returns the fact with its position and
 * normalised value, or the reason it was rejected.
 */
export function verifyFact(
  fact: ExtractedFact,
  snippet: { text: string; offset: number },
): { ok: true; fact: VerifiedFact } | { ok: false; reason: Rejection } {
  const at = findQuote(snippet.text, fact.quote);
  if (!at) return { ok: false, reason: "quote_not_on_page" };
  const inQuote = new Set(digitsOf(at.text));
  const wanted = digitsOf(fact.value);
  if (wanted.some((d) => !inQuote.has(d))) return { ok: false, reason: "value_not_in_quote" };
  return {
    ok: true,
    fact: { ...fact, quote: at.text, quoteOffset: snippet.offset + at.start, norm: normaliseFactValue(fact.value, fact.unit, fact.attribute) },
  };
}
