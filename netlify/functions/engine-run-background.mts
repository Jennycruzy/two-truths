import { requirePrices } from "../../src/lib/extract.ts";
import type { Config } from "@netlify/functions";
import { openDb } from "../../src/lib/db.ts";
import { syncFixes } from "../../src/lib/fixtracker.ts";
import { applyDatedPages, pageCapFrom, runCrawl, runExtract, runJury, runJuryRecord, runPair, runRecord, userAgent, type RecordPage } from "../../src/lib/engine.ts";
import { JURY_MEMBERS, STRONG_MEMBERS, buildJuryPrompt, JURY_SYSTEM, type JuryMember, type JuryPair } from "../../src/core/jury.ts";
import { cacheDelete, cachePut } from "../../src/lib/store.ts";
import { callModel } from "../../src/lib/gateway.ts";
import { refreshLanding } from "../../src/lib/landing.ts";
import { tokenOk } from "../../src/lib/token.ts";

// Runs one stage of the engine in the background (up to 15 minutes). The caller gets an
// empty 202 straight away; numbers are written to the runs table and read from /api/engine/status.
// Only requests that carry the engine token do any work.
export default async (req: Request) => {
  const env = process.env;
  const token = env.PROBE_TOKEN;
  if (!tokenOk(req.headers.get("x-probe-token"), token)) {
    console.log("engine run refused: missing or wrong token");
    return;
  }
  const body = (await req.json().catch(() => ({}))) as {
    stage?: string;
    domain?: string;
    census?: boolean;
    model?: string;
    budgetUsd?: number;
    force?: boolean;
    pages?: RecordPage[];
    limit?: number;
    name?: string;
    juryPairs?: JuryPair[];
    gpt?: string;
    members?: JuryMember[];
    strong?: boolean;
    rejudge?: boolean;
    /** A capped census: pages per site the chooser picks, the docs path, pages that are always read, and the label for the row. */
    cap?: number;
    prefix?: string;
    must?: string[];
    label?: string;
  };
  const domain = body.domain ?? "docs.netlify.com";
  const siteUrl = env.URL ?? "https://twotruths-docs.netlify.app";
  const startedAt = Date.now();
  const deadline = startedAt + 13 * 60 * 1000;
  const db = openDb();
  try {
    if (body.stage === "crawl") {
      const r = await runCrawl(db, {
        baseUrl: `https://${domain}`,
        census: body.census === true || typeof body.cap === "number",
        cap: pageCapFrom(env),
        plan: typeof body.cap === "number" ? { cap: body.cap, prefix: body.prefix, must: body.must, label: body.label ?? "pricing, limits and quotas pages" } : undefined,
        userAgent: userAgent(siteUrl),
        deadline,
      });
      console.log("crawl done", JSON.stringify(r));
    } else if (body.stage === "extract") {
      const model = body.model ?? "claude-haiku-5-5";
      const [site] = await db.sql<{ id: number }>`SELECT id FROM sites WHERE domain = ${domain}`;
      if (!site) throw new Error(`no crawled site ${domain}`);
      const r = await runExtract(db, {
        siteId: site.id,
        model,
        budgetUsd: body.budgetUsd ?? 0.3,
        force: body.force === true,
        deadline,
        call: async (system, user, maxTokens) => {
          const reply = await callModel("anthropic", model, user, maxTokens, env, { system });
          return { ok: reply.ok, text: reply.text, tokensIn: reply.tokensIn, tokensOut: reply.tokensOut, ms: reply.ms, error: reply.error };
        },
      });
      console.log("extract done", JSON.stringify({ ...r, stats: { ...r.stats } }));
    } else if (body.stage === "pair") {
      const [site] = await db.sql<{ id: number }>`SELECT id FROM sites WHERE domain = ${domain}`;
      if (!site) throw new Error(`no crawled site ${domain}`);
      const r = await runPair(db, site.id, body.model ?? "claude-haiku-5-5", { deadline });
      console.log("pair done", JSON.stringify(r));
    } else if (body.stage === "dated") {
      const [site] = await db.sql<{ id: number }>`SELECT id FROM sites WHERE domain = ${domain}`;
      if (!site) throw new Error(`no crawled site ${domain}`);
      console.log("dated done", JSON.stringify(await applyDatedPages(db, site.id)));
    } else if (body.stage === "jury" || body.stage === "jury-record" || body.stage === "jury-probe") {
      const members = body.members ?? JURY_MEMBERS.map((m) => (m.id === "gpt" && body.gpt ? { ...m, model: body.gpt } : m));
      requirePrices(members.map((m) => m.model));
      const call = async (member: JuryMember, system: string, user: string, maxTokens: number) => {
        const reply = await callModel(member.provider, member.model, user, maxTokens, env, { system, short: true });
        return { ok: reply.ok, text: reply.text, tokensIn: reply.tokensIn, tokensOut: reply.tokensOut, ms: reply.ms, error: reply.error };
      };
      if (body.stage === "jury-probe") {
        const sample: JuryPair = {
          a: { url: "https://docs.example.test/backups", title: "Backups", headingPath: ["Limits"], quote: "Free | 3 days", subject: "Database", attribute: "backup retention", scope: "Free plan", value: "3", unit: "days" },
          b: { url: "https://docs.example.test/plans", title: "Plans", headingPath: ["Plans"], quote: "7-day backup retention", subject: "Database", attribute: "backup retention", scope: "Free plan", value: "7", unit: "days" },
        };
        const out: Record<string, unknown> = {};
        for (const m of members) out[m.id] = { model: m.model, ...(await call(m, JURY_SYSTEM, buildJuryPrompt(sample), 600)) };
        await cacheDelete(db, "rec:jury-probe", "recording", "jury");
        await cachePut(db, "rec:jury-probe", "recording", "jury", JSON.stringify(out));
        console.log("jury probe done");
      } else if (body.stage === "jury-record") {
        const r = await runJuryRecord(db, body.name ?? "jury", body.juryPairs ?? [], { members, call, budgetUsd: body.budgetUsd ?? 0.3, deadline });
        console.log("jury record done", JSON.stringify(r));
      } else {
        const [site] = await db.sql<{ id: number }>`SELECT id FROM sites WHERE domain = ${domain}`;
        if (!site) throw new Error(`no crawled site ${domain}`);
        const r = await runJury(db, site.id, body.model ?? "claude-haiku-5-5", { members, strong: undefined, // the stronger jury (claude-sonnet-5-5, gpt-5.4-mini) is not asked: its calls cost the most
           rejudge: body.rejudge === true, call, budgetUsd: body.budgetUsd ?? 0.3, limit: body.limit, deadline });
        console.log("jury done", JSON.stringify(r));
      }
    } else if (body.stage === "fixes") {
      console.log("fixes done", JSON.stringify(await syncFixes(db, { fetchImpl: fetch as never, userAgent: userAgent(siteUrl) })));
    } else if (body.stage === "landing") {
      const r = await refreshLanding(db, { userAgent: userAgent(siteUrl), timeoutMs: 8000, maxBytes: 3_000_000, fetchImpl: fetch });
      console.log("landing done", JSON.stringify(r));
    } else if (body.stage === "record") {
      const model = body.model ?? "claude-haiku-5-5";
      const r = await runRecord(db, body.pages ?? [], {
        model,
        budgetUsd: body.budgetUsd ?? 0.3,
        deadline,
        call: async (system, user, maxTokens) => {
          const reply = await callModel("anthropic", model, user, maxTokens, env, { system });
          return { ok: reply.ok, text: reply.text, tokensIn: reply.tokensIn, tokensOut: reply.tokensOut, ms: reply.ms, error: reply.error };
        },
      });
      console.log("record done", JSON.stringify(r));
    } else {
      console.log("engine run: unknown stage", body.stage);
    }
  } catch (err) {
    const cause = (err as { cause?: { message?: string } } | null)?.cause?.message;
    console.log("engine run failed", `${String(err).slice(0, 120)} | ${cause ? `cause: ${String(cause).slice(0, 400)}` : "no cause given"}`);
  }
};

export const config: Config = {
  path: "/api/engine/run",
  method: "POST",
  background: true,
};
