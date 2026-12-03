import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CoinGeckoClient,
  CoinGeckoError,
  SOL_MINT,
  TTL,
  coinGeckoFromEnv,
} from "../src/clients/coingecko";
import {
  attributeIfUsed,
  attributionHtml,
  withAttribution,
  COINGECKO_ATTRIBUTION,
} from "../src/lib/attribution";
import { ConfigError } from "../src/lib/config";
import { base58Encode, randomBytes } from "./lib/base58";
import exchangeRates from "./fixtures/coingecko/exchange_rates.json";
import holdersChart from "./fixtures/coingecko/holders_chart.json";
import onchainToken from "./fixtures/coingecko/onchain_token.json";
import onchainTokenPrice from "./fixtures/coingecko/onchain_token_price.json";
import poolTrades from "./fixtures/coingecko/pool_trades.json";
import search from "./fixtures/coingecko/search.json";
import searchPools from "./fixtures/coingecko/search_pools.json";
import simplePrice from "./fixtures/coingecko/simple_price.json";
import tokenInfo from "./fixtures/coingecko/token_info.json";
import tokenInfoUsdc from "./fixtures/coingecko/token_info_usdc.json";
import tokenPools from "./fixtures/coingecko/token_pools.json";
import topHolders from "./fixtures/coingecko/top_holders.json";
import trendingPools from "./fixtures/coingecko/trending_pools.json";
import walletBalances from "./fixtures/coingecko/wallet_balances.json";
import walletPnl from "./fixtures/coingecko/wallet_pnl.json";

// Public token mints (not secrets).
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const WALLET = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const KEY = "test-cg-key";

/** Fixture for each path (longest match wins). */
const ROUTES: [RegExp, unknown][] = [
  [/\/exchange_rates$/, exchangeRates],
  [/\/simple\/price$/, simplePrice],
  [/\/onchain\/simple\/networks\/solana\/token_price\//, onchainTokenPrice],
  [new RegExp(`/tokens/${USDC}/info$`), tokenInfoUsdc],
  [/\/tokens\/[^/]+\/info$/, tokenInfo],
  [/\/tokens\/[^/]+\/top_holders$/, topHolders],
  [/\/tokens\/[^/]+\/holders_chart$/, holdersChart],
  [/\/tokens\/[^/]+\/pools$/, tokenPools],
  [/\/tokens\/[^/]+$/, onchainToken],
  [/\/pools\/[^/]+\/trades$/, poolTrades],
  [/\/onchain\/search\/pools$/, searchPools],
  [/\/search$/, search],
  [/\/trending_pools$/, trendingPools],
  [/\/wallets\/[^/]+\/balances$/, walletBalances],
  [/\/wallets\/[^/]+\/pnl$/, walletPnl],
];

interface Call {
  url: URL;
  key: string | null;
}

function json(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

/** Fakes CoinGecko with the saved fixtures and records every request. */
function fakeCoinGecko() {
  const calls: Call[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    calls.push({ url, key: new Headers(init?.headers).get("x-cg-pro-api-key") });
    const route = ROUTES.find(([re]) => re.test(url.pathname));
    return route
      ? json(200, route[1])
      : json(404, { status: { error_code: 404, error_message: "Not found" } });
  });
  return calls;
}

function client(extra: Partial<ConstructorParameters<typeof CoinGeckoClient>[0]> = {}) {
  return new CoinGeckoClient({
    apiKey: KEY,
    cache: null,
    memory: new Map(),
    sleep: async () => {},
    ...extra,
  });
}

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("requests", () => {
  it("sends the key in the x-cg-pro-api-key header, never in the URL", async () => {
    const calls = fakeCoinGecko();
    await client().getNgnRate();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.key).toBe(KEY);
    expect(calls[0]!.url.origin).toBe("https://pro-api.coingecko.com");
    expect(calls[0]!.url.pathname).toBe("/api/v3/exchange_rates");
    expect(calls[0]!.url.toString()).not.toContain(KEY);
  });

  it("never logs the key", async () => {
    fakeCoinGecko();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await client().getTokenInfo(BONK);
    const out = log.mock.calls.map((c) => String(c[0])).join("\n");
    expect(out).toContain("coingecko_call");
    expect(out).not.toContain(KEY);
  });

  it("refuses bad addresses without calling CoinGecko", async () => {
    const calls = fakeCoinGecko();
    await expect(client().getTokenInfo("not-an-address")).rejects.toMatchObject({
      name: "CoinGeckoError",
      status: 400,
      retryable: false,
    });
    await expect(client().getOnchainPrices([BONK, "0OIl"])).rejects.toBeInstanceOf(CoinGeckoError);
    expect(calls).toHaveLength(0);
  });
});

describe("parsing (real CoinGecko responses saved by the smoke script)", () => {
  it("getNgnRate: naira per dollar from the BTC-based exchange rates", async () => {
    fakeCoinGecko();
    const { data, source } = await client().getNgnRate();
    expect(data).toBeCloseTo(exchangeRates.rates.ngn.value / exchangeRates.rates.usd.value, 6);
    expect(data).toBeGreaterThan(100);
    expect(source).toMatchObject({
      provider: "coingecko",
      endpoint: "/exchange_rates",
      cached: false,
    });
  });

  it("getSimplePrices: naira and dollar prices with 24h change", async () => {
    const calls = fakeCoinGecko();
    const { data } = await client().getSimplePrices(["solana", "bonk", "solana", "usd-coin"]);
    expect(calls[0]!.url.searchParams.get("ids")).toBe("bonk,solana,usd-coin");
    expect(calls[0]!.url.searchParams.get("vs_currencies")).toBe("ngn,usd");
    expect(data.solana?.ngn?.price).toBe(simplePrice.solana.ngn);
    expect(data.solana?.usd?.change24hPct).toBe(simplePrice.solana.usd_24h_change);
    expect(data.bonk?.usd?.price).toBeLessThan(0.001);
  });

  it("getOnchainPrices: many mints, numbers parsed, unknown mints left out", async () => {
    const calls = fakeCoinGecko();
    const unknown = "11111111111111111111111111111112";
    const { data } = await client().getOnchainPrices([BONK, USDC, SOL_MINT, BONK, unknown]);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url.searchParams.get("include_24hr_price_change")).toBe("true");
    expect(Object.keys(data).sort()).toEqual([BONK, USDC, SOL_MINT].sort());
    expect(data[USDC]!.priceUsd).toBeCloseTo(1, 1);
    expect(typeof data[BONK]!.change24hPct).toBe("number");
    expect(data[SOL_MINT]!.marketCapUsd).toBeGreaterThan(0);
  });

  it("getOnchainPrices: splits more than 100 mints into several requests", async () => {
    const calls = fakeCoinGecko();
    const mints = Array.from({ length: 150 }, () => base58Encode(randomBytes(32)));
    const { data } = await client().getOnchainPrices([BONK, ...mints]);
    expect(calls).toHaveLength(2);
    const sizes = calls.map((c) => c.url.pathname.split("/").at(-1)!.split(",").length);
    expect(sizes.sort((a, b) => a - b)).toEqual([51, 100]);
    expect(Object.keys(data)).toEqual([BONK]); // the made-up mints have no price
  });

  it("getOnchainToken: price, FDV, liquidity and top pools", async () => {
    fakeCoinGecko();
    const { data } = await client().getOnchainToken(BONK);
    expect(data).toMatchObject({
      address: BONK,
      symbol: "Bonk",
      decimals: 5,
      coingeckoCoinId: "bonk",
    });
    expect(data.priceUsd).toBeGreaterThan(0);
    expect(data.fdvUsd).toBeGreaterThan(0);
    expect(data.topPools.length).toBeGreaterThan(0);
    expect(data.topPools[0]!.address).toMatch(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
  });

  it("getTokenInfo: safety flags and holder spread", async () => {
    fakeCoinGecko();
    const { data } = await client().getTokenInfo(BONK);
    expect(data.mintAuthority).toBe(false);
    expect(data.freezeAuthority).toBe(false);
    expect(data.isHoneypot).toBeNull(); // "unknown" → null, not false
    expect(data.gtScore).toBeGreaterThan(0);
    expect(data.holders.count).toBeGreaterThan(1000);
    expect(data.holders.top10Pct).toBeGreaterThan(0);
    expect(data.twitterHandle).toBe("bonk_inu");
  });

  it("getTokenInfo: USDC has mint and freeze authority ON (normal for stablecoins)", async () => {
    fakeCoinGecko();
    const { data } = await client().getTokenInfo(USDC);
    expect(data.freezeAuthority).toBe(true);
    expect(data.mintAuthority).toBe(true);
  });

  it("getTopHolders: parsed list, and the count is capped at 40 for Solana", async () => {
    const calls = fakeCoinGecko();
    const { data } = await client().getTopHolders(BONK, 100);
    expect(calls[0]!.url.searchParams.get("holders")).toBe("40");
    expect(data.holders[0]).toMatchObject({ rank: 1 });
    expect(data.holders[0]!.percentage).toBeGreaterThan(0);
    expect(data.lastUpdatedAt).toMatch(/^\d{4}-/);
  });

  it("getHoldersChart: points over time", async () => {
    fakeCoinGecko();
    const { data } = await client().getHoldersChart(BONK);
    expect(data.length).toBeGreaterThan(1);
    expect(data[0]).toEqual({ at: expect.stringMatching(/^\d{4}-/), count: expect.any(Number) });
  });

  it("getTokenPools: liquidity, age, buys/sells and token addresses", async () => {
    fakeCoinGecko();
    const { data } = await client().getTokenPools(BONK);
    const p = data[0]!;
    expect(p.reserveUsd).toBeGreaterThan(0);
    expect(p.createdAt).toMatch(/^\d{4}-/);
    expect(p.baseTokenAddress).toBe(BONK); // "solana_" prefix removed
    expect(typeof p.dex).toBe("string");
    expect(typeof p.buys24h).toBe("number");
  });

  it("getPoolTrades: buys and sells with USD volume", async () => {
    const calls = fakeCoinGecko();
    const pool = "31p1hptjhFo6ZD8oBqkfutNXQKGGPyi7YcEAfsyKW777";
    const { data } = await client().getPoolTrades(pool, 500);
    expect(calls[0]!.url.searchParams.get("per_page")).toBe("100");
    expect(data.length).toBeGreaterThan(0);
    expect(["buy", "sell"]).toContain(data[0]!.kind);
    expect(data[0]!.txHash.length).toBeGreaterThan(40);
    expect(typeof data[0]!.volumeUsd).toBe("number");
  });

  it("searchTokens: listed coins and Solana pools, one combined source", async () => {
    const calls = fakeCoinGecko();
    const { data, source } = await client().searchTokens("  bonk ");
    expect(calls.map((c) => c.url.pathname).sort()).toEqual([
      "/api/v3/onchain/search/pools",
      "/api/v3/search",
    ]);
    expect(
      calls.find((c) => c.url.pathname.endsWith("/pools"))!.url.searchParams.get("network"),
    ).toBe("solana");
    expect(data.coins.some((c) => c.id === "bonk")).toBe(true);
    expect(data.pools.length).toBeGreaterThan(0);
    expect(source.endpoint).toContain("/search");
    await expect(client().searchTokens("   ")).rejects.toBeInstanceOf(CoinGeckoError);
  });

  it("getTrendingPools: trending Solana pools", async () => {
    fakeCoinGecko();
    const { data } = await client().getTrendingPools();
    expect(data.length).toBeGreaterThan(0);
    expect(data[0]!.baseTokenAddress).toMatch(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
  });

  it("getWalletBalances: Solana holdings, native SOL mapped to the SOL mint", async () => {
    const calls = fakeCoinGecko();
    const { data } = await client().getWalletBalances(WALLET);
    expect(calls[0]!.url.searchParams.get("networks")).toBe("solana");
    const sol = data.holdings.find((h) => h.isNative)!;
    expect(sol).toMatchObject({ mint: SOL_MINT, symbol: "SOL", decimals: 9 });
    expect(sol.valueUsd).toBeGreaterThan(0);
    expect(data.totalValueUsd).toBeGreaterThan(0);
  });

  it("getWalletPnl: totals and per-token stats", async () => {
    fakeCoinGecko();
    const { data } = await client().getWalletPnl(WALLET);
    expect(data.tokenCount).toBe(walletPnl.data.attributes.total_tokens);
    expect(Array.isArray(data.tokens)).toBe(true);
    expect(data.realizedUsd).toBe(0);
  });
});

describe("caching", () => {
  it("memory: a second call within the TTL doesn't hit CoinGecko", async () => {
    const calls = fakeCoinGecko();
    let now = 1_000_000;
    const c = client({ now: () => now });
    const first = await c.getNgnRate();
    now += 10_000;
    const second = await c.getNgnRate();
    expect(calls).toHaveLength(1);
    expect(second.data).toBe(first.data);
    expect(second.source).toMatchObject({ cached: true, fetchedAt: 1_000_000 });
  });

  it("memory: fetches again after the TTL", async () => {
    const calls = fakeCoinGecko();
    let now = 1_000_000;
    const c = client({ now: () => now });
    await c.getNgnRate();
    now += TTL.rate * 1000 + 1;
    const again = await c.getNgnRate();
    expect(calls).toHaveLength(2);
    expect(again.source.cached).toBe(false);
  });

  it("Workers Cache API: shared between clients (and Worker instances)", async () => {
    const calls = fakeCoinGecko();
    const cache = await caches.open(`cg-test-${crypto.randomUUID()}`);
    await client({ cache, memory: false }).getTokenInfo(BONK);
    const second = await client({ cache, memory: false }).getTokenInfo(BONK);
    expect(calls).toHaveLength(1);
    expect(second.source.cached).toBe(true);
    expect(second.data.symbol).toBe("Bonk");
  });

  it("Workers Cache API: expired entries are ignored", async () => {
    const calls = fakeCoinGecko();
    const cache = await caches.open(`cg-test-${crypto.randomUUID()}`);
    let now = Date.now();
    await client({ cache, memory: false, now: () => now }).getNgnRate();
    now += TTL.rate * 1000 + 1;
    await client({ cache, memory: false, now: () => now }).getNgnRate();
    expect(calls).toHaveLength(2);
  });
});

describe("errors and retries", () => {
  it("429: waits (Retry-After) and tries again", async () => {
    let n = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      ++n === 1
        ? json(429, { error: "Too many" }, { "Retry-After": "2" })
        : json(200, exchangeRates),
    );
    const sleep = vi.fn(async () => {});
    const { data } = await client({ sleep }).getNgnRate();
    expect(data).toBeGreaterThan(100);
    expect(n).toBe(2);
    expect(sleep).toHaveBeenCalledWith(2000);
  });

  it("gives up after the retries with a retryable error", async () => {
    let n = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      n++;
      return json(503, {});
    });
    const sleep = vi.fn(async () => {});
    await expect(client({ sleep, maxRetries: 2 }).getNgnRate()).rejects.toMatchObject({
      status: 503,
      retryable: true,
    });
    expect(n).toBe(3);
    expect(sleep.mock.calls.map((c) => (c as unknown[])[0])).toEqual([500, 1000]);
  });

  it("404 (unknown token): no retry, not retryable, CoinGecko's message kept", async () => {
    const calls = fakeCoinGecko();
    vi.mocked(fetch).mockImplementation(async (input) => {
      calls.push({ url: new URL(String(input)), key: null });
      return json(404, { status: { error_code: 404, error_message: "Not found" } });
    });
    await expect(client().getOnchainToken(BONK)).rejects.toMatchObject({
      status: 404,
      retryable: false,
      message: "Not found",
    });
    expect(calls).toHaveLength(1);
  });

  it("timeout / network error: status 0, retried", async () => {
    let n = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      if (++n === 1) throw new DOMException("timed out", "TimeoutError");
      return json(200, exchangeRates);
    });
    const { data } = await client().getNgnRate();
    expect(data).toBeGreaterThan(100);
    expect(n).toBe(2);
  });
});

describe("coinGeckoFromEnv", () => {
  it("uses the COINGECKO_API_KEY secret", async () => {
    const calls = fakeCoinGecko();
    await coinGeckoFromEnv(env).getNgnRate();
    expect(calls.at(-1)?.key).toBe(KEY);
  });

  it("explains a missing key without showing values", () => {
    expect(() => coinGeckoFromEnv({ ...env, COINGECKO_API_KEY: "" } as unknown as Env)).toThrow(
      ConfigError,
    );
  });
});

describe("attribution", () => {
  it("adds 'Data by CoinGecko' once", () => {
    const text = withAttribution("SOL na ₦92,000");
    expect(text).toBe(`SOL na ₦92,000\n\n_${COINGECKO_ATTRIBUTION}_`);
    expect(withAttribution(text)).toBe(text);
  });

  it("only when CoinGecko data was used", () => {
    const source = { provider: "coingecko", endpoint: "/x", fetchedAt: 1, cached: false } as const;
    expect(attributeIfUsed("hi", [])).toBe("hi");
    expect(attributeIfUsed("hi", [null, source])).toContain(COINGECKO_ATTRIBUTION);
  });

  it("HTML version links to CoinGecko", () => {
    expect(attributionHtml()).toContain('href="https://www.coingecko.com/en/api"');
  });
});
