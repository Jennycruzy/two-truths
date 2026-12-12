import type { Config } from "@netlify/functions";
import { getDatabase } from "@netlify/database";

export default async () => {
  const headers = { "content-type": "application/json", "cache-control": "no-store" };
  try {
    const db = getDatabase();
    const tables = await db.sql<{ table_name: string }>`
      SELECT table_schema || '.' || table_name AS table_name FROM information_schema.tables
      WHERE table_schema NOT IN ('pg_catalog','information_schema') ORDER BY table_schema, table_name`;
    return new Response(JSON.stringify({ ok: true, tables: tables.map((t) => t.table_name) }, null, 2), { headers });
  } catch (err) {
    return new Response(JSON.stringify({ ok: false, error: String(err).slice(0, 200) }), { status: 500, headers });
  }
};

export const config: Config = {
  path: "/api/health/db",
  method: "GET",
  rateLimit: { windowLimit: 30, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
