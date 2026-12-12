import type { APIRoute } from "astro";
import { openDb } from "../../../lib/db";
import { cachedEngineStatus } from "../../../lib/status";
import { MODEL_KEY } from "../../../lib/extract";
import { cacheGet, listClashes, listPairs } from "../../../lib/store";
import { allowRequest, callerBucket } from "../../../lib/ratelimit";
import { tokenOk } from "../../../lib/token";

const PAGE_MAX = 100;

const headers = { "content-type": "application/json", "cache-control": "no-store" };

// Public, read-only numbers from the engine, behind a request limit per caller. With ?site=<domain>&pairs=1 or
// &clashes=1 it also lists that site's pairs or clashes, at most 100 a page (?offset=&limit=), with both quotes word
// for word. Cached model answers and raw facts are for the engine token only.
export const GET: APIRoute = async ({ url, request, clientAddress }) => {
  const admin = tokenOk(request.headers.get("x-probe-token"), process.env.PROBE_TOKEN);
  try {
    const db = openDb();
    if (!admin && !(await allowRequest(db, callerBucket("status", clientAddress), 60, 60))) {
      return new Response(JSON.stringify({ ok: false, error: "too many requests, try again in a minute" }), { status: 429, headers: { ...headers, "retry-after": "60" } });
    }
    const status = await cachedEngineStatus(db);
    const domain = url.searchParams.get("site");
    const offset = Math.max(0, Number(url.searchParams.get("offset") ?? 0) || 0);
    const limit = Math.min(PAGE_MAX, Math.max(1, Number(url.searchParams.get("limit") ?? PAGE_MAX) || PAGE_MAX));
    const listing = domain ? (url.searchParams.get("pairs") ? "pairs" : url.searchParams.get("clashes") ? "clashes" : null) : null;
    if (domain && listing) {
      const [site] = await db.sql<{ id: number }>`SELECT id FROM sites WHERE domain = ${domain} AND published_at IS NOT NULL`;
      // One more than asked for tells whether there is a next page.
      const rows = site ? await (listing === "pairs" ? listPairs : listClashes)(db, site.id, { offset, limit: limit + 1 }) : [];
      const more = rows.length > limit;
      return new Response(JSON.stringify({ ...status, [listing]: rows.slice(0, limit), offset, limit, next: more ? offset + limit : null }, null, 2), { headers });
    }
    const recording = url.searchParams.get("recording");
    const fragment = url.searchParams.get("facts");
    if ((recording || (domain && fragment)) && !admin) return new Response(JSON.stringify({ ok: false, error: "not allowed" }), { status: 401, headers });
    if (recording) {
      const modelKey = recording.startsWith("jury") ? "jury" : MODEL_KEY(url.searchParams.get("model") ?? "claude-haiku-5-5");
      const raw = await cacheGet(db, `rec:${recording}`, "recording", modelKey);
      return new Response(raw ?? JSON.stringify({ error: "no such recording" }), { status: raw ? 200 : 404, headers });
    }
    if (domain && fragment) {
      const rows = await db.sql`
        SELECT f.id, f.model, f.quote_offset, p.url, f.subject, f.attribute, f.scope, f.value_text, f.unit, f.quote, f.qualifier, f.dimension, f.unit_norm, f.value_norm, f.value_norm_hi
        FROM facts f JOIN pages p ON p.id = f.page_id JOIN sites s ON s.id = p.site_id
        WHERE s.domain = ${domain} AND p.url LIKE ${"%" + fragment + "%"} AND f.page_sha = p.sha256 AND f.import_batch IS NULL AND p.import_batch IS NULL
        ORDER BY f.id LIMIT 200`;
      return new Response(JSON.stringify({ facts: rows }, null, 2), { headers });
    }
    return new Response(JSON.stringify(status, null, 2), { headers });
  } catch (err) {
    console.error("status failed", err);
    return new Response(JSON.stringify({ ok: false, error: "the numbers could not be read right now" }), { status: 500, headers });
  }
};
