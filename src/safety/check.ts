// Gathers the data for a token scam check and runs the verdict rules (SABI_PLAN.md Sections 3.4, 5.6).
// Every source is fetched at once; a source that fails becomes "couldn't check", never a crash, and
// never a green verdict.
import type {
  CoinGeckoClient,
  PoolSummary,
  Source,
  TokenInfo,
  TopHolder,
} from "../clients/coingecko";
import type { HeliusClient, MintAuthorities } from "../clients/helius";
import { log } from "../lib/logger";
import { isOnCurve } from "../lib/solana";
import {
  EXCHANGE_WALLETS,
  POOL_OR_EXCHANGE_LABEL,
  REFERENCE_MINTS,
  STABLECOINS,
  THRESHOLDS,
} from "./config";
import { tokenVerdict, type SafetyInput, type VerdictResult } from "./verdict";

export interface SafetyReport extends VerdictResult {
  token: { name: string; symbol: string; address: string; listedOnCoinGecko: boolean };
  numbers: {
    liquidityUsd: number | null;
    top10Pct: number | null;
    ageHours: number | null;
    gtScore: number | null;
    holders: number | null;
    buys24h: number | null;
    sells24h: number | null;
  };
  /** True when mint/freeze authority were read from Solana itself. */
  checkedOnSolana: boolean;
  sources: Source[];
}

export interface SafetyDeps {
  cg: CoinGeckoClient;
  helius?: HeliusClient | null;
  now?: () => number;
}

export async function checkTokenSafety(mint: string, deps: SafetyDeps): Promise<SafetyReport> {
  const { cg, helius } = deps;
  const now = deps.now?.() ?? Date.now();
  const infoP = cg.getTokenInfo(mint);
  const poolsP = cg.getTokenPools(mint);
  const [info, holders, pools, rate, onchain, copycats] = await Promise.allSettled([
    infoP,
    cg.getTopHolders(mint, 40),
    poolsP,
    cg.getNgnRate(),
    helius ? helius.getMintAuthorities(mint) : Promise.reject(new Error("no helius")),
    Promise.all([infoP, poolsP]).then(([i, p]) =>
      countCopycats(cg, mint, i.data, totalLiquidity(mint, p.data)),
    ),
  ]);
  const failed = [info, holders, pools, rate, onchain, copycats]
    .map((r, i) => (r.status === "rejected" ? SOURCES[i] : null))
    .filter((x): x is string => x !== null);
  if (failed.length) log.warn("safety_partial", { failed });

  const tokenInfo = ok(info)?.data ?? null;
  const poolList = ok(pools)?.data ?? null;
  const main = poolList ? mainPool(mint, poolList) : undefined;
  const top10 = topTen(ok(holders)?.data.holders ?? null, poolList ?? [], tokenInfo);
  const authorities = ok(onchain) ?? null;
  const ageHours = poolList ? tokenAgeHours(poolList, now) : null;
  const copy = ok(copycats);

  // A token's name and symbol are chosen by its creator: keep them short and printable.
  const name = cleanText(tokenInfo?.name ?? "", 40);
  const symbol = cleanText(tokenInfo?.symbol ?? "", 15);

  const input: SafetyInput = {
    symbol,
    listed: Boolean(tokenInfo?.coingeckoCoinId),
    stablecoin: STABLECOINS[mint] ?? null,
    cg: tokenInfo
      ? {
          mintAuthority: tokenInfo.mintAuthority,
          freezeAuthority: tokenInfo.freezeAuthority,
          isHoneypot: tokenInfo.isHoneypot,
          gtScore: tokenInfo.gtScore,
          hasSocials: Boolean(
            tokenInfo.websites.length ||
            tokenInfo.twitterHandle ||
            tokenInfo.telegramHandle ||
            tokenInfo.discordUrl,
          ),
        }
      : null,
    onchain: authorities ? toOnchain(authorities) : null,
    top10Pct: top10?.pct ?? null,
    top10IncludesPools: top10?.includesPools,
    mainPool: main,
    ageHours,
    copycats: copy?.count ?? null,
    ngnRate: ok(rate)?.data ?? null,
  };

  const sources = [
    ok(info)?.source,
    ok(holders)?.source,
    ok(pools)?.source,
    ok(rate)?.source,
  ].filter((s): s is Source => Boolean(s));
  if (copy?.source) sources.push(copy.source);

  return {
    ...tokenVerdict(input),
    token: {
      name,
      symbol,
      address: mint,
      listedOnCoinGecko: Boolean(tokenInfo?.coingeckoCoinId),
    },
    numbers: {
      liquidityUsd: main?.liquidityUsd ?? null,
      top10Pct: top10?.pct ?? null,
      ageHours: ageHours === null ? null : Math.round(ageHours),
      gtScore: tokenInfo?.gtScore == null ? null : Math.round(tokenInfo.gtScore),
      holders: tokenInfo?.holders.count ?? null,
      buys24h: main?.buys24h ?? null,
      sells24h: main?.sells24h ?? null,
    },
    checkedOnSolana: authorities !== null,
    sources,
  };
}

/** Removes control and invisible format characters, squeezes spaces and caps the length. */
export function cleanText(s: string, max: number): string {
  return [
    ...s
      .replace(/[\p{Cc}\p{Cf}]/gu, " ")
      .replace(/\s+/g, " ")
      .trim(),
  ]
    .slice(0, max)
    .join("")
    .trim();
}

const SOURCES = ["info", "top_holders", "pools", "ngn_rate", "helius", "copycats"];

function ok<T>(r: PromiseSettledResult<T>): T | undefined {
  return r.status === "fulfilled" ? r.value : undefined;
}

function toOnchain(a: MintAuthorities): NonNullable<SafetyInput["onchain"]> {
  return {
    mintAuthority: a.mintAuthority !== null,
    freezeAuthority: a.freezeAuthority !== null,
    permanentDelegate: a.extensions.permanentDelegate !== null,
    transferHook: a.extensions.transferHookProgram !== null,
    transferFeeBps: a.extensions.transferFeeBps,
  };
}

/** The token's other side in a pool, or null if the token isn't in it. */
function otherSide(mint: string, p: PoolSummary): string | null {
  if (p.baseTokenAddress === mint) return p.quoteTokenAddress;
  if (p.quoteTokenAddress === mint) return p.baseTokenAddress;
  return null;
}

/**
 * The biggest pool against SOL, USDC or USDT. Pools against other tokens are skipped: a pool of
 * two worthless tokens can show millions of fake dollars. null = no such pool.
 */
export function mainPool(
  mint: string,
  pools: PoolSummary[],
): { liquidityUsd: number | null; buys24h: number | null; sells24h: number | null } | null {
  let best: PoolSummary | null = null;
  for (const p of pools) {
    const other = otherSide(mint, p);
    if (!other || !REFERENCE_MINTS.has(other) || other === mint) continue;
    if (!best || (p.reserveUsd ?? 0) > (best.reserveUsd ?? 0)) best = p;
  }
  if (!best) return null;
  return { liquidityUsd: best.reserveUsd, buys24h: best.buys24h, sells24h: best.sells24h };
}

/** USD in all of the token's pools against SOL, USDC or USDT. */
export function totalLiquidity(mint: string, pools: PoolSummary[]): number {
  return pools
    .filter((p) => REFERENCE_MINTS.has(otherSide(mint, p) ?? ""))
    .reduce((sum, p) => sum + (p.reserveUsd ?? 0), 0);
}

/** Hours since the token's oldest pool with real money in it. */
export function tokenAgeHours(pools: PoolSummary[], now: number): number | null {
  const times = pools
    .filter((p) => (p.reserveUsd ?? 0) >= THRESHOLDS.agePoolMinUsd && p.createdAt)
    .map((p) => Date.parse(p.createdAt!))
    .filter(Number.isFinite);
  if (!times.length) return null;
  return Math.max(0, (now - Math.min(...times)) / 3_600_000);
}

/** True for holders that are pools, programs or exchanges rather than one person. */
export function isPoolOrExchange(h: TopHolder, poolAddresses: Set<string>): boolean {
  return (
    poolAddresses.has(h.address) ||
    h.address in EXCHANGE_WALLETS ||
    (h.label !== null && POOL_OR_EXCHANGE_LABEL.test(h.label)) ||
    // Off-curve addresses belong to programs (pools, bonding curves, locks), never to a person.
    !isOnCurve(h.address)
  );
}

/** Share held by the 10 biggest real holders. Falls back to CoinGecko's figure (pools included). */
export function topTen(
  holders: TopHolder[] | null,
  pools: PoolSummary[],
  info: TokenInfo | null,
): { pct: number; includesPools: boolean } | null {
  if (holders?.length) {
    const poolAddresses = new Set(pools.map((p) => p.address));
    const people = holders
      .filter((h) => !isPoolOrExchange(h, poolAddresses))
      .sort((a, b) => (b.percentage ?? 0) - (a.percentage ?? 0))
      .slice(0, 10);
    const pct = people.reduce((sum, h) => sum + (h.percentage ?? 0), 0);
    return { pct: Math.round(pct * 10) / 10, includesPools: false };
  }
  const pct = info?.holders.top10Pct;
  return pct == null ? null : { pct: Math.round(pct * 10) / 10, includesPools: true };
}

/**
 * Other tokens with the same ticker and more liquidity than this one (a copy of a famous name).
 * Listed coins are known to CoinGecko and are not counted as copies.
 */
async function countCopycats(
  cg: CoinGeckoClient,
  mint: string,
  info: TokenInfo,
  myLiquidityUsd: number,
): Promise<{ count: number; source?: Source }> {
  const symbol = info.symbol.trim();
  if (!symbol || info.coingeckoCoinId) return { count: 0 };
  const found = await cg.searchTokens(symbol);
  const liquidity = tokensBySymbol(found.data.pools, symbol);
  // The search shows only the top pools, so it may miss some of this token's own.
  const mine = Math.max(liquidity.get(mint) ?? 0, myLiquidityUsd);
  let count = 0;
  for (const [address, usd] of liquidity) if (address !== mint && usd > mine) count++;
  return { count, source: found.source };
}

/** Liquidity (USD, pools against SOL/USDC/USDT summed) of each token with this ticker, by address. */
export function tokensBySymbol(pools: PoolSummary[], symbol: string): Map<string, number> {
  const want = symbol.trim().toLowerCase();
  const out = new Map<string, number>();
  const seen = new Set<string>();
  for (const p of pools) {
    if (seen.has(p.address)) continue;
    seen.add(p.address);
    const [base, quote] = p.name.split("/").map((s) => s.trim().toLowerCase());
    const address =
      base === want ? p.baseTokenAddress : quote === want ? p.quoteTokenAddress : null;
    // Only pools against SOL/USDC/USDT count, as for the main pool: junk-vs-junk pools fake money.
    if (!address || !REFERENCE_MINTS.has(otherSide(address, p) ?? "")) continue;
    out.set(address, (out.get(address) ?? 0) + (p.reserveUsd ?? 0));
  }
  return out;
}
