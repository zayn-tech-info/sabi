// Claude tools (SABI_PLAN.md Section 4.3). Every tool returns { ok, data, sources, error? }.
// Numbers are formatted here (₦84,320 · $52.10 · +4.2%) so Claude copies them instead of doing maths.
import type Anthropic from "@anthropic-ai/sdk";
import {
  CoinGeckoError,
  SOL_MINT,
  type CoinGeckoClient,
  type SearchCoin,
  type Source,
} from "../clients/coingecko";
import { HeliusError, type AccountKind, type HeliusClient } from "../clients/helius";
import { JupiterError } from "../clients/jupiter";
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
import type { AlertToken, CreateResult, SavedAlert } from "../alerts/store";
import { fetchPortfolio } from "../tools/portfolio";
import { checkTokenSafety, tokensBySymbol } from "../safety/check";
import { formatAge } from "../safety/verdict";
import { prepareSwap, type Resolver, type SwapDeps } from "../swap/prepare";

export interface ToolContext {
  cg: CoinGeckoClient;
  helius?: HeliusClient | null;
  /** The user's linked wallet (updated when save_wallet runs in the same turn). */
  linkedWallet?: string | null;
  /** Saves a pasted wallet as unverified. Absent where nothing may be saved. */
  saveWallet?: (address: string) => Promise<"saved" | "already_saved">;
  /** Makes a one-time connect-wallet link. Absent where no link can be made. */
  createConnectLink?: () => Promise<ConnectLink>;
  /** Swap settings and link maker. Absent where swaps aren't offered. */
  swap?: SwapDeps;
  /** The user's price alerts. Absent where alerts can't be saved. */
  alerts?: AlertDeps;
}

export interface AlertDeps {
  create: (token: AlertToken, targetNgn: number) => Promise<CreateResult>;
  list: () => Promise<SavedAlert[]>;
  remove: (
    n: number,
  ) => Promise<{ status: "deleted"; alert: SavedAlert; left: number } | { status: "not_found" }>;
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
      "Finds the Solana token address for a name or ticker, with the tokens that copy it. Call before check_token_safety when the user gives a name instead of an address. If needsChoice is true, ask the user which one they mean.",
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
      "Scam check for a Solana token: a green / yellow / red verdict worked out by fixed rules, with reasons and numbers (mint/freeze authority, liquidity, top holders, age, trading). Call when the user asks if a coin is safe or a scam, or forwards a message with a token address. Needs the token address: use resolve_token first for a name.",
    input_schema: {
      type: "object",
      properties: {
        mint: { type: "string", description: "Solana token address (mint), exactly as found." },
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
    name: "create_alert",
    description:
      "Sets a one-time price alert in naira: Sabi messages the user once when the coin reaches the target, then the alert ends (it also ends after 30 days). Call when the user asks to be told when a coin reaches a price. Convert amounts like ₦300k to 300000.",
    input_schema: {
      type: "object",
      properties: {
        query: QUERY,
        targetNgn: { type: "number", description: "The target price in naira, e.g. 300000." },
      },
      required: ["query", "targetNgn"],
      additionalProperties: false,
    },
  },
  {
    name: "list_alerts",
    description:
      "The user's active price alerts, numbered. Call when the user asks which alerts they have, or before deleting one when it's unclear which.",
    input_schema: { type: "object", properties: {}, required: [], additionalProperties: false },
  },
  {
    name: "delete_alert",
    description:
      "Removes one of the user's price alerts by its number from list_alerts. Call list_alerts first if you don't know the number.",
    input_schema: {
      type: "object",
      properties: { number: { type: "integer", description: "The alert's number (1, 2, …)." } },
      required: ["number"],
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
      case "check_token_safety":
        return await tokenSafety(ctx, str(args.mint));
      case "get_wallet_portfolio":
        return await walletPortfolio(ctx, args.wallet);
      case "save_wallet":
        return await saveWallet(ctx, str(args.address));
      case "create_connect_link":
        return await connectLink(ctx);
      case "prepare_swap":
        return await prepareSwapTool(ctx, args);
      case "create_alert":
        return await createAlertTool(ctx, str(args.query), Number(args.targetNgn));
      case "list_alerts":
        return await listAlertsTool(ctx);
      case "delete_alert":
        return await deleteAlertTool(ctx, Number(args.number));
      default:
        return { ok: false, error: "unknown_tool", sources: [] };
    }
  } catch (err) {
    log.warn("tool_failed", {
      tool: name,
      status:
        err instanceof CoinGeckoError || err instanceof HeliusError || err instanceof JupiterError
          ? err.status
          : undefined,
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
  if (isValidSolanaAddress(query)) {
    return {
      ok: true,
      data: {
        candidates: [{ address: query }],
        needsChoice: false,
        message: "This is already a token address: use it directly.",
      },
      sources: [],
    };
  }
  const [found, rate] = await Promise.all([
    cg.searchTokens(query),
    cg.getNgnRate().catch(() => null), // without a rate, money is shown in dollars only
  ]);
  const sources: Source[] = [found.source, ...(rate ? [rate.source] : [])];
  const q = query.toLowerCase();

  // The real coin, when CoinGecko lists one with this exact ticker or name on Solana.
  const listed = found.data.coins
    .filter((c) => c.symbol.toLowerCase() === q || c.name.toLowerCase() === q)
    .sort((a, b) => (a.marketCapRank ?? Infinity) - (b.marketCapRank ?? Infinity))[0];
  let official: { address: string; coin: SearchCoin } | null = null;
  if (listed) {
    if (listed.id === "solana") {
      official = { address: SOL_MINT, coin: listed };
    } else {
      const addr = await cg.getCoinSolanaAddress(listed.id).catch(() => null);
      if (addr) sources.push(addr.source);
      if (addr?.data) official = { address: addr.data, coin: listed };
    }
  }

  // Solana tokens with this ticker in pools, biggest liquidity first.
  const symbol = official?.coin.symbol ?? query;
  const bySymbol = tokensBySymbol(found.data.pools, symbol);
  const ages = new Map<string, number>();
  for (const p of found.data.pools) {
    const t = p.createdAt ? Date.parse(p.createdAt) : NaN;
    for (const a of [p.baseTokenAddress, p.quoteTokenAddress]) {
      if (a && bySymbol.has(a) && Number.isFinite(t)) ages.set(a, Math.min(ages.get(a) ?? t, t));
    }
  }
  const money = (usd: number) =>
    rate
      ? `${formatNairaCompact(usd * rate.data)} (${formatUsdCompact(usd)})`
      : formatUsdCompact(usd);
  const others = [...bySymbol]
    .filter(([address]) => address !== official?.address)
    .sort(([, a], [, b]) => b - a)
    .map(([address, usd]) => ({
      symbol: symbol.toUpperCase(),
      address,
      liquidity: money(usd),
      age: ages.has(address) ? formatAge((Date.now() - ages.get(address)!) / 3_600_000) : null,
      listedOnCoinGecko: false,
    }));
  const candidates = [
    ...(official
      ? [
          {
            name: official.coin.name,
            symbol: official.coin.symbol.toUpperCase(),
            address: official.address,
            liquidity: bySymbol.has(official.address)
              ? money(bySymbol.get(official.address)!)
              : null,
            age: null,
            listedOnCoinGecko: true,
            marketCapRank: official.coin.marketCapRank,
          },
        ]
      : []),
    ...others,
  ].slice(0, 3);

  if (!candidates.length) {
    return {
      ok: false,
      error: "not_found",
      message: "No Solana token with this name or ticker. Ask the user for the token address.",
      data: { otherCoins: found.data.coins.slice(0, 3).map((c) => `${c.name} (${c.symbol})`) },
      sources,
    };
  }
  // A coin CoinGecko lists under this name, but not on Solana (e.g. PEPE on Ethereum): every
  // Solana token with the name may be a copy, even a single one.
  const listedElsewhere = Boolean(listed) && !official;
  const copycats = listedElsewhere || others.length > (official ? 0 : 1);
  const needsChoice = listedElsewhere || (!official && candidates.length > 1);
  return {
    ok: true,
    data: {
      candidates,
      copycats,
      needsChoice,
      message: listedElsewhere
        ? "This name is listed on CoinGecko, but no official Solana token was confirmed. These Solana tokens use the name: ask which one the user means, or for the address. Warn that scammers copy names."
        : needsChoice
          ? "Several tokens use this name. Show the user these options (liquidity, age) and ask which one they mean, or ask for the address. Warn that scammers copy names."
          : official && copycats
            ? "The first candidate is the coin CoinGecko lists; the others copy its name."
            : undefined,
    },
    sources,
  };
}

async function tokenSafety(ctx: ToolContext, mint: string): Promise<ToolResult> {
  if (!isValidSolanaAddress(mint)) {
    return {
      ok: false,
      error: "bad_input",
      message: "Needs a Solana token address. Use resolve_token first to find it from a name.",
      sources: [],
    };
  }
  if (ctx.helius) {
    // A wallet or pool address isn't a token: say so instead of checking nonsense.
    const kind = await ctx.helius.getAccountKind(mint).catch(() => null);
    if (kind && kind !== "token_mint") {
      return {
        ok: false,
        error: "not_a_token",
        message:
          kind === "empty"
            ? "Nothing exists at this address on Solana: it isn't a token. Ask the user to copy it again."
            : "This address is not a token (it is a wallet, account or program). Ask for the token's address.",
        sources: [],
      };
    }
  }
  const report = await checkTokenSafety(mint, { cg: ctx.cg, helius: ctx.helius });
  return {
    ok: true,
    data: {
      verdict: report.verdict,
      token: report.token,
      reasons: report.reasons.map(({ code, severity, value, meaning }) => ({
        code,
        severity,
        value,
        meaning,
      })),
      checkedOnSolana: report.checkedOnSolana,
      rule: "The verdict is fixed by Sabi's rules: report it exactly, never upgrade or downgrade it.",
    },
    sources: report.sources,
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

async function prepareSwapTool(
  ctx: ToolContext,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  const resolve: Resolver = async (query) => {
    const r = await resolveToken(ctx, query);
    const d = r.data as { candidates?: { address: string }[]; needsChoice?: boolean } | undefined;
    if (!r.ok) {
      return {
        ok: false,
        error: r.error ?? "not_found",
        message: r.message ?? "Token not found.",
        data: r.data,
        sources: r.sources,
      };
    }
    const first = d?.candidates?.[0]?.address;
    if (d?.needsChoice || !first) {
      return {
        ok: false,
        error: "needs_choice",
        message:
          "Several tokens use this name. Show the options and ask which one the user means, or ask for the token address. Warn that scammers copy names.",
        data: d?.candidates,
        sources: r.sources,
      };
    }
    return { ok: true, mint: first, sources: r.sources };
  };
  return prepareSwap(
    ctx,
    {
      from: str(args.from),
      to: str(args.to),
      amount: typeof args.amount === "number" ? args.amount : NaN,
      amountCurrency: args.amountCurrency === "TOKEN" ? "TOKEN" : "NGN",
    },
    resolve,
  );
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

// ---------- Price alerts ----------

function alertsUnavailable(): ToolResult {
  return {
    ok: false,
    error: "unavailable",
    message: "Price alerts are not available here.",
    sources: [],
  };
}

function alertView(a: SavedAlert, i: number) {
  return {
    number: i + 1,
    token: a.name === a.symbol ? a.symbol : `${a.name} (${a.symbol})`,
    when: `${a.direction} ${formatNaira(a.targetNgn)}`,
    endsOn: iso(a.expiresAt).slice(0, 10),
  };
}

/** Finds the coin and today's naira price (the same lookup as get_price). */
async function alertToken(
  { cg }: ToolContext,
  query: string,
): Promise<{ token: AlertToken; sources: Source[] } | ToolResult> {
  if (isValidSolanaAddress(query)) {
    const [rate, prices, info] = await Promise.all([
      cg.getNgnRate(),
      cg.getOnchainPrices([query]),
      cg.getOnchainToken(query).catch(() => null),
    ]);
    const usd = prices.data[query]?.priceUsd;
    if (!usd) {
      return {
        ok: false,
        error: "no_price",
        message: "No price found for this token.",
        sources: [prices.source],
      };
    }
    const symbol = info?.data.symbol?.toUpperCase() || shortAddress(query);
    return {
      token: {
        tokenRef: `sol:${query}`,
        name: info?.data.name || symbol,
        symbol,
        priceNgn: usd * rate.data,
      },
      sources: [rate.source, prices.source],
    };
  }
  const found = await cg.searchTokens(query);
  const coin = bestMatch(found.data.coins, query);
  if (!coin) {
    return {
      ok: false,
      error: "not_found",
      message: "No listed coin matches. Ask the user for the token address.",
      sources: [found.source],
    };
  }
  const prices = await cg.getSimplePrices([coin.id], ["ngn"]);
  const ngn = prices.data[coin.id]?.ngn?.price;
  if (!ngn) {
    return {
      ok: false,
      error: "no_price",
      message: "No price found for this coin.",
      sources: [found.source, prices.source],
    };
  }
  return {
    token: {
      tokenRef: `cg:${coin.id}`,
      name: coin.name,
      symbol: coin.symbol.toUpperCase(),
      priceNgn: ngn,
    },
    sources: [found.source, prices.source],
  };
}

async function createAlertTool(
  ctx: ToolContext,
  query: string,
  targetNgn: number,
): Promise<ToolResult> {
  if (!ctx.alerts) return alertsUnavailable();
  if (!query) return badQuery();
  const found = await alertToken(ctx, query);
  if (!("token" in found)) return found;
  const { token, sources } = found;
  const res = await ctx.alerts.create(token, targetNgn);
  const priceNow = formatNaira(token.priceNgn);
  if (res.status === "created" || res.status === "already_set") {
    return {
      ok: true,
      data: {
        status: res.status,
        token: `${token.name} (${token.symbol})`,
        priceNow,
        alertWhen: `${res.alert.direction} ${formatNaira(res.alert.targetNgn)}`,
        oneTime: true,
        endsOn: iso(res.alert.expiresAt).slice(0, 10),
        activeAlerts: res.active,
      },
      sources,
    };
  }
  const messages: Record<string, string> = {
    too_many:
      "The user already has 5 active alerts (the most allowed). Offer to show or remove one.",
    bad_target: "The target price must be a positive naira amount.",
    too_far: `The target is more than 100 times away from today's price (${priceNow}). Ask the user to check the number.`,
    at_price: `The target is the same as today's price (${priceNow}). Ask for a higher or lower target.`,
  };
  return {
    ok: false,
    error: res.status,
    message: messages[res.status],
    data: { priceNow },
    sources,
  };
}

async function listAlertsTool(ctx: ToolContext): Promise<ToolResult> {
  if (!ctx.alerts) return alertsUnavailable();
  const alerts = await ctx.alerts.list();
  return { ok: true, data: { alerts: alerts.map(alertView), max: 5 }, sources: [] };
}

async function deleteAlertTool(ctx: ToolContext, n: number): Promise<ToolResult> {
  if (!ctx.alerts) return alertsUnavailable();
  const res = await ctx.alerts.remove(n);
  if (res.status === "not_found") {
    return {
      ok: false,
      error: "not_found",
      message: "No active alert with that number. Call list_alerts to see the numbers.",
      sources: [],
    };
  }
  return {
    ok: true,
    data: { deleted: alertView(res.alert, n - 1), alertsLeft: res.left },
    sources: [],
  };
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
