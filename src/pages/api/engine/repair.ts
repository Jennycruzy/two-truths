import type { APIRoute } from "astro";
import { openDb } from "../../../lib/db";
import { repairFixSides } from "../../../lib/store";
import { tokenOk } from "../../../lib/token";

const headers = { "content-type": "application/json", "cache-control": "no-store" };

// For the engine token only. POST {"what": "fix_sides"}: sets the side each fix rewords from the words the fix shares with each
// side's quote, for editions whose pairs were turned round by an older migration. Says how many it corrected.
export const POST: APIRoute = async ({ request }) => {
  if (!tokenOk(request.headers.get("x-probe-token"), process.env.PROBE_TOKEN)) {
    return new Response(JSON.stringify({ ok: false, error: "not allowed" }), { status: 401, headers });
  }
  try {
    const body = (await request.json().catch(() => ({}))) as { what?: string };
    if (body.what !== "fix_sides") return new Response(JSON.stringify({ ok: false, error: "what must be fix_sides" }), { status: 400, headers });
    return new Response(JSON.stringify({ ok: true, corrected: await repairFixSides(openDb()) }), { headers });
  } catch (e) {
    console.error("repair failed", e instanceof Error ? e.message : e);
    return new Response(JSON.stringify({ ok: false, error: "the request failed" }), { status: 500, headers });
  }
};
