import type { Config } from "@netlify/functions";
import { getDatabase } from "@netlify/database";
import { tokenOk } from "../../src/lib/token.ts";

export default async (req: Request) => {
  const headers = { "content-type": "application/json", "cache-control": "no-store" };
  // The list of tables is for the engine token only.
  if (!tokenOk(req.headers.get("x-probe-token"), process.env.PROBE_TOKEN)) {
    return new Response(JSON.stringify({ ok: false, error: "not allowed" }), { status: 401, headers });
  }
  try {
    const db = getDatabase();
    const tables = await db.sql<{ table_name: string }>`
      SELECT table_schema || '.' || table_name AS table_name FROM information_schema.tables
      WHERE table_schema NOT IN ('pg_catalog','information_schema') ORDER BY table_schema, table_name`;
    return new Response(JSON.stringify({ ok: true, tables: tables.map((t) => t.table_name) }, null, 2), { headers });
  } catch (err) {
    console.error("health-db failed", err);
    return new Response(JSON.stringify({ ok: false, error: "the database could not be read" }), { status: 500, headers });
  }
};

export const config: Config = {
  path: "/api/health/db",
  method: "GET",
  rateLimit: { windowLimit: 30, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
