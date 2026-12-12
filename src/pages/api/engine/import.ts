import type { APIRoute } from "astro";
import { openDb } from "../../../lib/db";
import { importRows, manifest, MAX_BODY_BYTES, TransferError, type ImportRequest } from "../../../lib/transfer";
import { tokenOk } from "../../../lib/token";

const headers = { "content-type": "application/json", "cache-control": "no-store" };
const refuse = (status: number, error: string) => new Response(JSON.stringify({ ok: false, error }), { status, headers });

// Takes rows from /api/engine/export and adds the ones this database does not have, matched by what they are and not by
// id. Safe to run twice: rows already here are left as they are. Body: {"source": "<name>", "fresh": true, "tables": {"sites": [..]}}.
export const POST: APIRoute = async ({ request }) => {
  if (!tokenOk(request.headers.get("x-probe-token"), process.env.PROBE_TOKEN)) return refuse(401, "not allowed");
  const text = await request.text();
  if (Buffer.byteLength(text) > MAX_BODY_BYTES) return refuse(413, "the request is too large");
  const body = (() => {
    try {
      return JSON.parse(text) as ImportRequest;
    } catch {
      return null;
    }
  })();
  if (!body || typeof body.tables !== "object" || body.tables === null) return refuse(400, "tables needed");
  try {
    const db = openDb();
    const result = await importRows(db, { source: typeof body.source === "string" ? body.source : undefined, fresh: body.fresh === true, publish: body.publish === true, tables: body.tables });
    return new Response(JSON.stringify({ ok: true, ...result, now: (await manifest(db)).tables }), { headers });
  } catch (e) {
    if (e instanceof TransferError) return refuse(e.status, e.message);
    return refuse(500, "the import failed");
  }
};
