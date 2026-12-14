// Share images: a 1200 by 630 card drawn from plain text, no model and no network. satori lays the text out as shapes (so no font
// has to exist on the machine that draws it) and sharp turns that into a PNG.
import satori from "satori";
import sharp from "sharp";
import { FONT_MONO, FONT_SANS, FONT_SERIF } from "./og-fonts.ts";

export interface OgCard {
  /** Small line above the numbers, e.g. the site. */
  kicker: string;
  /** The big line, e.g. "3 days. And 7." */
  big: string;
  /** One line under it. */
  small: string;
}

const buf = (b64: string) => Buffer.from(b64, "base64");
const h = (type: string, style: Record<string, unknown>, children?: unknown) => ({ type, props: { style: { display: "flex", ...style }, children } });

/** Short text that fits the card: the big line shrinks as it grows. */
export const bigSize = (text: string): number => (text.length <= 18 ? 150 : text.length <= 30 ? 112 : text.length <= 48 ? 84 : 64);

export async function renderOg(card: OgCard): Promise<Buffer> {
  const tree = h("div", { width: 1200, height: 630, flexDirection: "column", justifyContent: "space-between", padding: 72, boxSizing: "border-box", background: "#0b0b0f", color: "#ededf0", fontFamily: "Sans" }, [
    h("div", { alignItems: "center", fontFamily: "Mono", fontSize: 28, color: "#a3a3b0" }, [
      h("div", { width: 14, height: 14, borderRadius: 7, background: "#ffb224", marginRight: 16 }),
      h("div", {}, card.kicker),
    ]),
    h("div", { flexDirection: "column" }, [
      h("div", { fontFamily: "Serif", fontSize: bigSize(card.big), lineHeight: 1.04, color: "#ffb224", letterSpacing: -2 }, card.big),
      h("div", { fontFamily: "Sans", fontSize: 38, marginTop: 28, color: "#ededf0" }, card.small),
    ]),
    h("div", { justifyContent: "space-between", fontFamily: "Mono", fontSize: 26, color: "#a3a3b0" }, [h("div", {}, "Two Truths"), h("div", {}, "two pages, two answers")]),
  ]);
  const svg = await satori(tree as never, {
    width: 1200,
    height: 630,
    fonts: [
      { name: "Serif", data: buf(FONT_SERIF), weight: 400, style: "normal" },
      { name: "Sans", data: buf(FONT_SANS), weight: 600, style: "normal" },
      { name: "Mono", data: buf(FONT_MONO), weight: 500, style: "normal" },
    ],
  });
  return sharp(Buffer.from(svg)).png().toBuffer();
}

export const pngResponse = (body: Buffer, cache = "public, max-age=3600"): Response =>
  new Response(new Uint8Array(body), { headers: { "content-type": "image/png", "cache-control": cache, "netlify-cdn-cache-control": "public, s-maxage=86400, stale-while-revalidate=604800" } });
