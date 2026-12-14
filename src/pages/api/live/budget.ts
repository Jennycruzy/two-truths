import type { APIRoute } from "astro";
import { openDb } from "../../../lib/db";
import { budgetToday } from "../../../lib/livecheck";

// The day's live-check budget as it is now. The check page is cached for a short time, so it asks for this instead of printing it.
export const GET: APIRoute = async () => {
  try {
    return new Response(JSON.stringify({ ok: true, budget: await budgetToday(openDb()) }), { headers: { "content-type": "application/json", "cache-control": "no-store" } });
  } catch {
    return new Response(JSON.stringify({ ok: false }), { status: 500, headers: { "content-type": "application/json", "cache-control": "no-store" } });
  }
};
