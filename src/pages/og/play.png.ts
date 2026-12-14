import type { APIRoute } from "astro";
import { renderOg, pngResponse } from "../../lib/og";

export const prerender = true;
export const GET: APIRoute = async () => pngResponse(await renderOg({ kicker: "Docs in 2026", big: "Real clash, or not?", small: "Eight rounds from real docs. Can you tell which pages really disagree?" }));
