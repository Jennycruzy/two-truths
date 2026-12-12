import type { APIRoute } from "astro";
import { openDb } from "../../../../lib/db";
import { lastScan, listClashes } from "../../../../lib/store";
import { findSite } from "../../../../lib/site-lookup";
import { buildFeed } from "../../../../lib/feed";
import { groupHeadline, groupReds, isSolidRed, plainTitle } from "../../../../lib/clash-view";

// The red cards of a site as an RSS feed: one item per card, newest first.
export const GET: APIRoute = async ({ params, url }) => {
  try {
    const db = openDb();
    const site = await findSite(db, params.domain);
    if (!site) return new Response("no such site", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
    const solid = (await listClashes(db, site.id)).filter(isSolidRed);
    const items = groupReds(solid)
      .map((g) => ({
        id: g.lead.id,
        title: `${plainTitle(g.lead)}: ${groupHeadline(g)}`,
        description: `${groupHeadline(g)}. Both quotes, word for word, with links to the pages.`,
        link: `${url.origin}/app/site/${site.domain}/clash/${g.lead.id}`,
        date: g.lead.handCheckedAt ?? g.lead.firstSeen ?? new Date(0).toISOString(),
      }))
      .sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id);
    const scan = await lastScan(db, site.id);
    const updated = items[0]?.date ?? scan?.ended ?? site.lastScanAt ?? new Date(0).toISOString();
    return new Response(buildFeed({ origin: url.origin, domain: site.domain, self: `${url.origin}/app/site/${site.domain}/feed.xml`, items, updated }), {
      headers: { "content-type": "application/rss+xml; charset=utf-8", "cache-control": "public, max-age=0, must-revalidate", "netlify-cdn-cache-control": "public, s-maxage=300, stale-while-revalidate=600" },
    });
  } catch (err) {
    console.error("feed failed", err);
    return new Response("the feed could not be read right now", { status: 500, headers: { "content-type": "text/plain; charset=utf-8" } });
  }
};
