import type { APIRoute } from "astro";
import { openDb } from "../../../lib/db";
import { listClashes } from "../../../lib/store";
import { allowRequest, callerBucket } from "../../../lib/ratelimit";
import { findSite } from "../../../lib/site-lookup";
import { groupReds, uniqueCards } from "../../../lib/clash-view";
import { clashJson } from "../../../lib/agent-view";
import { approvedFixes } from "../../../lib/engagement";
import { cachedEngineStatus } from "../../../lib/status";

const PAGE_MAX = 100;
const headers = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "access-control-allow-origin": "*" };
const fail = (status: number, error: string, extra: Record<string, string> = {}) => new Response(JSON.stringify({ ok: false, error }), { status, headers: { ...headers, ...extra } });

// A site's clashes for agents. By default only red cards a person checked by hand or that all three models agreed on;
// ?all=1 adds the rest. At most 100 a page (?offset=&limit=), limited per caller like the status route.
export const GET: APIRoute = async ({ url, clientAddress }) => {
  const domain = url.searchParams.get("site");
  if (!domain) return fail(400, "site is needed, for example ?site=docs.netlify.com");
  try {
    const db = openDb();
    if (!(await allowRequest(db, callerBucket("clashes", clientAddress), 60, 60))) return fail(429, "too many requests, try again in a minute", { "retry-after": "60" });
    const site = await findSite(db, domain);
    if (!site) return fail(404, "no such site");
    const offset = Math.max(0, Number(url.searchParams.get("offset") ?? 0) || 0);
    const limit = Math.min(PAGE_MAX, Math.max(1, Number(url.searchParams.get("limit") ?? PAGE_MAX) || PAGE_MAX));
    const all = url.searchParams.get("all") === "1";
    // red cards are grouped the way the page groups them (cards that share one fact are one card), so the total is the page's red card count
    const everything = await listClashes(db, site.id);
    const groups = groupReds(everything);
    const shown = [...groups.map((g) => g.lead), ...(all ? uniqueCards(everything.filter((c) => c.verdict === "grey")) : [])];
    const sharing = new Map(groups.map((g) => [g.lead.id, g.members.map((m) => m.id)]));
    const page = shown.slice(offset, offset + limit);
    // the same figures as the landing strip, the census page and the status JSON: all four read them from the engine status
    const figures = (await cachedEngineStatus(db).catch(() => null))?.totalFigures ?? [];
    const clashes = [];
    for (const c of page) clashes.push({ ...clashJson(c, url.origin, site.domain, await approvedFixes(db, c.id)), sameCardAs: sharing.get(c.id) ?? [c.id] });
    return new Response(JSON.stringify({ site: site.domain, scope: all ? "red cards (as the check page groups them) and grey cards" : "red cards, as the check page groups them: cards that share one fact are one card", total: shown.length, figures, offset, limit, next: offset + limit < shown.length ? offset + limit : null, clashes }, null, 2), { headers });
  } catch (err) {
    console.error("clashes failed", err);
    return fail(500, "the cards could not be read right now");
  }
};
