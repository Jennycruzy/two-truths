import type { Config } from "@netlify/functions";
import { callModel, type Provider } from "../../src/lib/gateway.ts";

const PROBES: { provider: Provider; model: string }[] = [
  { provider: "anthropic", model: "claude-haiku-5-5" },
  { provider: "openai", model: "gpt-5.4-nano" },
  { provider: "gemini", model: "gemini-3.5-flash-lite" },
];

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

// Public callers get a cheap configuration report with no model call. Model calls run
// only when the request carries the probe token that is set in the site environment.
export default async (req: Request) => {
  const env = process.env;
  const configured = {
    anthropic: Boolean(env.ANTHROPIC_API_KEY && env.ANTHROPIC_BASE_URL),
    openai: Boolean(env.OPENAI_API_KEY && env.OPENAI_BASE_URL),
    gemini: Boolean(env.GEMINI_API_KEY && env.GOOGLE_GEMINI_BASE_URL),
  };
  const token = env.PROBE_TOKEN;
  if (!token || req.headers.get("x-probe-token") !== token) {
    return json({ gateway: configured });
  }
  const results = await Promise.all(
    PROBES.map((p) => callModel(p.provider, p.model, "Reply with the single word: ok", 10, env)),
  );
  return json({ gateway: configured, results });
};

export const config: Config = {
  path: "/api/health/gateway",
  method: "GET",
  rateLimit: { windowLimit: 20, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
