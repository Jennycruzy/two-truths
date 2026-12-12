import type { Config } from "@netlify/functions";
import { getDatabase } from "@netlify/database";

export default async (req: Request) => {
  const headers = { "content-type": "application/json", "cache-control": "no-store" };
  if (!process.env.PROBE_TOKEN || req.headers.get("x-probe-token") !== process.env.PROBE_TOKEN) {
    return new Response(JSON.stringify({ error: "not allowed" }), { status: 403, headers });
  }
  const db = getDatabase();
  await db.sql`INSERT INTO budget (day, credits_used, cap) VALUES (${"2026-01-01"}, ${0}, ${1}) ON CONFLICT (day) DO NOTHING`;
  const rows = await db.sql<{ n: string }>`SELECT count(*)::text AS n FROM budget`;
  const mig = await db.sql<{ name: string }>`SELECT name FROM netlify.migrations ORDER BY name`;
  return new Response(JSON.stringify({ budgetRows: Number(rows[0].n), migrations: mig.map((m) => m.name) }), { headers });
};

export const config: Config = { path: "/api/health/db-write", method: "GET" };
