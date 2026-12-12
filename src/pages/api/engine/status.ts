import type { APIRoute } from "astro";
import { openDb } from "../../../lib/db";
import { engineStatus } from "../../../lib/status";
import { MODEL_KEY } from "../../../lib/extract";
import { cacheGet, listClashes, listPairs } from "../../../lib/store";

const headers = { "content-type": "application/json", "cache-control": "no-store" };

// Public, read-only numbers from the engine. With ?site=<domain>&pairs=1 it also lists the
// pairs found for that site, with both quotes word for word. ?site=<domain>&facts=<part of a page address>
// lists the facts read from matching pages.
export const GET: APIRoute = async ({ url }) => {
  try {
    const db = openDb();
    const status = await engineStatus(db);
    const domain = url.searchParams.get("site");
    if (domain && url.searchParams.get("pairs")) {
      const [site] = await db.sql<{ id: number }>`SELECT id FROM sites WHERE domain = ${domain}`;
      const pairs = site ? await listPairs(db, site.id) : [];
      return new Response(JSON.stringify({ ...status, pairs }, null, 2), { headers });
    }
    if (domain && url.searchParams.get("clashes")) {
      const [site] = await db.sql<{ id: number }>`SELECT id FROM sites WHERE domain = ${domain}`;
      const clashes = site ? await listClashes(db, site.id) : [];
      return new Response(JSON.stringify({ ...status, clashes }, null, 2), { headers });
    }
    const recording = url.searchParams.get("recording");
    if (recording) {
      const modelKey = recording.startsWith("jury") ? "jury" : MODEL_KEY(url.searchParams.get("model") ?? "claude-haiku-5-5");
      const raw = await cacheGet(db, `rec:${recording}`, "recording", modelKey);
      return new Response(raw ?? JSON.stringify({ error: "no such recording" }), { status: raw ? 200 : 404, headers });
    }
    const fragment = url.searchParams.get("facts");
    if (domain && fragment) {
      const rows = await db.sql`
        SELECT f.id, f.model, f.quote_offset, p.url, f.subject, f.attribute, f.scope, f.value_text, f.unit, f.quote, f.qualifier, f.dimension, f.unit_norm, f.value_norm, f.value_norm_hi
        FROM facts f JOIN pages p ON p.id = f.page_id JOIN sites s ON s.id = p.site_id
        WHERE s.domain = ${domain} AND p.url LIKE ${"%" + fragment + "%"} AND f.page_sha = p.sha256
        ORDER BY f.id LIMIT 200`;
      return new Response(JSON.stringify({ facts: rows }, null, 2), { headers });
    }
    return new Response(JSON.stringify(status, null, 2), { headers });
  } catch (err) {
    return new Response(JSON.stringify({ ok: false, error: String(err).slice(0, 200) }), { status: 500, headers });
  }
};
