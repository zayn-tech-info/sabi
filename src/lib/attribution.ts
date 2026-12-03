// CoinGecko attribution, required wherever CoinGecko data is shown
// (attribution guide: https://brand.coingecko.com/resources/attribution-guide).
import type { Source } from "../clients/coingecko";

export const COINGECKO_ATTRIBUTION = "Data by CoinGecko";
export const COINGECKO_URL = "https://www.coingecko.com/en/api";

/** WhatsApp reply footer. Adds "_Data by CoinGecko_" once (italic in WhatsApp). */
export function withAttribution(text: string): string {
  if (text.includes(COINGECKO_ATTRIBUTION)) return text;
  return `${text.trimEnd()}\n\n_${COINGECKO_ATTRIBUTION}_`;
}

/** Adds the footer only when the reply used CoinGecko data. */
export function attributeIfUsed(text: string, sources: (Source | null | undefined)[]): string {
  return sources.some((s) => s?.provider === "coingecko") ? withAttribution(text) : text;
}

/** For web pages: Data by <a>CoinGecko</a>. */
export function attributionHtml(): string {
  return `Data by <a href="${COINGECKO_URL}" target="_blank" rel="noopener">CoinGecko</a>`;
}
