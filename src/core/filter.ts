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
const RATE = new RegExp(String.raw`(?<![\w.])${NUM}\s*(?:[a-z-]+\s+){0,2}(?:per|/|a|each|every)\s*${PERIOD}\b`, "i");
const SLASH_RATE = new RegExp(String.raw`(?<![\w.])${NUM}\s*[a-z]*\s*/\s*${PERIOD}\b`, "i");
const MONEY = /[$€£]\s?\d|(?<![\w.])\d[\d,]*(?:\.\d+)?\s?(?:usd|eur|gbp|cents?|dollars?|euros?)\b/i;
const PERCENT = /\d\s?%/;
const LIMIT_WORD =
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
function hasPlainNumber(text: string): boolean {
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
