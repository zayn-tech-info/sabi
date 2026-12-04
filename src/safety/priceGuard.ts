// Price guard (SABI_PLAN.md Section 5.6): is the swap price fair? A pure function, unit tested,
// re-run on the server with a fresh quote right before the user signs.
//   implied price = what Jupiter gives (out / in); market price = CoinGecko prices of both coins.
//   ≤ 1.5% apart → ✅ fair · 1.5-5% → ⚠️ warn (user can still approve) · > 5% → ⛔ block.
//   Also block when the swap itself moves the price more than 5% (price impact).

export const PRICE_GUARD = {
  fairPct: 1.5,
  blockPct: 5,
  maxImpactPct: 5,
} as const;

export type GuardLevel = "ok" | "warn" | "block";

export interface GuardInput {
  /** Amounts in whole tokens (decimals already applied). */
  inAmount: number;
  outAmount: number;
  /** Market prices (USD) of the two tokens. */
  inPriceUsd: number | null;
  outPriceUsd: number | null;
  /** Jupiter's price impact, in percent (0.4 = 0.4%). */
  priceImpactPct: number | null;
}

export interface GuardResult {
  level: GuardLevel;
  /** How far the quote is from the market price, in percent (positive = worse for the user). */
  deviationPct: number | null;
  reason:
    | "fair"
    | "small_difference"
    | "bad_price"
    | "high_price_impact"
    | "no_market_price"
    | "bad_quote";
}

export function priceGuard(
  q: GuardInput,
  limits: { fairPct: number; blockPct: number } = PRICE_GUARD,
): GuardResult {
  if (!(q.inAmount > 0) || !(q.outAmount > 0)) {
    return { level: "block", deviationPct: null, reason: "bad_quote" };
  }
  const impact = q.priceImpactPct === null ? 0 : Math.abs(q.priceImpactPct);
  if (!q.inPriceUsd || !q.outPriceUsd || q.inPriceUsd <= 0 || q.outPriceUsd <= 0) {
    // Without a market price the quote can't be checked: never call it fair.
    return { level: "block", deviationPct: null, reason: "no_market_price" };
  }
  const implied = q.outAmount / q.inAmount;
  const market = q.inPriceUsd / q.outPriceUsd;
  const deviationPct = round2(((market - implied) / market) * 100);
  // Far better than the market also blocks: one of the prices is wrong, so nothing is known.
  const off = Math.abs(deviationPct);
  if (impact > PRICE_GUARD.maxImpactPct) {
    return { level: "block", deviationPct, reason: "high_price_impact" };
  }
  if (off > limits.blockPct) return { level: "block", deviationPct, reason: "bad_price" };
  if (off > limits.fairPct) return { level: "warn", deviationPct, reason: "small_difference" };
  return { level: "ok", deviationPct, reason: "fair" };
}

// ---------- Amounts ----------

/** Naira → whole tokens at the token's naira price. */
export function ngnToTokens(ngn: number, tokenPriceNgn: number): number {
  if (!(ngn > 0) || !(tokenPriceNgn > 0)) return 0;
  return ngn / tokenPriceNgn;
}

/** Whole tokens → the integer amount Solana uses (e.g. 1.5 USDC with 6 decimals → 1500000). */
export function toRawAmount(amount: number, decimals: number): bigint {
  if (!(amount > 0) || !Number.isInteger(decimals) || decimals < 0 || decimals > 18) return 0n;
  // Through a fixed-point string, so 0.1 + float noise doesn't add or lose a unit. Rounds down.
  const [whole = "0", frac = ""] = amount.toFixed(decimals + 2).split(".");
  return BigInt(whole + frac.slice(0, decimals).padEnd(decimals, "0"));
}

/** The integer Solana amount → whole tokens. */
export function fromRawAmount(raw: bigint | string, decimals: number): number {
  const s = BigInt(raw)
    .toString()
    .padStart(decimals + 1, "0");
  return Number(`${s.slice(0, s.length - decimals)}.${s.slice(s.length - decimals) || "0"}`);
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
