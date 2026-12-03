// F2 "Wetin my wallet worth?" (SABI_PLAN.md Section 3.3): what a Solana wallet holds, in naira.
// Balances and prices come from CoinGecko's wallet endpoint in one call (spam and dead tokens left
// out by pool size); if that fails, Helius balances are priced with CoinGecko token prices.
// All maths (totals, 24h change, grouping) happens here, and every number is pre-formatted so
// Claude only copies it.
import { SOL_MINT, type CoinGeckoClient, type Source } from "../clients/coingecko";
import type { HeliusClient } from "../clients/helius";
import {
  formatNaira,
  formatNairaCompact,
  formatPercent,
  formatTokenAmount,
  formatUsd,
  formatUsdCompact,
  shortAddress,
} from "../lib/format";
import { log } from "../lib/logger";

/** Tokens whose pools hold less than this are spam or dead: their "value" can't be sold. */
export const MIN_LIQUIDITY_USD = 1_000;
/** Without pool data (Helius fallback), tokens with a smaller market cap are left out. */
export const MIN_MARKET_CAP_USD = 100_000;
/** Holdings worth less than this are grouped as "other small tokens". */
export const DUST_NGN = 500;
/** How many holdings are listed one by one. */
export const TOP_HOLDINGS = 6;

export interface Holding {
  mint: string;
  symbol: string;
  name: string;
  amount: number;
  valueUsd: number;
  change24hPct: number | null;
}

export interface PortfolioSummary {
  wallet: string;
  isEmpty: boolean;
  totalNgn: string;
  totalUsd: string;
  /** Change of the whole wallet over 24h, from each token's price change. */
  change24h: { percent: string; naira: string } | null;
  holdings: {
    token: string;
    name: string;
    amount: string;
    valueNgn: string;
    valueUsd: string;
    change24h: string | null;
  }[];
  otherSmallTokens: { count: number; valueNgn: string; valueUsd: string } | null;
  oneDollarInNaira: string;
  note?: string;
}

export interface PortfolioInput {
  holdings: Holding[];
  ngnRate: number;
  /**
   * Total from the data source when it covers more holdings than were listed (CoinGecko lists 100).
   * Anything above the listed sum counts as "other small tokens".
   */
  totalUsd?: number | null;
  totalCount?: number | null;
}

/** Pure: sorts, groups and formats a wallet's holdings. */
export function summarizePortfolio(wallet: string, input: PortfolioInput): PortfolioSummary {
  const rate = input.ngnRate;
  const priced = input.holdings
    .filter((h) => Number.isFinite(h.valueUsd) && h.valueUsd > 0)
    .sort((a, b) => b.valueUsd - a.valueUsd);
  const listedUsd = sum(priced.map((h) => h.valueUsd));
  const totalUsd = Math.max(listedUsd, input.totalUsd ?? 0);

  // The biggest holding is always listed, even in a tiny wallet; the rest only above the dust line.
  const top = priced
    .slice(0, TOP_HOLDINGS)
    .filter((h, i) => i === 0 || h.valueUsd * rate >= DUST_NGN);
  const rest = priced.slice(top.length);
  const unlistedCount = Math.max(0, (input.totalCount ?? priced.length) - priced.length);
  const restUsd = totalUsd - sum(top.map((h) => h.valueUsd));
  const restCount = rest.length + unlistedCount;

  // Value 24h ago = value now / (1 + change); tokens without a change count as unchanged.
  const before = sum(priced.map((h) => h.valueUsd / (1 + (h.change24hPct ?? 0) / 100)));
  const beforeAll = before + (totalUsd - listedUsd);
  const changeUsd = totalUsd - beforeAll;
  const hasChange = priced.some((h) => h.change24hPct !== null) && beforeAll > 0;

  return {
    wallet: shortAddress(wallet),
    isEmpty: totalUsd <= 0,
    totalNgn: walletNaira(totalUsd * rate),
    totalUsd: walletUsd(totalUsd),
    change24h: hasChange
      ? {
          percent: formatPercent((changeUsd / beforeAll) * 100),
          naira: signed(changeUsd * rate, walletNaira),
        }
      : null,
    holdings: top.map((h) => ({
      token: h.symbol || shortAddress(h.mint),
      name: h.name,
      amount: formatTokenAmount(h.amount, h.symbol),
      valueNgn: walletNaira(h.valueUsd * rate),
      valueUsd: walletUsd(h.valueUsd),
      change24h: h.change24hPct === null ? null : formatPercent(h.change24hPct),
    })),
    otherSmallTokens:
      restCount > 0 && restUsd > 0
        ? { count: restCount, valueNgn: walletNaira(restUsd * rate), valueUsd: walletUsd(restUsd) }
        : null,
    oneDollarInNaira: formatNaira(rate),
  };
}

export interface PortfolioResult {
  summary: PortfolioSummary;
  sources: Source[];
}

/** Fetches and summarizes a wallet. Throws if neither CoinGecko nor Helius answers. */
export async function fetchPortfolio(
  wallet: string,
  deps: { cg: CoinGeckoClient; helius?: HeliusClient | null },
): Promise<PortfolioResult> {
  const ratePromise = deps.cg.getNgnRate();
  try {
    const [balances, rate] = await Promise.all([
      deps.cg.getWalletBalances(wallet, { minReserveUsd: MIN_LIQUIDITY_USD }),
      ratePromise,
    ]);
    const holdings: Holding[] = balances.data.holdings
      .filter((h) => h.valueUsd !== null && h.balance !== null)
      .map((h) => ({
        mint: h.mint,
        symbol: h.symbol,
        name: h.name,
        amount: h.balance!,
        valueUsd: h.valueUsd!,
        change24hPct: h.change24hPct,
      }));
    return {
      summary: summarizePortfolio(wallet, {
        holdings,
        ngnRate: rate.data,
        totalUsd: balances.data.totalValueUsd,
        totalCount: balances.data.totalHoldings,
      }),
      sources: [balances.source, rate.source],
    };
  } catch (err) {
    if (!deps.helius) throw err;
    log.warn("portfolio_fallback", { error: err instanceof Error ? err.name : "unknown" });
    return fromHelius(wallet, deps.helius, deps.cg, ratePromise);
  }
}

/** Fallback: balances from Helius, prices from CoinGecko's token price endpoint. */
async function fromHelius(
  wallet: string,
  helius: HeliusClient,
  cg: CoinGeckoClient,
  ratePromise: ReturnType<CoinGeckoClient["getNgnRate"]>,
): Promise<PortfolioResult> {
  const [assets, rate] = await Promise.all([
    helius.getFungibleAssets(wallet, { maxPages: 1 }),
    ratePromise,
  ]);
  const tokens = [
    { mint: SOL_MINT, symbol: "SOL", name: "Solana", amount: assets.sol.sol },
    ...assets.tokens.map((t) => ({
      mint: t.mint,
      symbol: t.symbol,
      name: t.name,
      amount: t.amount,
    })),
  ].filter((t) => t.amount > 0);
  // Biggest balances first is a rough guess at value; one price request covers 100 tokens.
  const prices = tokens.length
    ? await cg.getOnchainPrices(tokens.slice(0, 100).map((t) => t.mint))
    : null;
  let hidden = 0;
  const holdings: Holding[] = [];
  for (const t of tokens) {
    const p = prices?.data[t.mint];
    if (!p?.priceUsd) continue;
    // No pool data here: skip tokens too small to be real (fake prices on spam tokens).
    if (t.mint !== SOL_MINT && (p.marketCapUsd ?? 0) < MIN_MARKET_CAP_USD) {
      hidden++;
      continue;
    }
    holdings.push({ ...t, valueUsd: t.amount * p.priceUsd, change24hPct: p.change24hPct });
  }
  const summary = summarizePortfolio(wallet, { holdings, ngnRate: rate.data });
  if (hidden || tokens.length > 100) {
    summary.note = "Some small or unknown tokens were left out (their price can't be checked).";
  }
  return { summary, sources: [rate.source, ...(prices ? [prices.source] : [])] };
}

// ---------- Helpers ----------

function sum(xs: number[]): number {
  return xs.reduce((a, b) => a + b, 0);
}

/** Exact naira up to ₦10m, then short (₦12.4m), so big wallets stay readable. */
function walletNaira(n: number): string {
  return Math.abs(n) >= 10_000_000 ? formatNairaCompact(n) : formatNaira(n);
}

function walletUsd(n: number): string {
  return Math.abs(n) >= 1_000_000 ? formatUsdCompact(n) : formatUsd(n);
}

/** +₦1,240 · -₦310 */
function signed(n: number, fmt: (n: number) => string): string {
  const s = fmt(Math.abs(n));
  return n > 0 ? `+${s}` : n < 0 ? `-${s}` : s;
}
