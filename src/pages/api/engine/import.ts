import type { APIRoute } from "astro";
import { openDb } from "../../../lib/db";
import { importRows, manifest, TransferError, type ImportRequest } from "../../../lib/transfer";
import { tokenOk } from "../../../lib/token";

const headers = { "content-type": "application/json", "cache-control": "no-store" };
const refuse = (status: number, error: string) => new Response(JSON.stringify({ ok: false, error }), { status, headers });

// Takes rows from /api/engine/export and upserts them, parents first, in one statement. Safe to run twice. Refuses when
// the target already holds a scan newer than the export. Body: {"newestScan": "<iso>|null", "tables": {"sites": [..]}}.
export const POST: APIRoute = async ({ request }) => {
  if (!tokenOk(request.headers.get("x-probe-token"), process.env.PROBE_TOKEN)) return refuse(401, "not allowed");
  const body = (await request.json().catch(() => null)) as ImportRequest | null;
  if (!body || typeof body.tables !== "object" || body.tables === null) return refuse(400, "tables needed");
  try {
    const db = openDb();
    const result = await importRows(db, { newestScan: body.newestScan ?? null, tables: body.tables });
    return new Response(JSON.stringify({ ok: true, ...result, now: (await manifest(db)).tables }), { headers });
  } catch (e) {
    if (e instanceof TransferError) return refuse(e.status, e.message);
    return refuse(500, "the import failed");
  }
};
