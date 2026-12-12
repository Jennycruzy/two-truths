import type { APIRoute } from "astro";
import { openDb } from "../../../lib/db";
import { clearFlags, decideFix, flagCounts, pendingFixes } from "../../../lib/engagement";
import { tokenOk } from "../../../lib/token";

const headers = { "content-type": "application/json", "cache-control": "no-store" };
const deny = () => new Response(JSON.stringify({ ok: false, error: "not allowed" }), { status: 401, headers });

// What readers sent, behind the engine token: the "Not a clash?" counts per card and the fix links waiting for approval.
export const GET: APIRoute = async ({ request }) => {
  if (!tokenOk(request.headers.get("x-probe-token"), process.env.PROBE_TOKEN)) return deny();
  const db = openDb();
  return new Response(JSON.stringify({ flags: await flagCounts(db), pendingFixes: await pendingFixes(db) }, null, 2), { headers });
};

// {"action": "clear_flags", "clash": 12} after a person looked again; {"action": "approve_fix" | "reject_fix", "id": 3}.
export const POST: APIRoute = async ({ request }) => {
  if (!tokenOk(request.headers.get("x-probe-token"), process.env.PROBE_TOKEN)) return deny();
  const body = (await request.json().catch(() => null)) as { action?: string; clash?: number; id?: number } | null;
  const db = openDb();
  if (body?.action === "clear_flags" && Number.isInteger(body.clash)) {
    return new Response(JSON.stringify({ ok: true, cleared: await clearFlags(db, body.clash as number) }), { headers });
  }
  if ((body?.action === "approve_fix" || body?.action === "reject_fix") && Number.isInteger(body.id)) {
    const done = await decideFix(db, body.id as number, body.action === "approve_fix");
    return new Response(JSON.stringify({ ok: done }), { status: done ? 200 : 404, headers });
  }
  return new Response(JSON.stringify({ ok: false, error: "action is clear_flags (clash), approve_fix or reject_fix (id)" }), { status: 400, headers });
};
