// The line the product opens with, from the stored landing card: "Netlify's docs say 3 days. And 7."
import type { Db } from "./db.ts";
import { loadLandingCard, type LandingCard } from "./landing.ts";
import { daysLabel } from "./quote-view.ts";

export const hookOf = (card: Pick<LandingCard, "a" | "b"> | null): string => (card ? `Netlify's docs say ${daysLabel(card.a.days)}. And ${card.b.days}.` : "");

export async function loadHook(db: Db): Promise<string> {
  try {
    return hookOf(await loadLandingCard(db));
  } catch {
    return "";
  }
}
