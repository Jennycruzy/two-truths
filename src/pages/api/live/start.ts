import type { APIRoute } from "astro";
import { openDb } from "../../../lib/db";
import { callerBucket } from "../../../lib/ratelimit";
import { startCheck, VISITOR_GAP_SECONDS } from "../../../lib/livecheck";
import { CHIP_POOL, pickChips, savedInfo } from "../../../lib/live-sites";
import { guardPost } from "../../../lib/request-guard";

const headers = { "content-type": "application/json", "cache-control": "no-store" };
const json = (status: number, body: unknown, extra: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { ...headers, ...extra } });

// Starts a capped live check of a docs site a visitor pasted, or says why not. Body: {"url": "docs.example.com"}.
// A site with a saved edition answers with its address at once; a check already running for the site is joined.
export const POST: APIRoute = async ({ request, url, clientAddress }) => {
  const turnedAway = guardPost(request, url);
  if (turnedAway) return turnedAway;
  const body = (await request.json().catch(() => null)) as { url?: unknown; chip?: unknown } | null;
  if (!body || typeof body.url !== "string") return json(400, { ok: false, error: "paste the address of a docs site" });
  try {
    const db = openDb();
    const r = await startCheck(db, { input: body.url, chip: body.chip === true, bucket: callerBucket("live", clientAddress, Date.now, process.env.RATE_SALT, { stable: true }) });
    if (r.kind === "saved") {
      const info = await savedInfo(db, r.domain).catch(() => null);
      const chips = pickChips(CHIP_POOL, new Set<string>(), 5);
      return json(200, { ok: true, saved: true, domain: r.domain, edition: `/app/site/${r.domain}`, info, chips });
    }
    if (r.kind === "refused" && r.reason === "visitor") {
      // a visitor inside the wait gets the site's latest saved run to watch again, and the time left; never a bare refusal
      const info = r.edition ? await savedInfo(db, r.edition.replace("/app/site/", "")).catch(() => null) : null;
      return json(200, { ok: true, wait: true, retryAfter: r.retryAfter, id: r.replayId ?? null, domain: new URL(r.edition ?? "https://x/").pathname.split("/").pop() || null, edition: r.edition ?? null, info, chips: pickChips(CHIP_POOL, new Set<string>(), 5), message: r.error });
    }
    if (r.kind === "refused") {
      const status = r.reason === "invalid" ? 400 : r.reason === "busy" ? 503 : 429;
      return json(status, { ok: false, reason: r.reason, error: r.error, budget: r.budget ?? null }, r.retryAfter ? { "retry-after": String(r.retryAfter) } : {});
    }
    if (r.kind === "started") {
      // The background function claims the check by its id; it needs no secret because it only runs checks that were queued here.
      const res = await fetch(new URL("/api/live/run", url.origin), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ checkId: r.id }) }).catch(() => null);
      if (!res || ![200, 202].includes(res.status)) {
        await db.sql`UPDATE live_checks SET status = 'failed', error = 'the check could not be started', finished_at = NOW() WHERE id = ${r.id}`;
        return json(502, { ok: false, error: "the check could not be started, try again in a minute" });
      }
    }
    return json(200, { ok: true, id: r.id, domain: r.domain, joined: r.kind === "joined", nextIn: r.kind === "started" ? VISITOR_GAP_SECONDS : undefined });
  } catch (err) {
    console.error("live start failed", err);
    return json(500, { ok: false, error: "the check could not be started right now" });
  }
};
