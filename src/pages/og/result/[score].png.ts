import type { APIRoute } from "astro";
import { openDb } from "../../../lib/db";
import { loadHook } from "../../../lib/hook";
import { renderOg, pngResponse } from "../../../lib/og";

// The picture a shared result shows: the score and the hook. One per possible score, drawn on request and kept by the CDN.
export const GET: APIRoute = async ({ params }) => {
  const m = /^([0-9]|10)of(\d{1,2})$/.exec(String(params.score));
  const score = m ? Number(m[1]) : 0;
  const of = m ? Number(m[2]) : 8;
  const hook = await loadHook(openDb());
  return pngResponse(await renderOg({ kicker: "Docs in 2026: two pages, two answers", big: `I got ${score} of ${of}.`, small: hook ? `${hook} Real clash, or not? Try the same rounds.` : "Real clash, or two pages about different things? Try the same rounds." }));
};
