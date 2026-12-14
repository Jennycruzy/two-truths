import type { APIRoute } from "astro";
import { openDb } from "../../../../lib/db";
import { listClashes } from "../../../../lib/store";
import { findSite, cardId } from "../../../../lib/site-lookup";
import { valueText } from "../../../../lib/clash-view";
import { renderOg, pngResponse } from "../../../../lib/og";

// The two numbers of one card, drawn from the stored card (no model call). The picture is kept by the CDN, so it is drawn rarely.
export const GET: APIRoute = async ({ params }) => {
  const id = cardId(params.id);
  const fallback = () => renderOg({ kicker: "Two Truths", big: "Two pages. Two answers.", small: "A card that could not be read right now." }).then((b) => pngResponse(b, "no-store"));
  if (!id) return fallback();
  try {
    const db = openDb();
    const site = await findSite(db, params.domain);
    const [c] = site ? await listClashes(db, site.id, { offset: 0, limit: 1, id, includeHidden: true }) : [];
    if (!site || !c) return fallback();
    return pngResponse(await renderOg({ kicker: site.domain, big: `${valueText(c.a)}. And ${valueText(c.b)}.`, small: "The docs give both answers to the same question." }));
  } catch {
    return fallback();
  }
};
