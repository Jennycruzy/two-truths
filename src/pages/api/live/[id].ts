import type { APIRoute } from "astro";
import { openDb } from "../../../lib/db";
import { allowRequest, callerBucket } from "../../../lib/ratelimit";
import { liveState } from "../../../lib/livecheck";
import { cardId } from "../../../lib/site-lookup";

const headers = { "content-type": "application/json", "cache-control": "no-store" };

// The numbers of a live check so far and the Netlify AI Gateway calls after ?after=<event id>.
export const GET: APIRoute = async ({ params, url, clientAddress }) => {
  const id = cardId(params.id);
  if (!id) return new Response(JSON.stringify({ ok: false, error: "no such check" }), { status: 404, headers });
  try {
    const db = openDb();
    if (!(await allowRequest(db, callerBucket("livepoll", clientAddress), 240, 60))) {
      return new Response(JSON.stringify({ ok: false, error: "too many requests, try again in a minute" }), { status: 429, headers: { ...headers, "retry-after": "60" } });
    }
    const after = Math.max(0, Number(url.searchParams.get("after") ?? 0) || 0);
    const state = await liveState(db, id, after);
    if (!state) return new Response(JSON.stringify({ ok: false, error: "no such check" }), { status: 404, headers });
    return new Response(JSON.stringify({ ok: true, ...state }), { headers });
  } catch (err) {
    console.error("live state failed", err);
    return new Response(JSON.stringify({ ok: false, error: "the check could not be read right now" }), { status: 500, headers });
  }
};
