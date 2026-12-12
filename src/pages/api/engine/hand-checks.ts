import type { APIRoute } from "astro";
import { openDb } from "../../../lib/db";
import { tokenOk } from "../../../lib/token";

const headers = { "content-type": "application/json", "cache-control": "no-store" };

// For the engine token only. Lists the checks a person made that could not be tied to one pair when keys were rebuilt
// (?conflicts=1): the same pair checked with different verdicts, or checked twice. A person looks at these again.
// Without the parameter: how many checks there are, and how many are set aside.
export const GET: APIRoute = async ({ request, url }) => {
  if (!tokenOk(request.headers.get("x-probe-token"), process.env.PROBE_TOKEN)) {
    return new Response(JSON.stringify({ ok: false, error: "not allowed" }), { status: 401, headers });
  }
  try {
    const db = openDb();
    if (url.searchParams.get("conflicts")) {
      const rows = await db.sql`
        SELECT c.id, s.domain, c.kind, c.note, c.checked_at, c.pair_key, c.old_key
        FROM hand_check_conflicts c LEFT JOIN sites s ON s.id = c.site_id ORDER BY c.id`;
      return new Response(JSON.stringify({ ok: true, conflicts: rows }, null, 2), { headers });
    }
    const [n] = await db.sql<{ checks: number; set_aside: number; conflicts: number }>`
      SELECT (SELECT count(*) FROM hand_checks)::int AS checks,
             (SELECT count(*) FROM hand_checks WHERE pair_key LIKE E'%\n#set aside %')::int AS set_aside,
             (SELECT count(*) FROM hand_check_conflicts)::int AS conflicts`;
    return new Response(JSON.stringify({ ok: true, ...n }), { headers });
  } catch (e) {
    console.error("hand-checks failed", e instanceof Error ? e.message : e);
    return new Response(JSON.stringify({ ok: false, error: "the request failed" }), { status: 500, headers });
  }
};
