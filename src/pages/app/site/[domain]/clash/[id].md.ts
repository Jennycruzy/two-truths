import type { APIRoute } from "astro";
import { openDb } from "../../../../../lib/db";
import { lastScan, listClashes } from "../../../../../lib/store";
import { approvedFixes, isHiddenByReports } from "../../../../../lib/engagement";
import { cardId, findSite } from "../../../../../lib/site-lookup";
import { clashMarkdown } from "../../../../../lib/agent-view";
import { cardState } from "../../../../../lib/clash-view";

const text = (body: string, status = 200) => new Response(body, { status, headers: { "content-type": "text/markdown; charset=utf-8", "cache-control": "public, max-age=0, must-revalidate", "netlify-cdn-cache-control": "public, s-maxage=60, stale-while-revalidate=300" } });

// A card as Markdown, the same words as its page.
export const GET: APIRoute = async ({ params, url }) => {
  const id = cardId(params.id);
  try {
    const db = openDb();
    const site = id ? await findSite(db, params.domain) : null;
    if (!site || !id) return text("# Not found\n", 404);
    const [c] = await listClashes(db, site.id, { offset: 0, limit: 1, id, includeHidden: true });
    if (!c) return text("# Not found\n", 404);
    const [n] = await db.sql<{ n: number }>`SELECT count(*)::int AS n FROM flags WHERE clash_id = ${c.id} AND cleared_at IS NULL AND bucket IS NOT NULL`;
    const edition = (await lastScan(db, site.id))?.kind !== "live";
    const st = cardState(c, edition);
    const state = st === "checked" ? "red, checked by hand" : st === "awaiting" ? "red, awaiting hand check" : st === "red" ? "red" : st === "not_clash" ? "checked by hand: not a clash" : "grey: worded differently or a different scope";
    return text(clashMarkdown(c, url.origin, site.domain, { fixes: await approvedFixes(db, c.id), hidden: isHiddenByReports(n.n, c.handChecked, c.checkedNotClash), state }));
  } catch (err) {
    console.error("card markdown failed", err);
    return text("# The card could not be read right now\n", 500);
  }
};
