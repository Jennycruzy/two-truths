import type { APIRoute } from "astro";
import { openDb } from "../../../lib/db";
import { allowRequest, callerBucket } from "../../../lib/ratelimit";
import { answerRound } from "../../../lib/game";
import { guardPost } from "../../../lib/request-guard";

const headers = { "content-type": "application/json", "cache-control": "no-store" };
const json = (status: number, body: unknown, extra: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { ...headers, ...extra } });

// A player's pick for one round: {"clash": 12, "pick": "clash" | "not_clash"}. The pick is stored (the card, the pick and whether it was right;
// no personal data) and the answer comes back with how many players spotted it.
export const POST: APIRoute = async ({ request, clientAddress, url }) => {
  const turnedAway = guardPost(request, url);
  if (turnedAway) return turnedAway;
  const body = (await request.json().catch(() => null)) as { clash?: unknown; pick?: unknown } | null;
  if (!body || !Number.isInteger(body.clash) || typeof body.pick !== "string") return json(400, { ok: false, error: "a round and a pick are needed" });
  if (body.pick !== "clash" && body.pick !== "not_clash") return json(400, { ok: false, error: "the pick must be clash or not_clash" });
  try {
    const db = openDb();
    if (!(await allowRequest(db, callerBucket("play", clientAddress), 120, 60))) return json(429, { ok: false, error: "too many picks, try again in a minute" }, { "retry-after": "60" });
    const a = await answerRound(db, body.clash as number, body.pick);
    // a deck can be a few minutes old: a round that was hidden since is withdrawn, not an error
    if (!a) return json(200, { ok: false, withdrawn: true, error: "This round was withdrawn, so it does not count. On to the next one." });
    return json(200, { ok: true, ...a });
  } catch (err) {
    console.error("play answer failed", err);
    return json(500, { ok: false, error: "the answer could not be read right now" });
  }
};
