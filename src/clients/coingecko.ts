// CoinGecko API client (Analyst plan → Pro API). Docs: https://docs.coingecko.com/reference/introduction
// Every result carries a `source` tag (what was called, when, from cache or not) so replies and pages can
// show where numbers come from. Responses are cached (memory + Workers Cache API), 429/5xx are retried
// with backoff, and every request has a timeout. The API key goes in a header only: never in URLs or logs.
import { requireSecrets } from "../lib/config";
import { log } from "../lib/logger";
import { isValidSolanaAddress } from "../lib/solana";

export const COINGECKO_PRO_BASE = "https://pro-api.coingecko.com/api/v3";
const NETWORK = "solana";
/** Wrapped SOL mint. Wallet balances report native SOL as the system program address instead. */
export const SOL_MINT = "So11111111111111111111111111111111111111112";
const NATIVE_SOL_ADDRESS = "11111111111111111111111111111111";

/** How long each kind of data may be reused (seconds). */
export const TTL = {
  price: 30,
  rate: 60,
  token: 60,
  trades: 60,
  wallet: 30,
  pools: 120,
  search: 300,
  trending: 300,
  info: 600,
  holders: 600,
  coin: 86_400,
} as const;

// ---------- Result types ----------

export interface Source {
  provider: "coingecko";
  /** Endpoint template, e.g. "/onchain/networks/solana/tokens/{address}/info". */
  endpoint: string;
  /** When the data was fetched from CoinGecko (unix ms). */
  fetchedAt: number;
  cached: boolean;
}

export interface Sourced<T> {
  data: T;
  source: Source;
}

export interface SimplePrice {
  price: number;
  change24hPct: number | null;
}

export interface PoolSummary {
  address: string;
  name: string;
  dex: string | null;
  createdAt: string | null;
  reserveUsd: number | null;
  volume24hUsd: number | null;
  priceChange24hPct: number | null;
  buys24h: number | null;
  sells24h: number | null;
  buyers24h: number | null;
  sellers24h: number | null;
  baseTokenAddress: string | null;
  quoteTokenAddress: string | null;
  baseTokenPriceUsd: number | null;
  fdvUsd: number | null;
  marketCapUsd: number | null;
}

export interface OnchainToken {
  address: string;
  name: string;
  symbol: string;
  decimals: number | null;
  imageUrl: string | null;
  coingeckoCoinId: string | null;
  priceUsd: number | null;
  fdvUsd: number | null;
  marketCapUsd: number | null;
  totalReserveUsd: number | null;
  volume24hUsd: number | null;
  topPools: PoolSummary[];
}

export interface TokenInfo {
  address: string;
  name: string;
  symbol: string;
  decimals: number | null;
  imageUrl: string | null;
  coingeckoCoinId: string | null;
  websites: string[];
  twitterHandle: string | null;
  telegramHandle: string | null;
  discordUrl: string | null;
  gtScore: number | null;
  gtVerified: boolean | null;
  categories: string[];
  holders: {
    count: number | null;
    top10Pct: number | null;
    top11to20Pct: number | null;
    top21to40Pct: number | null;
    restPct: number | null;
  };
  /** true = ON (someone can still mint / freeze), false = OFF, null = CoinGecko doesn't know. */
  mintAuthority: boolean | null;
  freezeAuthority: boolean | null;
  isHoneypot: boolean | null;
  developerHoldingPct: number | null;
}

export interface TopHolder {
  rank: number;
  address: string;
  label: string | null;
  amount: number | null;
  percentage: number | null;
  valueUsd: number | null;
}

export interface Trade {
  txHash: string;
  kind: "buy" | "sell";
  at: string;
  walletAddress: string | null;
  volumeUsd: number | null;
  fromTokenAddress: string;
  toTokenAddress: string;
  fromAmount: number | null;
  toAmount: number | null;
}

export interface OnchainPrice {
  priceUsd: number | null;
  change24hPct: number | null;
  marketCapUsd: number | null;
}

export interface SearchCoin {
  id: string;
  name: string;
  symbol: string;
  marketCapRank: number | null;
  thumb: string | null;
}

export interface WalletHolding {
  /** Token mint. Native SOL is reported as the wrapped SOL mint so prices line up. */
  mint: string;
  isNative: boolean;
  name: string;
  symbol: string;
  decimals: number | null;
  coingeckoCoinId: string | null;
  balance: number | null;
  priceUsd: number | null;
  valueUsd: number | null;
  change24hPct: number | null;
  liquidityUsd: number | null;
}

export interface WalletPnlToken {
  mint: string;
  name: string;
  symbol: string;
  realizedUsd: number | null;
  unrealizedUsd: number | null;
  avgBuyPriceUsd: number | null;
  avgSellPriceUsd: number | null;
  buys: number;
  sells: number;
  totalBuyUsd: number | null;
  totalSellUsd: number | null;
}

// ---------- Errors ----------

export class CoinGeckoError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly endpoint: string,
  ) {
    super(message);
    this.name = "CoinGeckoError";
  }

  /** True when trying again later might work (rate limit, outage, timeout). */
  get retryable(): boolean {
    return this.status === 0 || this.status === 429 || this.status >= 500;
  }
}

// ---------- Client ----------

interface CacheEntry {
  expires: number;
  fetchedAt: number;
  body: unknown;
}

/** Shared by all clients in this Worker instance, so repeat questions within seconds cost nothing. */
const sharedMemory = new Map<string, CacheEntry>();
const MEMORY_MAX = 300;

export interface CoinGeckoOptions {
  apiKey: string;
  baseUrl?: string;
  /** Per request, in ms (default 8s). */
  timeoutMs?: number;
  /** Retries after a 429 / 5xx / timeout (default 2). */
  maxRetries?: number;
  /** Workers Cache API (e.g. caches.default). null = no shared cache (Node scripts, tests). */
  cache?: Cache | null;
  /** In-memory cache. Defaults to one shared per Worker instance; false turns it off. */
  memory?: Map<string, CacheEntry> | false;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Called with every fresh (non-cached) response body. The smoke script uses it to save fixtures. */
  onResponse?: (endpoint: string, url: string, body: unknown) => void;
}

type Params = Record<string, string | number | boolean | undefined>;

export class CoinGeckoClient {
  private readonly baseUrl: string;
  private readonly memory: Map<string, CacheEntry> | null;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;

  constructor(private readonly opts: CoinGeckoOptions) {
    this.baseUrl = opts.baseUrl ?? COINGECKO_PRO_BASE;
    this.memory = opts.memory === false ? null : (opts.memory ?? sharedMemory);
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.now = opts.now ?? Date.now;
  }

  /** How many naira one US dollar buys right now (from /exchange_rates, BTC-based rates). */
  async getNgnRate(): Promise<Sourced<number>> {
    const endpoint = "/exchange_rates";
    const { body, source } = await this.get<ExchangeRatesRaw>(endpoint, endpoint, {}, TTL.rate);
    const ngn = num(body.rates?.ngn?.value);
    const usd = num(body.rates?.usd?.value);
    if (!ngn || !usd) throw new CoinGeckoError("NGN or USD rate missing", 502, endpoint);
    return { data: ngn / usd, source };
  }

  /** Prices of listed coins by CoinGecko id, e.g. getSimplePrices(["solana"]) → .solana.ngn.price */
  async getSimplePrices<V extends string = "ngn" | "usd">(
    ids: string[],
    vsCurrencies: V[] = ["ngn", "usd"] as V[],
  ): Promise<Sourced<Record<string, Partial<Record<V, SimplePrice>>>>> {
    const endpoint = "/simple/price";
    const { body, source } = await this.get<Record<string, Record<string, number>>>(
      endpoint,
      endpoint,
      {
        ids: [...new Set(ids)].sort().join(","),
        vs_currencies: vsCurrencies.join(","),
        include_24hr_change: true,
      },
      TTL.price,
    );
    const out: Record<string, Partial<Record<V, SimplePrice>>> = {};
    for (const [id, row] of Object.entries(body ?? {})) {
      const prices: Partial<Record<V, SimplePrice>> = {};
      for (const vs of vsCurrencies) {
        const price = num(row[vs]);
        if (price !== null) prices[vs] = { price, change24hPct: num(row[`${vs}_24h_change`]) };
      }
      out[id] = prices;
    }
    return { data: out, source };
  }

  /** Price, FDV, liquidity and top pools of a Solana token. */
  async getOnchainToken(mint: string): Promise<Sourced<OnchainToken>> {
    const endpoint = "/onchain/networks/solana/tokens/{address}";
    const { body, source } = await this.get<JsonApi<TokenAttrs>>(
      endpoint,
      `/onchain/networks/${NETWORK}/tokens/${checkMint(mint, endpoint)}`,
      { include: "top_pools" },
      TTL.token,
    );
    const a = body.data?.attributes ?? ({} as TokenAttrs);
    const pools = (body.included ?? []).filter((i) => i.type === "pool").map(toPool);
    return {
      data: {
        address: a.address ?? mint,
        name: a.name ?? "",
        symbol: a.symbol ?? "",
        decimals: num(a.decimals),
        imageUrl: realUrl(a.image_url),
        coingeckoCoinId: a.coingecko_coin_id ?? null,
        priceUsd: num(a.price_usd),
        fdvUsd: num(a.fdv_usd),
        marketCapUsd: num(a.market_cap_usd),
        totalReserveUsd: num(a.total_reserve_in_usd),
        volume24hUsd: num(a.volume_usd?.h24),
        topPools: pools,
      },
      source,
    };
  }

  /** Safety and metadata: mint/freeze authority, honeypot, GT score, holder spread, socials. */
  async getTokenInfo(mint: string): Promise<Sourced<TokenInfo>> {
    const endpoint = "/onchain/networks/solana/tokens/{address}/info";
    const { body, source } = await this.get<JsonApi<InfoAttrs>>(
      endpoint,
      `/onchain/networks/${NETWORK}/tokens/${checkMint(mint, endpoint)}/info`,
      {},
      TTL.info,
    );
    const a = body.data?.attributes ?? ({} as InfoAttrs);
    const d = a.holders?.distribution_percentage;
    return {
      data: {
        address: a.address ?? mint,
        name: a.name ?? "",
        symbol: a.symbol ?? "",
        decimals: num(a.decimals),
        imageUrl: realUrl(a.image_url),
        coingeckoCoinId: a.coingecko_coin_id ?? null,
        websites: a.websites ?? [],
        twitterHandle: a.twitter_handle ?? null,
        telegramHandle: a.telegram_handle ?? null,
        discordUrl: a.discord_url ?? null,
        gtScore: num(a.gt_score),
        gtVerified: typeof a.gt_verified === "boolean" ? a.gt_verified : null,
        categories: a.categories ?? [],
        holders: {
          count: num(a.holders?.count),
          top10Pct: num(d?.top_10),
          top11to20Pct: num(d?.["11_20"]),
          top21to40Pct: num(d?.["21_40"]),
          restPct: num(d?.rest),
        },
        mintAuthority: yesNo(a.mint_authority),
        freezeAuthority: yesNo(a.freeze_authority),
        isHoneypot: yesNo(a.is_honeypot),
        developerHoldingPct: num(a.developer_holding_percentage),
      },
      source,
    };
  }

  /** Biggest holders (Solana: up to 40). Pro-only endpoint. */
  async getTopHolders(
    mint: string,
    count = 40,
  ): Promise<Sourced<{ holders: TopHolder[]; lastUpdatedAt: string | null }>> {
    const endpoint = "/onchain/networks/solana/tokens/{address}/top_holders";
    const { body, source } = await this.get<JsonApi<TopHoldersAttrs>>(
      endpoint,
      `/onchain/networks/${NETWORK}/tokens/${checkMint(mint, endpoint)}/top_holders`,
      { holders: Math.min(Math.max(1, Math.floor(count)), 40) },
      TTL.holders,
    );
    const a = body.data?.attributes;
    return {
      data: {
        lastUpdatedAt: a?.last_updated_at ?? null,
        holders: (a?.holders ?? []).map((h) => ({
          rank: h.rank,
          address: h.address,
          label: h.label ?? null,
          amount: num(h.amount),
          percentage: num(h.percentage),
          valueUsd: num(h.value),
        })),
      },
      source,
    };
  }

  /** Holder count over time (is the community growing or leaving?). */
  async getHoldersChart(mint: string): Promise<Sourced<{ at: string; count: number }[]>> {
    const endpoint = "/onchain/networks/solana/tokens/{address}/holders_chart";
    const { body, source } = await this.get<JsonApi<{ token_holders_list?: [string, number][] }>>(
      endpoint,
      `/onchain/networks/${NETWORK}/tokens/${checkMint(mint, endpoint)}/holders_chart`,
      {},
      TTL.holders,
    );
    const list = body.data?.attributes?.token_holders_list ?? [];
    return { data: list.map(([at, count]) => ({ at, count })), source };
  }

  /** Pools that trade this token (liquidity, age, 24h buys/sells). */
  async getTokenPools(mint: string): Promise<Sourced<PoolSummary[]>> {
    const endpoint = "/onchain/networks/solana/tokens/{address}/pools";
    const { body, source } = await this.get<JsonApiList<PoolAttrs>>(
      endpoint,
      `/onchain/networks/${NETWORK}/tokens/${checkMint(mint, endpoint)}/pools`,
      {},
      TTL.pools,
    );
    return { data: (body.data ?? []).map(toPool), source };
  }

  /** Recent trades in a pool (last 24h), newest first. */
  async getPoolTrades(pool: string, limit = 100): Promise<Sourced<Trade[]>> {
    const endpoint = "/onchain/networks/solana/pools/{pool}/trades";
    const { body, source } = await this.get<JsonApiList<TradeAttrs>>(
      endpoint,
      `/onchain/networks/${NETWORK}/pools/${checkMint(pool, endpoint)}/trades`,
      { per_page: Math.min(Math.max(1, Math.floor(limit)), 100) },
      TTL.trades,
    );
    return {
      data: (body.data ?? []).map(({ attributes: t }) => ({
        txHash: t.tx_hash,
        kind: t.kind === "sell" ? "sell" : "buy",
        at: t.block_timestamp,
        walletAddress: t.tx_from_address ?? null,
        volumeUsd: num(t.volume_in_usd),
        fromTokenAddress: t.from_token_address,
        toTokenAddress: t.to_token_address,
        fromAmount: num(t.from_token_amount),
        toAmount: num(t.to_token_amount),
      })),
      source,
    };
  }

  /** USD prices + 24h change for many Solana tokens at once (100 per request). Unknown mints are left out. */
  async getOnchainPrices(mints: string[]): Promise<Sourced<Record<string, OnchainPrice>>> {
    const endpoint = "/onchain/simple/networks/solana/token_price/{addresses}";
    const unique = [...new Set(mints.map((m) => checkMint(m, endpoint)))].sort();
    const out: Record<string, OnchainPrice> = {};
    let source: Source = { provider: "coingecko", endpoint, fetchedAt: this.now(), cached: true };
    for (let i = 0; i < unique.length; i += 100) {
      const chunk = unique.slice(i, i + 100);
      const res = await this.get<JsonApi<SimpleTokenPriceAttrs>>(
        endpoint,
        `/onchain/simple/networks/${NETWORK}/token_price/${chunk.join(",")}`,
        { include_24hr_price_change: true, include_market_cap: true },
        TTL.price,
      );
      const a = res.body.data?.attributes;
      for (const mint of chunk) {
        const price = a?.token_prices?.[mint];
        if (price === undefined || price === null) continue;
        out[mint] = {
          priceUsd: num(price),
          change24hPct: num(a?.h24_price_change_percentage?.[mint]),
          marketCapUsd: num(a?.market_cap_usd?.[mint]),
        };
      }
      // The oldest data and "cached" only if every chunk was cached.
      source = {
        ...source,
        fetchedAt: Math.min(source.fetchedAt, res.source.fetchedAt),
        cached: source.cached && res.source.cached,
      };
    }
    return { data: out, source };
  }

  /** Finds coins by name or ticker: listed coins (/search) and Solana pools (onchain search). */
  async searchTokens(
    query: string,
  ): Promise<Sourced<{ coins: SearchCoin[]; pools: PoolSummary[] }>> {
    const q = query.trim().slice(0, 64);
    if (!q) throw new CoinGeckoError("Empty search", 400, "/search");
    const [coins, pools] = await Promise.all([
      this.get<{ coins?: SearchCoinRaw[] }>("/search", "/search", { query: q }, TTL.search),
      this.get<JsonApiList<PoolAttrs>>(
        "/onchain/search/pools",
        "/onchain/search/pools",
        { query: q, network: NETWORK },
        TTL.search,
      ),
    ]);
    return {
      data: {
        coins: (coins.body.coins ?? []).slice(0, 10).map((c) => ({
          id: c.id,
          name: c.name,
          symbol: c.symbol,
          marketCapRank: num(c.market_cap_rank),
          thumb: realUrl(c.thumb),
        })),
        pools: (pools.body.data ?? []).slice(0, 10).map(toPool),
      },
      source: {
        provider: "coingecko",
        endpoint: "/search + /onchain/search/pools",
        fetchedAt: Math.min(coins.source.fetchedAt, pools.source.fetchedAt),
        cached: coins.source.cached && pools.source.cached,
      },
    };
  }

  /** The Solana token address (mint) of a listed coin, or null if it isn't on Solana. */
  async getCoinSolanaAddress(id: string): Promise<Sourced<string | null>> {
    const endpoint = "/coins/{id}";
    if (!/^[a-z0-9-]{1,100}$/.test(id)) throw new CoinGeckoError("Bad coin id", 400, endpoint);
    const { body, source } = await this.get<{ platforms?: Record<string, string | null> }>(
      endpoint,
      `/coins/${id}`,
      {
        localization: false,
        tickers: false,
        market_data: false,
        community_data: false,
        developer_data: false,
        sparkline: false,
      },
      TTL.coin,
    );
    const mint = body.platforms?.[NETWORK]?.trim() ?? "";
    return { data: isValidSolanaAddress(mint) ? mint : null, source };
  }

  /** Trending Solana pools right now. */
  async getTrendingPools(): Promise<Sourced<PoolSummary[]>> {
    const endpoint = "/onchain/networks/solana/trending_pools";
    const { body, source } = await this.get<JsonApiList<PoolAttrs>>(
      endpoint,
      `/onchain/networks/${NETWORK}/trending_pools`,
      {},
      TTL.trending,
    );
    return { data: (body.data ?? []).map(toPool), source };
  }

  /**
   * Every token a Solana wallet holds, with USD value (largest first, up to 100).
   * `minReserveUsd` leaves out tokens whose pools hold less than that (spam and dead tokens); the
   * total and the holding count then leave them out too.
   */
  async getWalletBalances(
    wallet: string,
    opts: { minReserveUsd?: number } = {},
  ): Promise<
    Sourced<{
      totalValueUsd: number | null;
      totalHoldings: number | null;
      holdings: WalletHolding[];
    }>
  > {
    const endpoint = "/onchain/wallets/{address}/balances";
    const { body, source } = await this.get<JsonApi<WalletBalancesAttrs>>(
      endpoint,
      `/onchain/wallets/${checkMint(wallet, endpoint)}/balances`,
      {
        networks: NETWORK,
        per_page: 100,
        ...(opts.minReserveUsd ? { reserve_in_usd_min: opts.minReserveUsd } : {}),
      },
      TTL.wallet,
    );
    const a = body.data?.attributes;
    return {
      data: {
        totalValueUsd: num(a?.total_value_usd),
        totalHoldings: num(a?.total_holdings),
        holdings: (a?.balances ?? [])
          .filter((b) => b.network === NETWORK)
          .map((b) => {
            const isNative = b.token_type === "native" || b.address === NATIVE_SOL_ADDRESS;
            return {
              mint: isNative ? SOL_MINT : b.address,
              isNative,
              name: b.name ?? "",
              symbol: b.symbol ?? "",
              decimals: num(b.decimals),
              coingeckoCoinId: b.coingecko_coin_id ?? null,
              // `balance` is null when the token can't be resolved; balance_raw is always there.
              balance: num(b.balance) ?? rawToAmount(b.balance_raw, b.decimals),
              priceUsd: num(b.price_usd),
              valueUsd: num(b.value_usd),
              change24hPct: num(b.h24_price_change_percentage),
              liquidityUsd: num(b.total_reserve_in_usd),
            };
          }),
      },
      source,
    };
  }

  /** Profit and loss of a Solana wallet, per token. */
  async getWalletPnl(wallet: string): Promise<
    Sourced<{
      realizedUsd: number | null;
      unrealizedUsd: number | null;
      tokenCount: number;
      tokens: WalletPnlToken[];
    }>
  > {
    const endpoint = "/onchain/wallets/{address}/pnl";
    const { body, source } = await this.get<JsonApi<WalletPnlAttrs>>(
      endpoint,
      `/onchain/wallets/${checkMint(wallet, endpoint)}/pnl`,
      { networks: NETWORK, per_page: 100 },
      TTL.wallet,
    );
    const a = body.data?.attributes;
    return {
      data: {
        realizedUsd: num(a?.total_realized_pnl_usd),
        unrealizedUsd: num(a?.total_unrealized_pnl_usd),
        tokenCount: num(a?.total_tokens) ?? 0,
        tokens: (a?.token_stats ?? []).map((t) => ({
          mint: t.address,
          name: t.name ?? "",
          symbol: t.symbol ?? "",
          realizedUsd: num(t.realized_pnl_usd),
          unrealizedUsd: num(t.unrealized_pnl_usd),
          avgBuyPriceUsd: num(t.average_buy_price_usd),
          avgSellPriceUsd: num(t.average_sell_price_usd),
          buys: num(t.total_buy_count) ?? 0,
          sells: num(t.total_sell_count) ?? 0,
          totalBuyUsd: num(t.total_buy_usd),
          totalSellUsd: num(t.total_sell_usd),
        })),
      },
      source,
    };
  }

  // ---------- HTTP + caching ----------

  private async get<T>(
    endpoint: string,
    path: string,
    params: Params,
    ttlSeconds: number,
  ): Promise<{ body: T; source: Source }> {
    const url = new URL(this.baseUrl + path);
    for (const [k, v] of Object.entries(params).sort(([a], [b]) => a.localeCompare(b))) {
      if (v !== undefined) url.searchParams.set(k, String(v));
    }
    const key = url.toString(); // no API key in here: it travels in a header

    const hit = await this.readCache(key);
    if (hit) {
      return {
        body: hit.body as T,
        source: { provider: "coingecko", endpoint, fetchedAt: hit.fetchedAt, cached: true },
      };
    }

    const body = await this.fetchJson(endpoint, key);
    const fetchedAt = this.now();
    this.opts.onResponse?.(endpoint, key, body);
    await this.writeCache(key, { body, fetchedAt, expires: fetchedAt + ttlSeconds * 1000 });
    return {
      body: body as T,
      source: { provider: "coingecko", endpoint, fetchedAt, cached: false },
    };
  }

  private async fetchJson(endpoint: string, url: string): Promise<unknown> {
    const maxRetries = this.opts.maxRetries ?? 2;
    for (let attempt = 0; ; attempt++) {
      const started = this.now();
      let error: CoinGeckoError;
      let retryAfterMs: number | null = null;
      try {
        const res = await fetch(url, {
          headers: { "x-cg-pro-api-key": this.opts.apiKey, Accept: "application/json" },
          signal: AbortSignal.timeout(this.opts.timeoutMs ?? 8_000),
        });
        const body: unknown = await res.json().catch(() => null);
        log.info("coingecko_call", { endpoint, status: res.status, ms: this.now() - started });
        if (res.ok && body !== null) return body;
        error = new CoinGeckoError(
          errorMessage(body, res.status),
          res.ok ? 502 : res.status,
          endpoint,
        );
        const retryAfter = Number(res.headers.get("retry-after"));
        if (Number.isFinite(retryAfter) && retryAfter > 0) retryAfterMs = retryAfter * 1000;
      } catch (err) {
        // Network failure or timeout: status 0 = retryable.
        error = new CoinGeckoError(err instanceof Error ? err.name : "Network error", 0, endpoint);
        log.warn("coingecko_call_failed", { endpoint, error: error.message });
      }
      if (!error.retryable || attempt >= maxRetries) throw error;
      const delay = Math.min(retryAfterMs ?? 500 * 2 ** attempt, 5_000);
      log.warn("coingecko_retry", { endpoint, status: error.status, attempt: attempt + 1, delay });
      await this.sleep(delay);
    }
  }

  private async readCache(key: string): Promise<CacheEntry | null> {
    const now = this.now();
    const mem = this.memory?.get(key);
    if (mem && mem.expires > now) return mem;
    if (mem) this.memory?.delete(key);

    if (!this.opts.cache) return null;
    try {
      const res = await this.opts.cache.match(key);
      if (!res) return null;
      const fetchedAt = Number(res.headers.get("x-sabi-fetched-at")) || now;
      const expires = Number(res.headers.get("x-sabi-expires")) || now;
      if (expires <= now) return null;
      const entry = { body: await res.json(), fetchedAt, expires };
      this.remember(key, entry);
      return entry;
    } catch {
      return null; // a cache problem must never break a reply
    }
  }

  private async writeCache(key: string, entry: CacheEntry): Promise<void> {
    this.remember(key, entry);
    if (!this.opts.cache) return;
    const ttl = Math.max(1, Math.round((entry.expires - entry.fetchedAt) / 1000));
    try {
      await this.opts.cache.put(
        key,
        new Response(JSON.stringify(entry.body), {
          headers: {
            "Content-Type": "application/json",
            "Cache-Control": `public, max-age=${ttl}`,
            "X-Sabi-Fetched-At": String(entry.fetchedAt),
            "X-Sabi-Expires": String(entry.expires),
          },
        }),
      );
    } catch {
      // ignore: memory cache still works
    }
  }

  private remember(key: string, entry: CacheEntry): void {
    if (!this.memory) return;
    if (this.memory.size >= MEMORY_MAX) {
      const oldest = this.memory.keys().next().value;
      if (oldest !== undefined) this.memory.delete(oldest);
    }
    this.memory.set(key, entry);
  }
}

/** Client for the Worker: key from Cloudflare secrets, shared Cache API when available. */
export function coinGeckoFromEnv(env: Env): CoinGeckoClient {
  const { COINGECKO_API_KEY } = requireSecrets(env, ["COINGECKO_API_KEY"]);
  const cache = typeof caches !== "undefined" ? caches.default : null;
  return new CoinGeckoClient({ apiKey: COINGECKO_API_KEY, cache });
}

// ---------- Helpers ----------

function checkMint(address: string, endpoint: string): string {
  const a = address.trim();
  if (!isValidSolanaAddress(a)) throw new CoinGeckoError("Not a Solana address", 400, endpoint);
  return a;
}

/** Parses CoinGecko's numbers (often strings with many decimals). Bad values → null. */
function num(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

function rawToAmount(raw: unknown, decimals: unknown): number | null {
  const r = num(raw);
  const d = num(decimals);
  return r === null || d === null ? null : r / 10 ** d;
}

function yesNo(v: unknown): boolean | null {
  if (v === true || v === "yes") return true;
  if (v === false || v === "no") return false;
  return null;
}

function realUrl(v: unknown): string | null {
  return typeof v === "string" && /^https?:\/\//.test(v) ? v : null;
}

/** "solana_ABC…" → "ABC…" */
function stripNetwork(id: string | undefined): string | null {
  if (!id) return null;
  return id.startsWith(`${NETWORK}_`) ? id.slice(NETWORK.length + 1) : id;
}

function errorMessage(body: unknown, status: number): string {
  const b = body as { status?: { error_message?: string }; error?: string } | null;
  const msg = b?.status?.error_message ?? b?.error;
  return typeof msg === "string" ? msg.slice(0, 200) : `CoinGecko error ${status}`;
}

function toPool(p: JsonApiResource<PoolAttrs>): PoolSummary {
  const a = p.attributes ?? ({} as PoolAttrs);
  const tx = a.transactions?.h24;
  return {
    address: a.address ?? stripNetwork(p.id) ?? "",
    name: a.name ?? "",
    dex: p.relationships?.dex?.data?.id ?? null,
    createdAt: a.pool_created_at ?? null,
    reserveUsd: num(a.reserve_in_usd),
    volume24hUsd: num(a.volume_usd?.h24),
    priceChange24hPct: num(a.price_change_percentage?.h24),
    buys24h: num(tx?.buys),
    sells24h: num(tx?.sells),
    buyers24h: num(tx?.buyers),
    sellers24h: num(tx?.sellers),
    baseTokenAddress: stripNetwork(p.relationships?.base_token?.data?.id),
    quoteTokenAddress: stripNetwork(p.relationships?.quote_token?.data?.id),
    baseTokenPriceUsd: num(a.base_token_price_usd),
    fdvUsd: num(a.fdv_usd),
    marketCapUsd: num(a.market_cap_usd),
  };
}

// ---------- Raw response shapes (only the fields we read) ----------

interface JsonApiResource<A> {
  id?: string;
  type?: string;
  attributes: A;
  relationships?: Record<string, { data?: { id?: string; type?: string } }>;
}
interface JsonApi<A> {
  data?: JsonApiResource<A>;
  included?: JsonApiResource<PoolAttrs>[];
}
interface JsonApiList<A> {
  data?: JsonApiResource<A>[];
}
type NumLike = string | number | null | undefined;

interface ExchangeRatesRaw {
  rates?: Record<string, { value?: number }>;
}
interface TokenAttrs {
  address?: string;
  name?: string;
  symbol?: string;
  decimals?: NumLike;
  image_url?: string | null;
  coingecko_coin_id?: string | null;
  price_usd?: NumLike;
  fdv_usd?: NumLike;
  market_cap_usd?: NumLike;
  total_reserve_in_usd?: NumLike;
  volume_usd?: { h24?: NumLike };
}
interface InfoAttrs {
  address?: string;
  name?: string;
  symbol?: string;
  decimals?: NumLike;
  image_url?: string | null;
  coingecko_coin_id?: string | null;
  websites?: string[];
  twitter_handle?: string | null;
  telegram_handle?: string | null;
  discord_url?: string | null;
  gt_score?: NumLike;
  gt_verified?: boolean;
  categories?: string[];
  holders?: {
    count?: NumLike;
    distribution_percentage?: Record<"top_10" | "11_20" | "21_40" | "rest", NumLike>;
  };
  mint_authority?: string | boolean | null;
  freeze_authority?: string | boolean | null;
  is_honeypot?: string | boolean | null;
  developer_holding_percentage?: NumLike;
}
interface TopHoldersAttrs {
  last_updated_at?: string;
  holders?: {
    rank: number;
    address: string;
    label?: string | null;
    amount?: NumLike;
    percentage?: NumLike;
    value?: NumLike;
  }[];
}
interface PoolAttrs {
  address?: string;
  name?: string;
  pool_created_at?: string | null;
  reserve_in_usd?: NumLike;
  base_token_price_usd?: NumLike;
  fdv_usd?: NumLike;
  market_cap_usd?: NumLike;
  volume_usd?: { h24?: NumLike };
  price_change_percentage?: { h24?: NumLike };
  transactions?: { h24?: { buys?: number; sells?: number; buyers?: number; sellers?: number } };
}
interface TradeAttrs {
  tx_hash: string;
  kind: string;
  block_timestamp: string;
  tx_from_address?: string | null;
  volume_in_usd?: NumLike;
  from_token_address: string;
  to_token_address: string;
  from_token_amount?: NumLike;
  to_token_amount?: NumLike;
}
interface SimpleTokenPriceAttrs {
  token_prices?: Record<string, NumLike>;
  h24_price_change_percentage?: Record<string, NumLike>;
  market_cap_usd?: Record<string, NumLike>;
}
interface SearchCoinRaw {
  id: string;
  name: string;
  symbol: string;
  market_cap_rank?: number | null;
  thumb?: string;
}
interface WalletBalancesAttrs {
  total_value_usd?: NumLike;
  total_holdings?: NumLike;
  balances?: {
    network: string;
    address: string;
    token_type?: string;
    name?: string;
    symbol?: string;
    decimals?: NumLike;
    coingecko_coin_id?: string | null;
    balance?: NumLike;
    balance_raw?: NumLike;
    price_usd?: NumLike;
    value_usd?: NumLike;
    h24_price_change_percentage?: NumLike;
    total_reserve_in_usd?: NumLike;
  }[];
}
interface WalletPnlAttrs {
  total_realized_pnl_usd?: NumLike;
  total_unrealized_pnl_usd?: NumLike;
  total_tokens?: NumLike;
  token_stats?: {
    address: string;
    name?: string;
    symbol?: string;
    realized_pnl_usd?: NumLike;
    unrealized_pnl_usd?: NumLike;
    average_buy_price_usd?: NumLike;
    average_sell_price_usd?: NumLike;
    total_buy_count?: NumLike;
    total_sell_count?: NumLike;
    total_buy_usd?: NumLike;
    total_sell_usd?: NumLike;
  }[];
}
