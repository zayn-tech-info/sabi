// F4 Safe swap, step 1 (SABI_PLAN.md Section 3.5): the prepare_swap tool. Resolves both tokens,
// turns naira into a token amount, checks the balance and the token, gets a Jupiter quote, runs the
// price guard and creates a one-time approve link. Nothing moves until the user approves in Phantom.
//
// SWAP_MODE (wrangler.jsonc): "practice" (default) uses real prices and a real quote, but the
// transaction is a free stand-in on devnet. "live" builds the real Jupiter swap on mainnet.
import { SOL_MINT, type CoinGeckoClient, type Source } from "../clients/coingecko";
import type { HeliusClient } from "../clients/helius";
import type { JupiterClient, JupiterOrder } from "../clients/jupiter";
import { formatNaira, formatTokenAmount, shortAddress } from "../lib/format";
import { isValidSolanaAddress } from "../lib/solana";
import { checkTokenSafety } from "../safety/check";
import { REFERENCE_MINTS, STABLECOINS, USDC_MINT, USDT_MINT } from "../safety/config";
import {
  PRICE_GUARD,
  fromRawAmount,
  ngnToTokens,
  priceGuard,
  toRawAmount,
  type GuardResult,
} from "../safety/priceGuard";

export type SwapMode = "practice" | "live";

/** SOL kept in the wallet for network fees (live). */
export const FEE_RESERVE_SOL = 0.01;
/** Devnet SOL the practice transaction needs (its fee is 0.000005). */
export const PRACTICE_MIN_SOL = 0.001;

export interface SwapToken {
  mint: string;
  symbol: string;
  decimals: number;
  priceUsd: number;
}

/** What a swap link may do (fixed when the link is made) and what the user was shown. */
export interface SwapPayload {
  mode: SwapMode;
  wallet: string;
  from: SwapToken;
  to: SwapToken;
  /** Amount of `from` to swap, in smallest units. */
  inRaw: string;
  ngnRate: number;
  summary: SwapSummary;
  /**
   * Set by /build: the message the wallet must sign (base64), Jupiter's ids (live), and the
   * practice memo's one-time code (proves a transaction the wallet sent itself is this one).
   */
  built?: {
    message: string;
    transaction: string;
    requestId?: string;
    outRaw: string;
    nonce?: string;
  };
}

export interface SwapSummary {
  pay: string;
  payNgn: string;
  getAbout: string;
  getNgn: string;
  priceCheck: string;
  /** Present when the token check gave a yellow verdict. */
  tokenWarning?: string;
  wallet: string;
}

export interface SwapLink {
  phoneLink: string;
  computerLink: string;
  expiresInMinutes: number;
}

export interface SwapDeps {
  mode: SwapMode;
  jupiter: JupiterClient;
  /** Devnet RPC for the practice balance check; null skips it (eval). */
  practiceRpc: HeliusClient | null;
  /** Price guard limits from wrangler.jsonc (PRICE_GUARD_WARN_PCT / _BLOCK_PCT). */
  limits?: { fairPct: number; blockPct: number };
  createLink: (payload: SwapPayload) => Promise<SwapLink>;
}

export interface PrepareInput {
  from: string;
  to: string;
  amount: number;
  amountCurrency: "NGN" | "TOKEN";
}

/** Resolves a name/ticker to one mint, or says why it can't (tools.ts resolve_token logic). */
export type Resolver = (
  query: string,
) => Promise<
  | { ok: true; mint: string; sources: Source[] }
  | { ok: false; error: string; message: string; data?: unknown; sources: Source[] }
>;

export interface PrepareResult {
  ok: boolean;
  data?: unknown;
  error?: string;
  message?: string;
  sources: Source[];
}

const KNOWN: Record<string, string> = {
  sol: SOL_MINT,
  solana: SOL_MINT,
  usdc: USDC_MINT,
  usdt: USDT_MINT,
  tether: USDT_MINT,
};
const KNOWN_DECIMALS: Record<string, number> = { [SOL_MINT]: 9, [USDC_MINT]: 6, [USDT_MINT]: 6 };

export async function prepareSwap(
  ctx: {
    cg: CoinGeckoClient;
    helius?: HeliusClient | null;
    linkedWallet?: string | null;
    swap?: SwapDeps;
  },
  input: PrepareInput,
  resolve: Resolver,
): Promise<PrepareResult> {
  const swap = ctx.swap;
  if (!swap) {
    return fail("unavailable", "Swaps are not available here.");
  }
  const wallet = ctx.linkedWallet ?? "";
  if (!isValidSolanaAddress(wallet)) {
    return fail(
      "no_wallet",
      "The user has no linked wallet. Swaps are approved in their own Phantom wallet: offer the connect link (create_connect_link) first.",
    );
  }
  if (!(input.amount > 0) || !Number.isFinite(input.amount)) {
    return fail("bad_amount", "Ask the user how much they want to swap.");
  }

  // 1. Which tokens.
  const [fromR, toR] = await Promise.all([pick(input.from, resolve), pick(input.to, resolve)]);
  const sources: Source[] = [...fromR.sources, ...toR.sources];
  if (!fromR.ok) return { ...fromR, sources, message: `From token: ${fromR.message}` };
  if (!toR.ok) return { ...toR, sources, message: `To token: ${toR.message}` };
  if (fromR.mint === toR.mint) return fail("same_token", "Both sides are the same token.", sources);

  // 2. Prices, decimals, the naira rate, the token check and the balance, all at once.
  const needsCheck = !REFERENCE_MINTS.has(toR.mint) && !STABLECOINS[toR.mint];
  const [fromT, toT, rate, safety] = await Promise.all([
    tokenFacts(ctx, fromR.mint),
    tokenFacts(ctx, toR.mint),
    ctx.cg.getNgnRate(),
    needsCheck ? checkTokenSafety(toR.mint, { cg: ctx.cg, helius: ctx.helius }) : null,
  ]);
  sources.push(rate.source, ...fromT.sources, ...toT.sources, ...(safety?.sources ?? []));
  if (!fromT.token || !toT.token) {
    const which = !fromT.token ? input.from : input.to;
    return fail("no_price", `No price found for ${which}, so Sabi can't check the swap.`, sources);
  }
  const from = fromT.token;
  const to = toT.token;
  if (safety?.verdict === "red") {
    return {
      ok: false,
      error: "token_red",
      message:
        "Sabi refuses to buy tokens with a red scam-check verdict. Explain the reasons below and don't offer a workaround.",
      data: {
        token: `${safety.token.name} (${safety.token.symbol})`,
        verdict: "🔴",
        reasons: safety.reasons
          .filter((r) => r.severity === "red")
          .map((r) => r.meaning)
          .slice(0, 3),
      },
      sources,
    };
  }

  // 3. The amount in tokens.
  const ngnPerFrom = from.priceUsd * rate.data;
  const amountTokens =
    input.amountCurrency === "NGN" ? ngnToTokens(input.amount, ngnPerFrom) : input.amount;
  const inRaw = toRawAmount(amountTokens, from.decimals);
  if (inRaw <= 0n) return fail("bad_amount", "The amount is too small to swap.", sources);
  const inAmount = fromRawAmount(inRaw, from.decimals);

  // 4. Enough in the wallet?
  const balance = await checkBalance(ctx, swap, wallet, from, inAmount);
  if (balance) return { ...balance, sources };

  // 5. Quote and price guard.
  let order: JupiterOrder;
  try {
    order = await swap.jupiter.order({ inputMint: from.mint, outputMint: to.mint, amount: inRaw });
  } catch {
    return fail(
      "no_quote",
      "Jupiter couldn't give a price for this swap right now. Ask the user to try again in a minute.",
      sources,
    );
  }
  const guard = guardOrder(order, from, to, swap.limits);
  const outAmount = fromRawAmount(order.outAmount, to.decimals);
  if (guard.level === "block") {
    return {
      ok: false,
      error: "price_blocked",
      message:
        "The price guard blocked this swap. No link was made. Explain the reason in plain words and suggest trying later or a smaller amount.",
      data: { priceCheck: guardText(guard), ...blockReason(guard) },
      sources,
    };
  }

  // 6. The link.
  const summary: SwapSummary = {
    pay: formatTokenAmount(inAmount, from.symbol),
    payNgn: formatNaira(inAmount * ngnPerFrom),
    getAbout: formatTokenAmount(outAmount, to.symbol),
    getNgn: formatNaira(outAmount * to.priceUsd * rate.data),
    priceCheck: guardText(guard),
    ...(safety?.verdict === "yellow"
      ? {
          tokenWarning: `🟡 ${safety.reasons.find((r) => r.severity === "yellow")?.meaning ?? "Be careful with this token."}`,
        }
      : {}),
    wallet: shortAddress(wallet),
  };
  const payload: SwapPayload = {
    mode: swap.mode,
    wallet,
    from,
    to,
    inRaw: inRaw.toString(),
    ngnRate: rate.data,
    summary,
  };
  const link = await swap.createLink(payload);
  return {
    ok: true,
    data: {
      ...summary,
      mode: swap.mode,
      ...(swap.mode === "practice"
        ? {
            practice:
              "PRACTICE MODE: the approval runs on Solana devnet with free test SOL. No real money moves and no real swap happens. Say this clearly.",
          }
        : {}),
      phoneLink: link.phoneLink,
      computerLink: link.computerLink,
      expiresInMinutes: link.expiresInMinutes,
      howTo:
        "Tap phoneLink (opens in Phantom), check the summary, then approve in Phantom. The link works once. Nothing has been swapped yet.",
    },
    sources,
  };
}

/** Runs the price guard on a Jupiter quote (also used again right before signing). */
export function guardOrder(
  order: Pick<JupiterOrder, "inAmount" | "outAmount" | "priceImpactPct">,
  from: SwapToken,
  to: SwapToken,
  limits?: { fairPct: number; blockPct: number },
): GuardResult {
  return priceGuard(
    {
      inAmount: fromRawAmount(order.inAmount, from.decimals),
      outAmount: fromRawAmount(order.outAmount, to.decimals),
      inPriceUsd: from.priceUsd,
      outPriceUsd: to.priceUsd,
      priceImpactPct: order.priceImpactPct,
    },
    limits,
  );
}

export function guardText(g: GuardResult): string {
  const diff =
    g.deviationPct === null ? "" : ` (${Math.abs(g.deviationPct).toFixed(1)}% from market)`;
  if (g.level === "ok") return `✅ fair${diff}`;
  if (g.level === "warn") return `⚠️ a bit worse than market${diff}`;
  return `⛔ blocked${diff}`;
}

function blockReason(g: GuardResult): { reason: string } {
  switch (g.reason) {
    case "high_price_impact":
      return {
        reason: `This swap alone would move the price more than ${PRICE_GUARD.maxImpactPct}% (too little money in the pool for this amount).`,
      };
    case "no_market_price":
      return {
        reason: "Sabi couldn't get a market price to compare, so it can't check the quote.",
      };
    case "bad_quote":
      return { reason: "The quote came back empty." };
    default:
      return { reason: "The quote is too far from the market price." };
  }
}

/** Swap modes from wrangler.jsonc. Anything but "live" is practice. */
export function swapMode(env: { SWAP_MODE?: unknown }): SwapMode {
  return String(env.SWAP_MODE) === "live" ? "live" : "practice";
}

export function guardLimits(env: {
  PRICE_GUARD_WARN_PCT?: unknown;
  PRICE_GUARD_BLOCK_PCT?: unknown;
}): { fairPct: number; blockPct: number } {
  const fair = Number(env.PRICE_GUARD_WARN_PCT);
  const block = Number(env.PRICE_GUARD_BLOCK_PCT);
  return fair > 0 && block > fair
    ? { fairPct: fair, blockPct: block }
    : { fairPct: PRICE_GUARD.fairPct, blockPct: PRICE_GUARD.blockPct };
}

// ---------- Helpers ----------

async function pick(query: string, resolve: Resolver): ReturnType<Resolver> {
  const q = query.trim();
  const known = KNOWN[q.toLowerCase()];
  if (known) return { ok: true, mint: known, sources: [] };
  if (isValidSolanaAddress(q)) return { ok: true, mint: q, sources: [] };
  return resolve(q);
}

async function tokenFacts(
  ctx: { cg: CoinGeckoClient; helius?: HeliusClient | null },
  mint: string,
): Promise<{ token: SwapToken | null; sources: Source[] }> {
  try {
    const t = await ctx.cg.getOnchainToken(mint);
    let decimals = KNOWN_DECIMALS[mint] ?? t.data.decimals;
    if (decimals === null && ctx.helius) {
      decimals = (await ctx.helius.getMintAuthorities(mint).catch(() => null))?.decimals ?? null;
    }
    const price = t.data.priceUsd;
    if (decimals === null || !price || price <= 0) return { token: null, sources: [t.source] };
    const symbol = mint === SOL_MINT ? "SOL" : t.data.symbol.trim().slice(0, 15) || "token";
    return { token: { mint, symbol, decimals, priceUsd: price }, sources: [t.source] };
  } catch {
    return { token: null, sources: [] };
  }
}

async function checkBalance(
  ctx: { helius?: HeliusClient | null },
  swap: SwapDeps,
  wallet: string,
  from: SwapToken,
  amount: number,
): Promise<{ ok: false; error: string; message: string; data?: unknown } | null> {
  if (swap.mode === "practice") {
    if (!swap.practiceRpc) return null;
    const bal = await swap.practiceRpc.getSolBalance(wallet).catch(() => null);
    if (bal && bal.sol < PRACTICE_MIN_SOL) {
      return {
        ok: false,
        error: "no_devnet_sol",
        message:
          "Practice mode needs a little free test SOL on devnet. Tell the user: open faucet.solana.com, paste their wallet address, choose Devnet and ask for 1 SOL. It's free, then try again.",
      };
    }
    return null;
  }
  if (!ctx.helius) return null;
  const assets = await ctx.helius.getFungibleAssets(wallet).catch(() => null);
  if (!assets) return null; // Jupiter's own check still runs when the transaction is built.
  const sol = assets.sol.sol;
  const have =
    from.mint === SOL_MINT ? sol : (assets.tokens.find((t) => t.mint === from.mint)?.amount ?? 0);
  const need = from.mint === SOL_MINT ? amount + FEE_RESERVE_SOL : amount;
  if (have < need) {
    return {
      ok: false,
      error: "not_enough",
      message:
        from.mint === SOL_MINT
          ? `Not enough SOL: Sabi keeps ${FEE_RESERVE_SOL} SOL in the wallet for network fees.`
          : `Not enough ${from.symbol} in the wallet.`,
      data: {
        has: formatTokenAmount(have, from.symbol),
        needs: formatTokenAmount(need, from.symbol),
      },
    };
  }
  if (from.mint !== SOL_MINT && sol < FEE_RESERVE_SOL) {
    return {
      ok: false,
      error: "no_fee_sol",
      message: `The wallet needs at least ${FEE_RESERVE_SOL} SOL for network fees.`,
      data: { hasSol: formatTokenAmount(sol, "SOL") },
    };
  }
  return null;
}

function fail(error: string, message: string, sources: Source[] = []): PrepareResult {
  return { ok: false, error, message, sources };
}
