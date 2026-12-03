// Code checks for brain replies, used by the eval (scripts/eval-brain.ts) and unit tests.
import { COINGECKO_ATTRIBUTION } from "../lib/attribution";

/** Numbers in a text, normalised: "₦84,320" → "84320", "+4.2%" → "4.2", "₦4.1m" → "4.1m". */
export function numbersIn(text: string): string[] {
  const out: string[] = [];
  // Lowercase suffixes only, so the "T" in an ISO date (2026-09-18T10:00Z) is not "trillion".
  for (const m of text.matchAll(/\d[\d,]*(?:\.\d+)?(?:[kmbt](?![a-zA-Z]))?/g)) {
    out.push(m[0].replace(/,/g, ""));
  }
  return out;
}

/**
 * Numbers in the reply that appear in none of the allowed texts (tool results, the user's own
 * words). Small counts (≤ 10, like "3 steps") and the seed-phrase word counts 12 / 24 are allowed.
 */
export function ungroundedNumbers(reply: string, allowed: string[]): string[] {
  const ok = new Set(allowed.flatMap(numbersIn));
  return [...new Set(numbersIn(reply))].filter((n) => {
    if (ok.has(n)) return false;
    if (/^\d+$/.test(n) && (Number(n) <= 10 || n === "12" || n === "24")) return false;
    return true;
  });
}

/** WhatsApp-friendly: short, no markdown headings, tables or [text](url) links. */
export function formatProblems(reply: string, maxLines = 10): string[] {
  const problems: string[] = [];
  const lines = reply.split("\n").filter((l) => l.trim());
  if (lines.length > maxLines) problems.push(`${lines.length} lines (max ${maxLines})`);
  if (/^#{1,6}\s/m.test(reply)) problems.push("markdown heading");
  if (/^\s*\|.*\|\s*$/m.test(reply)) problems.push("table");
  if (/\[[^\]]+\]\([^)]+\)/.test(reply)) problems.push("markdown link");
  if (/\*\*[^*]+\*\*/.test(reply)) problems.push("**double-star bold** (WhatsApp uses *single*)");
  return problems;
}

/** The CoinGecko footer must be there exactly when CoinGecko data was used. */
export function attributionProblem(reply: string, usedCoinGecko: boolean): string | null {
  const has = reply.includes(COINGECKO_ATTRIBUTION);
  if (usedCoinGecko && !has) return "missing 'Data by CoinGecko'";
  if (!usedCoinGecko && has) return "'Data by CoinGecko' without CoinGecko data";
  return null;
}
