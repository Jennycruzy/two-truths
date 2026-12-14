import type { APIRoute } from "astro";
import { openDb } from "../../../lib/db";
import { allowRequest, callerBucket } from "../../../lib/ratelimit";
import { recordResult } from "../../../lib/game";
import { guardPost } from "../../../lib/request-guard";

const headers = { "content-type": "application/json", "cache-control": "no-store" };
const json = (status: number, body: unknown, extra: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { ...headers, ...extra } });

// A finished game: {"score": 6, "rounds": 8}. Stores the score as a share of the rounds (no personal data) and says how many of the
// earlier players it beat, once at least 20 games are stored.
export const POST: APIRoute = async ({ request, clientAddress, url }) => {
  const turnedAway = guardPost(request, url);
  if (turnedAway) return turnedAway;
  const body = (await request.json().catch(() => null)) as { score?: unknown; rounds?: unknown } | null;
  if (!body || !Number.isInteger(body.score) || !Number.isInteger(body.rounds)) return json(400, { ok: false, error: "a score and a number of rounds are needed" });
  try {
    const db = openDb();
    if (!(await allowRequest(db, callerBucket("playresult", clientAddress), 20, 60))) return json(429, { ok: false, error: "too many results, try again in a minute" }, { "retry-after": "60" });
    const r = await recordResult(db, body.score as number, body.rounds as number);
    if (!r) return json(400, { ok: false, error: "that score does not fit that number of rounds" });
    return json(200, { ok: true, ...r });
  } catch (err) {
    console.error("play result failed", err);
    return json(500, { ok: false, error: "the result could not be saved right now" });
  }
};
