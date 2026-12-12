// Snippet filter: keeps only text that can hold a hard fact, meaning a number sitting next
// to a unit or a limit word. Everything else is never sent to a model.

const NUM = String.raw`\d[\d,]*(?:\.\d+)?`;
const TIME = String.raw`(?:ms|msec|milliseconds?|seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?)`;
const SIZE = String.raw`(?:[kmgtp]i?b|bytes?|(?:kilo|mega|giga|tera|peta)bytes?|[kmg]bps|[kmg]bit)`;
const PERIOD = String.raw`(?:second|minute|hour|day|week|month|year|sec|min|hr|s|m|h|d|mo|yr)`;
const COUNTED = [
  "requests?", "subrequests?", "calls?", "invocations?", "connections?", "concurrent", "buckets?", "objects?",
  "databases?", "tables?", "branches", "projects?", "users?", "members?", "seats?", "workers?", "replicas?",
  "instances?", "events?", "rows?", "records?", "items?", "files?", "characters?", "chars?", "tokens?",
  "credits?", "domains?", "builds?", "deploys?", "deployments?", "functions?", "sites?", "environments?",
  "namespaces?", "keys?", "secrets?", "variables?", "routes?", "rules?", "queries", "query", "vcpus?", "cpus?",
  "cores?", "regions?", "services?", "volumes?", "apps?", "machines?", "nodes?", "pods?", "sessions?",
  "messages?", "queues?", "topics?", "subscribers?", "emails?", "recipients?", "attachments?", "headers?",
  "parameters?", "fields?", "columns?", "indexes", "indices", "index", "pages?", "workflows?", "steps?",
  "retries", "attempts?", "versions?", "backups?", "snapshots?", "checkpoints?", "alerts?", "dashboards?",
  "monitors?", "triggers?", "hooks?", "webhooks?", "endpoints?", "ports?", "threads?", "processes", "tasks?",
  "jobs?", "runs?", "limits?", "mb-?hours?", "gb-?hours?", "units?", "licen[sc]es?", "organi[sz]ations?",
  "teams?", "collaborators?", "repositories", "repos?", "commits?", "branches", "entries",
  "entry", "documents?", "vectors?", "dimensions?", "namespaces?", "indexes", "bindings?", "cron", "crons",
  "tunnels?", "certificates?", "ips?", "addresses", "urls?", "redirects?", "rewrites?", "submissions?", "visitors?", "lookups?", "writes?", "reads?", "operations?", "ops",
  "transactions?", "emails?", "sms", "agents?", "bots?", "notifications?",
].join("|");

const UNIT_AFTER = `(?:${TIME}|${SIZE}|${COUNTED})`;

// A number followed (within a hyphen or a space) by a unit: "7-day", "10 MiB", "5 requests".
const NUMBER_THEN_UNIT = new RegExp(String.raw`(?<![\w.])${NUM}\s*[-–]?\s*${UNIT_AFTER}(?![a-z])`, "i");
// Compact forms like 30s, 5m, 2h, 100ms, 10k.
const COMPACT = /(?<![\w.])\d+(?:ms|s|m|h|d)(?![a-z\d])/;
// A number with a rate period: "10 per second", "100 requests/min", "5 a minute".
const RATE = new RegExp(String.raw`(?<![\w.])${NUM}\s*(?:[a-z-]+\s+){0,2}(?:per\s*|/\s*|(?:a|each|every)\s+)${PERIOD}\b`, "i");
const SLASH_RATE = new RegExp(String.raw`(?<![\w.])${NUM}\s*[a-z]*\s*/\s*(?:${PERIOD}|${COUNTED})\b`, "i");
const MONEY = /[$€£]\s?\d|(?<![\w.])\d[\d,]*(?:\.\d+)?\s?(?:usd|eur|gbp|cents?|dollars?|euros?)\b/i;
const PERCENT = /\d\s?%/;
export const LIMIT_WORD =
  /\b(?:max(?:imum)?|min(?:imum)?|limits?|limited|quotas?|caps?|capped|up to|at most|at least|no more than|no fewer than|fewer than|more than|less than|exceed(?:s|ed|ing)?|defaults?|retention|retain(?:ed|s)?|timeouts?|ttl|expir(?:e|es|ed|y)|allowance|allowed|included)\b/i;
const UNLIMITED = /\b(?:unlimited|no limits?|no maximum|no cap|not limited|without (?:a )?limit)\b/i;

const MIN_LENGTH = 6;

export interface FilterVerdict {
  keep: boolean;
  /** Which rule matched, for tests and for the run log. */
  rule?: "unit" | "rate" | "money" | "percent" | "limit-word" | "unlimited";
}

export function judgeSnippet(text: string): FilterVerdict {
  if (text.length < MIN_LENGTH) return { keep: false };
  if (MONEY.test(text)) return { keep: true, rule: "money" };
  if (PERCENT.test(text)) return { keep: true, rule: "percent" };
  if (NUMBER_THEN_UNIT.test(text) || COMPACT.test(text)) return { keep: true, rule: "unit" };
  if (RATE.test(text) || SLASH_RATE.test(text)) return { keep: true, rule: "rate" };
  if (UNLIMITED.test(text)) return { keep: true, rule: "unlimited" };
  if (/\d/.test(text) && LIMIT_WORD.test(text) && hasPlainNumber(text)) return { keep: true, rule: "limit-word" };
  return { keep: false };
}

/** A digit that is not only part of a version, a year or a status code. */
export function hasPlainNumber(text: string): boolean {
  const stripped = text
    .replace(/\bv?\d+\.\d+\.\d+\b/g, " ")
    .replace(/\b(?:19|20)\d{2}\b/g, " ")
    .replace(/\bHTTP\/?\s?\d(?:\.\d)?\b/gi, " ")
    .replace(/\b[45]\d\d\b(?=\s+(?:error|status|response|code))/gi, " ");
  return /\d/.test(stripped);
}

export function isFactSnippet(text: string): boolean {
  return judgeSnippet(text).keep;
}

export interface Figure {
  /** The figure as written, for example "7-day" or "$19". */
  text: string;
  /** The numbers inside it, with thousands separators removed. */
  numbers: string[];
}

const FIGURE_PATTERNS: RegExp[] = [
  new RegExp(String.raw`(?<![\w.])${NUM}\s*[-–]?\s*${UNIT_AFTER}(?![a-z])`, "gi"),
  /(?<![\w.])\d+(?:ms|s|m|h|d)(?![a-z\d])/g,
  new RegExp(String.raw`(?<![\w.])${NUM}\s*(?:[a-z-]+\s+){0,2}(?:per\s*|/\s*|(?:a|each|every)\s+)${PERIOD}\b`, "gi"),
  new RegExp(String.raw`(?<![\w.])${NUM}\s*/\s*(?:${COUNTED})\b`, "gi"),
  /[$€£]\s?\d[\d,]*(?:\.\d+)?/g,
  /(?<![\w.])\d[\d,]*(?:\.\d+)?\s?(?:usd|eur|gbp|cents?|dollars?|euros?)\b/gi,
  /\d[\d,]*(?:\.\d+)?\s?%/g,
];

/** Every figure in a snippet that looks like a hard value: a number beside a unit, a price, a rate or a percentage. */
export function findFigures(text: string): Figure[] {
  const out: Figure[] = [];
  const seen = new Set<string>();
  for (const re of FIGURE_PATTERNS) {
    for (const m of text.matchAll(re)) {
      const raw = m[0].trim();
      const numbers = (raw.replace(/,/g, "").match(/\d+(?:\.\d+)?/g) ?? []).map((d) => String(Number(d)));
      if (numbers.length === 0) continue;
      const start = (m.index ?? 0) + Math.max(0, m[0].search(/\d/));
      const key = `${start}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ text: raw, numbers });
    }
  }
  return out;
}

export const hasUnlimitedWord = (text: string): boolean => UNLIMITED.test(text);

// A line inside a code block or a protocol transcript that names a limit and gives its number with
// no punctuation between them: "SIZE 5242880", "250 MAX 100". Assignments such as "timeout = 30" or
// "max_connections: 10" are configuration examples, not statements of a limit, and are not matched.
const CODE_LIMIT_LINE = /\b(?:size|limit|max[a-z_]*|min[a-z_]*|timeout|quota|ttl|retention)\s+\d{3,}\b/i;

/** True for a code line that states a limit with a number worth reading. */
export function isLimitCodeLine(line: string): boolean {
  const t = line.trim();
  return t.length >= 6 && t.length <= 200 && !/[={]/.test(t) && CODE_LIMIT_LINE.test(t) && hasPlainNumber(t);
}

/** True when a lead-in line such as "Limits:" or "Default values:" introduces a list of limits. */
export function mentionsLimit(text: string): boolean {
  return LIMIT_WORD.test(text) || UNLIMITED.test(text);
}
