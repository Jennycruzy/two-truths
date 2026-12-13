import type { Config } from "@netlify/functions";
import { openDb } from "../../src/lib/db.ts";
import { userAgent } from "../../src/lib/engine.ts";
import { callModel } from "../../src/lib/gateway.ts";
import { EXTRACT_MODEL, runLiveCheck } from "../../src/lib/livecheck.ts";
import { pinnedFetch } from "../../src/lib/pinned-fetch.ts";

// Runs one live check a visitor started (up to 15 minutes). It takes only the id of a check that the start route queued, and
// claims it once, so a repeated request does nothing. Every model call goes through Netlify AI Gateway.
export default async (req: Request) => {
  const body = (await req.json().catch(() => ({}))) as { checkId?: unknown };
  const id = Number(body.checkId);
  if (!Number.isInteger(id) || id < 1) return;
  const env = process.env;
  const siteUrl = env.URL ?? "https://twotruths-docs.netlify.app";
  try {
    const r = await runLiveCheck(openDb(), id, {
      fetchImpl: pinnedFetch,
      userAgent: userAgent(siteUrl),
      deadline: Date.now() + 11 * 60 * 1000,
      callExtract: async (system, user, maxTokens) => {
        const reply = await callModel("anthropic", EXTRACT_MODEL, user, maxTokens, env, { system });
        return { ok: reply.ok, text: reply.text, tokensIn: reply.tokensIn, tokensOut: reply.tokensOut, ms: reply.ms, error: reply.error };
      },
      callJury: async (member, system, user, maxTokens) => {
        const reply = await callModel(member.provider, member.model, user, maxTokens, env, { system, short: true });
        return { ok: reply.ok, text: reply.text, tokensIn: reply.tokensIn, tokensOut: reply.tokensOut, ms: reply.ms, error: reply.error };
      },
    });
    console.log("live check", id, JSON.stringify(r));
  } catch (err) {
    console.log("live check failed", id, String(err).slice(0, 200));
  }
};

export const config: Config = {
  path: "/api/live/run",
  method: "POST",
  background: true,
};
