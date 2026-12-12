import type { APIRoute } from "astro";
import { openDb } from "../../../lib/db";
import { abandonBatch, listBatches } from "../../../lib/transfer";
import { tokenOk } from "../../../lib/token";

const headers = { "content-type": "application/json", "cache-control": "no-store" };
const refuse = (status: number, error: string) => new Response(JSON.stringify({ ok: false, error }), { status, headers });

// For the engine token only. GET lists every copy (batch) with its state: open, stale (nothing for 30 minutes), published or
// abandoned, and how many rows it still holds back from the public pages. POST {"abandon": <id>} throws away what an
// unfinished copy brought in and frees its sites.
export const GET: APIRoute = async ({ request }) => {
  if (!tokenOk(request.headers.get("x-probe-token"), process.env.PROBE_TOKEN)) return refuse(401, "not allowed");
  try {
    return new Response(JSON.stringify({ ok: true, batches: await listBatches(openDb()) }, null, 2), { headers });
  } catch (e) {
    console.error("import-batches failed", e instanceof Error ? e.message : e);
    return refuse(500, "the request failed");
  }
};

export const POST: APIRoute = async ({ request }) => {
  if (!tokenOk(request.headers.get("x-probe-token"), process.env.PROBE_TOKEN)) return refuse(401, "not allowed");
  try {
    const body = (await request.json().catch(() => ({}))) as { abandon?: unknown };
    if (typeof body.abandon !== "number" || !Number.isInteger(body.abandon)) return refuse(400, "abandon must be a batch id");
    const done = await abandonBatch(openDb(), body.abandon);
    return new Response(JSON.stringify({ ok: true, abandoned: done }), { headers });
  } catch (e) {
    console.error("import-batches failed", e instanceof Error ? e.message : e);
    return refuse(500, "the request failed");
  }
};
