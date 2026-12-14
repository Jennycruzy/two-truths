import type { APIRoute, GetStaticPaths } from "astro";
import { renderOg, pngResponse } from "../../../lib/og";

// One picture for each possible score of an eight-round game, built at build time.
export const prerender = true;
export const getStaticPaths: GetStaticPaths = () => Array.from({ length: 9 }, (_, n) => ({ params: { score: `${n}of8` } }));
export const GET: APIRoute = async ({ params }) => {
  const n = Number(String(params.score).split("of")[0]);
  return pngResponse(await renderOg({ kicker: "Docs in 2026: two pages, two answers", big: `${n} of 8.`, small: "Real clash, or two pages about different things? Try the same eight rounds." }));
};
