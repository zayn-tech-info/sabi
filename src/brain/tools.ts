// Claude tools (SABI_PLAN.md Section 4.3). Every tool returns { ok, data, sources, error? }.
// Numbers are formatted here (₦84,320 · $52.10 · +4.2%) so Claude copies them instead of doing maths.
// Tools for features built in later issues answer "coming_soon" until then.
import type Anthropic from "@anthropic-ai/sdk";
import {
  CoinGeckoError,
  type CoinGeckoClient,
  type SearchCoin,
  type Source,
} from "../clients/coingecko";
import { HeliusError, type AccountKind, type HeliusClient } from "../clients/helius";
import {
  formatNaira,
  formatNairaCompact,
  formatPercent,
  formatUsd,
  formatUsdCompact,
  shortAddress,
} from "../lib/format";
import { log } from "../lib/logger";
import { isValidSolanaAddress } from "../lib/solana";
import type { ConnectLink } from "../actions/connect";
import { fetchPortfolio } from "../tools/portfolio";

export interface ToolContext {
  cg: CoinGeckoClient;
  helius?: HeliusClient | null;
  /** The user's linked wallet (updated when save_wallet runs in the same turn). */
  linkedWallet?: string | null;
  /** Saves a pasted wallet as unverified. Absent where nothing may be saved. */
  saveWallet?: (address: string) => Promise<"saved" | "already_saved">;
  /** Makes a one-time connect-wallet link. Absent where no link can be made. */
  createConnectLink?: () => Promise<ConnectLink>;
}

export interface ToolResult {
  ok: boolean;
  data?: unknown;
  error?: string;
  message?: string;
  sources: Source[];
}

const QUERY = {
  type: "string",
  description: "Coin name, ticker (e.g. SOL, BONK) or Solana token address, as the user wrote it.",
} as const;

export const TOOLS: Anthropic.Beta.BetaTool[] = [
  {
    name: "get_ngn_rate",
    description:
      "Current US dollar to Nigerian naira exchange rate used for all naira prices. Call when the user asks about the dollar/naira rate.",
    input_schema: { type: "object", properties: {}, required: [], additionalProperties: false },
  },
  {
    name: "get_price",
    description:
      "Current price of one coin or token in naira and dollars, with its 24h change. Call whenever the user asks what a coin costs or how it is doing.",
    input_schema: {
      type: "object",
      properties: { query: QUERY },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "resolve_token",
    description:
      "Lists the coins and Solana tokens that match a name or ticker, so you can tell which one the user means (many tokens copy famous names). Call when a name is ambiguous or the user asks which token is the real one.",
    input_schema: {
      type: "object",
      properties: { query: QUERY },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "check_token_safety",
    description:
      "Scam check for a Solana token: green / yellow / red verdict with reasons (freeze/mint authority, liquidity, top holders, age). Call when the user asks if a coin is safe or a scam.",
    input_schema: {
      type: "object",
      properties: {
        mint: { type: "string", description: "Solana token address (mint)." },
      },
      required: ["mint"],
      additionalProperties: false,
    },
  },
  {
    name: "get_wallet_portfolio",
    description:
      "What a Solana wallet holds and is worth in naira, with the 24h change. Call when the user asks what their wallet is worth.",
    input_schema: {
      type: "object",
      properties: {
        wallet: {
          type: ["string", "null"],
          description:
            "A Solana wallet address the user gave, or null for the user's linked wallet.",
        },
      },
      required: ["wallet"],
      additionalProperties: false,
    },
  },
  {
    name: "save_wallet",
    description:
      "Links a Solana wallet address the user pasted to their Sabi account (read-only: Sabi can see balances but never move money). Only call after the user has confirmed in this chat that the address is their own wallet.",
    input_schema: {
      type: "object",
      properties: {
        address: {
          type: "string",
          description: "The wallet address exactly as the user pasted it.",
        },
      },
      required: ["address"],
      additionalProperties: false,
    },
  },
  {
    name: "prepare_swap",
    description:
      "Prepares a token swap with a price check and returns a link the user approves in Phantom. Call when the user wants to swap or buy one token with another.",
    input_schema: {
      type: "object",
      properties: {
        from: QUERY,
        to: QUERY,
        amount: { type: "number", description: "How much to swap." },
        amountCurrency: {
          type: "string",
          enum: ["NGN", "TOKEN"],
          description: "NGN if the amount is in naira, TOKEN if it is in units of the from token.",
        },
      },
      required: ["from", "to", "amount", "amountCurrency"],
      additionalProperties: false,
    },
  },
  {
    name: "create_connect_link",
    description:
      "Creates a one-time link (10 minutes) that opens a Sabi page in Phantom, where the user signs a free message to prove the wallet is theirs. Call when the user wants to connect or link a wallet.",
    input_schema: { type: "object", properties: {}, required: [], additionalProperties: false },
  },
].map((t) => ({ ...t, strict: true }) as Anthropic.Beta.BetaTool);

const COMING_SOON: Record<string, string> = {
  check_token_safety: "The full scam check is still being built (coming soon).",
  prepare_swap: "Safe swaps are still being built (coming soon).",
};

/** Runs one tool. Never throws: errors become { ok: false } so Claude can explain them. */
export async function runTool(name: string, input: unknown, ctx: ToolContext): Promise<ToolResult> {
  try {
    const args = (input ?? {}) as Record<string, unknown>;
    switch (name) {
      case "get_ngn_rate":
        return await getNgnRate(ctx);
      case "get_price":
        return await getPrice(ctx, str(args.query));
      case "resolve_token":
        return await resolveToken(ctx, str(args.query));
      case "get_wallet_portfolio":
        return await walletPortfolio(ctx, args.wallet);
      case "save_wallet":
        return await saveWallet(ctx, str(args.address));
      case "create_connect_link":
        return await connectLink(ctx);
      default:
        if (name in COMING_SOON) {
          return { ok: false, error: "coming_soon", message: COMING_SOON[name], sources: [] };
        }
        return { ok: false, error: "unknown_tool", sources: [] };
    }
  } catch (err) {
    log.warn("tool_failed", {
      tool: name,
      status: err instanceof CoinGeckoError || err instanceof HeliusError ? err.status : undefined,
    });
    const message =
      err instanceof CoinGeckoError && err.status === 400
        ? err.message
        : "The data service did not answer. Try again later.";
    return { ok: false, error: "data_unavailable", message, sources: [] };
  }
}

/** What Claude sees: the result as JSON, with sources as short names. */
export function toolResultJson(r: ToolResult): string {
  return JSON.stringify({
    ok: r.ok,
    ...(r.data !== undefined ? { data: r.data } : {}),
    ...(r.error ? { error: r.error } : {}),
    ...(r.message ? { message: r.message } : {}),
    sources: r.sources.map((s) => `CoinGecko ${s.endpoint}`),
  });
}

// ---------- Tools ----------

async function getNgnRate({ cg }: ToolContext): Promise<ToolResult> {
  const rate = await cg.getNgnRate();
  return {
    ok: true,
    data: { oneDollarInNaira: formatNaira(rate.data), asOf: iso(rate.source.fetchedAt) },
    sources: [rate.source],
  };
}

async function getPrice({ cg }: ToolContext, query: string): Promise<ToolResult> {
  if (!query) return badQuery();
  const rate = await cg.getNgnRate();

  if (isValidSolanaAddress(query)) {
    const [prices, token] = await Promise.all([
      cg.getOnchainPrices([query]),
      cg.getOnchainToken(query).catch(() => null),
    ]);
    const p = prices.data[query];
    if (!p?.priceUsd) {
      return {
        ok: false,
        error: "no_price",
        message: "No price found for this token.",
        sources: [prices.source],
      };
    }
    return {
      ok: true,
      data: {
        name: token?.data.name || null,
        symbol: token?.data.symbol || null,
        address: query,
        priceNgn: formatNaira(p.priceUsd * rate.data),
        priceUsd: formatUsd(p.priceUsd),
        change24h: p.change24hPct === null ? null : formatPercent(p.change24hPct),
        liquidityUsd:
          token?.data.totalReserveUsd != null ? formatUsdCompact(token.data.totalReserveUsd) : null,
      },
      sources: [rate.source, prices.source, ...(token ? [token.source] : [])],
    };
  }

  const found = await cg.searchTokens(query);
  const coin = bestMatch(found.data.coins, query);
  if (!coin) {
    const pools = found.data.pools
      .slice(0, 3)
      .map((p) => ({ name: p.name, tokenAddress: p.baseTokenAddress }));
    return {
      ok: false,
      error: "not_found",
      message:
        "No listed coin matches. These Solana pools match; ask the user for the token address.",
      data: { solanaPools: pools },
      sources: [found.source],
    };
  }
  const prices = await cg.getSimplePrices([coin.id]);
  const row = prices.data[coin.id];
  if (!row?.ngn || !row.usd) {
    return {
      ok: false,
      error: "no_price",
      message: "No price found for this coin.",
      sources: [found.source, prices.source],
    };
  }
  const sameSymbol = found.data.coins
    .filter((c) => c.id !== coin.id && c.symbol.toLowerCase() === coin.symbol.toLowerCase())
    .slice(0, 3)
    .map((c) => ({ name: c.name, symbol: c.symbol.toUpperCase() }));
  return {
    ok: true,
    data: {
      name: coin.name,
      symbol: coin.symbol.toUpperCase(),
      marketCapRank: coin.marketCapRank,
      priceNgn: formatNaira(row.ngn.price),
      priceUsd: formatUsd(row.usd.price),
      change24h: row.ngn.change24hPct === null ? null : formatPercent(row.ngn.change24hPct),
      otherCoinsWithSameTicker: sameSymbol,
    },
    sources: [found.source, prices.source],
  };
}

async function resolveToken({ cg }: ToolContext, query: string): Promise<ToolResult> {
  if (!query) return badQuery();
  const [found, rate] = await Promise.all([cg.searchTokens(query), cg.getNgnRate()]);
  return {
    ok: true,
    data: {
      listedCoins: found.data.coins.slice(0, 5).map((c) => ({
        name: c.name,
        symbol: c.symbol.toUpperCase(),
        marketCapRank: c.marketCapRank,
      })),
      solanaPools: found.data.pools.slice(0, 5).map((p) => ({
        name: p.name,
        tokenAddress: p.baseTokenAddress,
        liquidity:
          p.reserveUsd != null
            ? `${formatNairaCompact(p.reserveUsd * rate.data)} (${formatUsdCompact(p.reserveUsd)})`
            : null,
        createdAt: p.createdAt,
      })),
    },
    sources: [found.source, rate.source],
  };
}

async function walletPortfolio(ctx: ToolContext, wallet: unknown): Promise<ToolResult> {
  const given = typeof wallet === "string" ? wallet.trim() : "";
  const address = given || ctx.linkedWallet || "";
  if (!address) {
    return {
      ok: false,
      error: "no_wallet",
      message: "The user has not linked a wallet. Ask them to paste their Solana wallet address.",
      sources: [],
    };
  }
  if (!isValidSolanaAddress(address)) {
    return { ok: false, error: "bad_input", message: "Not a Solana address.", sources: [] };
  }
  const { summary, sources } = await fetchPortfolio(address, ctx);
  return {
    ok: true,
    data: {
      ...summary,
      ...(summary.isEmpty
        ? { message: "This wallet holds no tokens with a price: it is empty for now." }
        : {}),
    },
    sources,
  };
}

const NOT_A_WALLET: Partial<Record<AccountKind, string>> = {
  token_mint:
    "This is a token (coin) address, not a wallet. Offer to check its price or whether it looks like a scam.",
  token_account: "This is a token account inside a wallet, not the wallet address itself.",
  other: "This address is not a personal wallet (it belongs to a program or pool).",
};

async function saveWallet(ctx: ToolContext, address: string): Promise<ToolResult> {
  if (!isValidSolanaAddress(address)) {
    return {
      ok: false,
      error: "bad_input",
      message: "Not a valid Solana address. Ask the user to copy it again from Phantom.",
      sources: [],
    };
  }
  // A failed check doesn't block saving: the address is valid, the lookup is only a guard.
  const kind = ctx.helius ? await ctx.helius.getAccountKind(address).catch(() => null) : null;
  const notWallet = kind ? NOT_A_WALLET[kind] : undefined;
  if (notWallet) return { ok: false, error: "not_a_wallet", message: notWallet, sources: [] };
  if (!ctx.saveWallet) {
    return {
      ok: false,
      error: "unavailable",
      message: "Saving is not available here.",
      sources: [],
    };
  }
  const result = await ctx.saveWallet(address);
  ctx.linkedWallet = address;
  return {
    ok: true,
    data: {
      wallet: shortAddress(address),
      status: result,
      readOnly:
        "Linked by address: Sabi can read balances but can never move money. Swaps will still be approved in Phantom.",
    },
    sources: [],
  };
}

async function connectLink(ctx: ToolContext): Promise<ToolResult> {
  if (!ctx.createConnectLink) {
    return {
      ok: false,
      error: "unavailable",
      message: "Connect links are not available here. The user can paste their wallet address.",
      sources: [],
    };
  }
  const link = await ctx.createConnectLink();
  return {
    ok: true,
    data: {
      ...link,
      howTo:
        "On the phone: tap phoneLink (opens in Phantom). On a computer with the Phantom extension: open computerLink. Approve, then sign the message: it's free and moves no money. The link works once.",
    },
    sources: [],
  };
}

// ---------- Helpers ----------

/** Exact ticker or name match first (the biggest by market cap wins), else CoinGecko's top hit. */
export function bestMatch(coins: SearchCoin[], query: string): SearchCoin | null {
  const q = query.trim().toLowerCase();
  const exact = coins.filter((c) => c.symbol.toLowerCase() === q || c.name.toLowerCase() === q);
  if (!exact.length) return coins[0] ?? null;
  return [...exact].sort(
    (a, b) => (a.marketCapRank ?? Infinity) - (b.marketCapRank ?? Infinity),
  )[0]!;
}

function str(v: unknown): string {
  return typeof v === "string" ? v.trim().slice(0, 100) : "";
}

function badQuery(): ToolResult {
  return { ok: false, error: "bad_input", message: "Empty coin name.", sources: [] };
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}
