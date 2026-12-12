import type { APIRoute } from "astro";
import { openDb } from "../../../lib/db";
import { engineStatus } from "../../../lib/status";
import { listPairs } from "../../../lib/store";

const headers = { "content-type": "application/json", "cache-control": "no-store" };

// Public, read-only numbers from the engine. With ?site=<domain>&pairs=1 it also lists the
// pairs found for that site, with both quotes word for word.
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
    return new Response(JSON.stringify(status, null, 2), { headers });
  } catch (err) {
    return new Response(JSON.stringify({ ok: false, error: String(err).slice(0, 200) }), { status: 500, headers });
  }
};
