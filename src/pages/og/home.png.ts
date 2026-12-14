import type { APIRoute } from "astro";
import { renderOg, pngResponse } from "../../lib/og";

// Built once, at build time: the same picture for every visitor.
export const prerender = true;
export const GET: APIRoute = async () => pngResponse(await renderOg({ kicker: "Two Truths", big: "Two pages. Two answers.", small: "Finds the places where a company's docs disagree with themselves." }));
