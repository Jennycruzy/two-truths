import type { APIRoute } from "astro";
import { openDb } from "../../../lib/db";
import { exportRows, manifest, TABLES, TransferError } from "../../../lib/transfer";
import { tokenOk } from "../../../lib/token";

const headers = { "content-type": "application/json", "cache-control": "no-store" };
const refuse = (status: number, error: string) => new Response(JSON.stringify({ ok: false, error }), { status, headers });

// The engine tables as JSON, behind the engine token. Without parameters: row counts per table and the newest scan.
// With ?table=<name>&offset=<n>&limit=<n> (limit at most 500): one page of rows in the order the import expects.
export const GET: APIRoute = async ({ request, url }) => {
  if (!tokenOk(request.headers.get("x-probe-token"), process.env.PROBE_TOKEN)) return refuse(401, "not allowed");
  const db = openDb();
  try {
    const table = url.searchParams.get("table");
    if (!table) return new Response(JSON.stringify({ ok: true, order: TABLES.map((t) => t.name), ...(await manifest(db)) }), { headers });
    const offset = Math.max(0, Number(url.searchParams.get("offset") ?? 0) || 0);
    const limit = Math.min(500, Math.max(1, Number(url.searchParams.get("limit") ?? 200) || 200));
    return new Response(JSON.stringify({ ok: true, table, offset, rows: await exportRows(db, table, offset, limit) }), { headers });
  } catch (e) {
    if (e instanceof TransferError) return refuse(e.status, e.message);
    return refuse(500, "the export failed");
  }
};
