import type { Config } from "@netlify/functions";
import { callModel, type Provider } from "../../src/lib/gateway.ts";

const QUESTION = "How long are free-plan Netlify Database backups kept?";
const PAGES = [
  "https://docs.netlify.com/build/data-and-storage/netlify-database/backup-and-recovery.md",
  "https://docs.netlify.com/build/data-and-storage/netlify-database/billing-and-usage.md",
  "https://docs.netlify.com/manage/billing/billing-for-credit-based-plans/credit-based-pricing-plans.md",
];
const MODELS: { provider: Provider; model: string }[] = [
  { provider: "anthropic", model: "claude-haiku-5-5" },
  { provider: "openai", model: "gpt-5.4-mini" },
  { provider: "gemini", model: "gemini-3.5-flash-lite" },
];

// Returns the header row of each table that mentions the pattern, then its Free-plan and matching rows.
function tableLines(md: string, pattern: RegExp): string[] {
  const lines = md.split("\n");
  const out: string[] = [];
  lines.forEach((line, i) => {
    if (!line.startsWith("|")) return;
    let j = i;
    while (j > 0 && lines[j - 1].startsWith("|")) j--;
    const header = lines[j];
    const isFreeRow = /^\|\s*Free\s*\|/.test(line) && pattern.test(header);
    if (isFreeRow || (pattern.test(line) && j !== i)) out.push(header, line);
  });
  return out;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body, null, 2), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

export default async (req: Request) => {
  const token = process.env.PROBE_TOKEN;
  if (!token || req.headers.get("x-probe-token") !== token) return json({ error: "not allowed" }, 403);
  const passages: { url: string; lines: string[] }[] = [];
  for (const url of PAGES) {
    const md = await (await fetch(url)).text();
    passages.push({ url, lines: tableLines(md, /backup retention/i) });
  }
  const context = passages.map((p) => `Source: ${p.url}\n${p.lines.join("\n")}`).join("\n\n");
  const prompt = `Answer using only the documentation excerpts below. Give a short direct answer.\n\n${context}\n\nQuestion: ${QUESTION}`;
  const answers = await Promise.all(MODELS.map((m) => callModel(m.provider, m.model, prompt, 400, process.env)));
  return json({ question: QUESTION, passages, answers });
};

export const config: Config = {
  path: "/api/health/witness",
  method: "GET",
  rateLimit: { windowLimit: 10, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
