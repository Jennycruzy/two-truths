import type { APIRoute } from "astro";
import { openDb } from "../../../lib/db";
import { listClashes } from "../../../lib/store";
import { findSite } from "../../../lib/site-lookup";
import { groupReds, groupHeadline, isSolidRed, uniqueCards } from "../../../lib/clash-view";
import { renderOg, pngResponse } from "../../../lib/og";

// A site's own share picture: its domain and the red cards it has, with the headline clash when there is one. Drawn from stored cards (no model call).
export const GET: APIRoute = async ({ params }) => {
  const domain = String(params.domain ?? "").replace(/\.png$/, "");
  const fallback = () => renderOg({ kicker: "Two Truths", big: "Two pages. Two answers.", small: "A site that could not be read right now." }).then((b) => pngResponse(b, "no-store"));
  try {
    const db = openDb();
    const site = await findSite(db, domain);
    if (!site) return fallback();
    const reds = uniqueCards(await listClashes(db, site.id)).filter((c) => c.verdict === "red" && isSolidRed(c));
    const groups = groupReds(reds);
    const lead = groups[0];
    const count = groups.length;
    if (!lead) return pngResponse(await renderOg({ kicker: site.domain, big: "No red cards", small: "Two Truths read this docs site and found no two pages that disagree." }));
    return pngResponse(await renderOg({ kicker: `${site.domain} · ${count} red card${count === 1 ? "" : "s"}`, big: groupHeadline(lead).replace(/\s+/g, " ").slice(0, 60), small: `${lead.lead.subject}: ${lead.lead.attribute}` }));
  } catch {
    return fallback();
  }
};
