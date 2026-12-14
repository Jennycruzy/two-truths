import type { APIRoute } from "astro";
import { openDb } from "../../../lib/db";
import { figuresNow } from "../../../lib/figures";

// The strip's numbers as they are now, asked for once when a live check ends so the strip moves at once.
export const GET: APIRoute = async () => {
  try {
    return new Response(JSON.stringify({ ok: true, figures: await figuresNow(openDb()) }), { headers: { "content-type": "application/json", "cache-control": "no-store" } });
  } catch {
    return new Response(JSON.stringify({ ok: false }), { status: 500, headers: { "content-type": "application/json", "cache-control": "no-store" } });
  }
};
