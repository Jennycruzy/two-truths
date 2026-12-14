import type { APIRoute } from "astro";
import { openDb } from "../../lib/db";
import { loadHook } from "../../lib/hook";
import { renderOg, pngResponse } from "../../lib/og";

// Drawn from plain text and the stored landing card (no model call), then kept by the CDN.
export const GET: APIRoute = async () => {
  const hook = await loadHook(openDb());
  return pngResponse(await renderOg({ kicker: "Two Truths", big: hook || "Two pages. Two answers.", small: "Finds the places where a company's docs disagree with themselves." }));
};
