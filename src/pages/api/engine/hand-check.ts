import type { APIRoute } from "astro";
import { openDb } from "../../../lib/db";
import { handCheck } from "../../../lib/store";
import { tokenOk } from "../../../lib/token";

const headers = { "content-type": "application/json", "cache-control": "no-store" };

// A person's verdict on a card, behind the same token as the engine run. Body: {"clash": 12, "action": "confirm"} or
// {"clash": 12, "action": "not_clash", "note": "one line"}. Nothing else sets a hand check.
export const POST: APIRoute = async ({ request }) => {
  if (!tokenOk(request.headers.get("x-probe-token"), process.env.PROBE_TOKEN)) {
    return new Response(JSON.stringify({ ok: false, error: "not allowed" }), { status: 401, headers });
  }
  const body = (await request.json().catch(() => null)) as { clash?: number; action?: string; note?: string } | null;
  if (!body || !Number.isInteger(body.clash)) return new Response(JSON.stringify({ ok: false, error: "clash id needed" }), { status: 400, headers });
  const note = (body.note ?? "").trim();
  if (body.action !== "confirm" && body.action !== "not_clash") return new Response(JSON.stringify({ ok: false, error: "action is confirm or not_clash" }), { status: 400, headers });
  if (body.action === "not_clash" && (note.length === 0 || note.length > 240)) {
    return new Response(JSON.stringify({ ok: false, error: "not_clash needs a one-line note of at most 240 characters" }), { status: 400, headers });
  }
  const r = await handCheck(openDb(), body.clash as number, body.action === "confirm" ? { action: "confirm" } : { action: "not_clash", note });
  if (!r) return new Response(JSON.stringify({ ok: false, error: "no such red card or clash" }), { status: 404, headers });
  return new Response(JSON.stringify({ ok: true, ...r }), { headers });
};
