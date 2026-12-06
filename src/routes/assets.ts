// Images and fonts for the web pages, served from the Worker itself (SABI design refresh).
// Cloudflare's separate static-asset upload can't run from the cloud dev environment, so the files
// are bundled as data. Names carry a version (".v1."): change it when a file changes, so the long
// browser cache below never shows an old file.
import type { Context } from "hono";
import bricolageLatin from "../../web/assets/bricolage-latin.v1.woff2";
import bricolageLatinExt from "../../web/assets/bricolage-latin-ext.v1.woff2";
import ctaAbuja from "../../web/assets/cta-abuja.v1.webp";
import geistLatin from "../../web/assets/geist-latin.v1.woff2";
import geistLatinExt from "../../web/assets/geist-latin-ext.v1.woff2";
import geistMonoLatin from "../../web/assets/geist-mono-latin.v1.woff2";
import geistMonoLatinExt from "../../web/assets/geist-mono-latin-ext.v1.woff2";
import geistVietnamese from "../../web/assets/geist-vietnamese.v1.woff2";
import heroLagos from "../../web/assets/hero-lagos.v1.webp";
import howHands from "../../web/assets/how-hands.v1.webp";
import logo from "../../web/assets/logo.v1.png";
import mark from "../../web/assets/mark.v1.png";
import scamOgun from "../../web/assets/scam-ogun.v1.webp";
import voiceZaria from "../../web/assets/voice-zaria.v1.webp";

const PNG = "image/png";
const WEBP = "image/webp";
const WOFF2 = "font/woff2";

export const ASSETS: Record<string, { data: ArrayBuffer; type: string }> = {
  "logo.v1.png": { data: logo, type: PNG },
  "mark.v1.png": { data: mark, type: PNG },
  "hero-lagos.v1.webp": { data: heroLagos, type: WEBP },
  "voice-zaria.v1.webp": { data: voiceZaria, type: WEBP },
  "how-hands.v1.webp": { data: howHands, type: WEBP },
  "scam-ogun.v1.webp": { data: scamOgun, type: WEBP },
  "cta-abuja.v1.webp": { data: ctaAbuja, type: WEBP },
  "bricolage-latin.v1.woff2": { data: bricolageLatin, type: WOFF2 },
  "bricolage-latin-ext.v1.woff2": { data: bricolageLatinExt, type: WOFF2 },
  "geist-latin.v1.woff2": { data: geistLatin, type: WOFF2 },
  "geist-latin-ext.v1.woff2": { data: geistLatinExt, type: WOFF2 },
  "geist-vietnamese.v1.woff2": { data: geistVietnamese, type: WOFF2 },
  "geist-mono-latin.v1.woff2": { data: geistMonoLatin, type: WOFF2 },
  "geist-mono-latin-ext.v1.woff2": { data: geistMonoLatinExt, type: WOFF2 },
};

/** GET /assets/:name */
export function serveAsset(c: Context<{ Bindings: Env }>): Response {
  const asset = ASSETS[c.req.param("name") ?? ""];
  if (!asset) return c.text("Not found", 404);
  return new Response(asset.data, {
    headers: {
      "Content-Type": asset.type,
      "Cache-Control": "public, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
      "Cross-Origin-Resource-Policy": "same-origin",
    },
  });
}
