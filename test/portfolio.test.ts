import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runTool } from "../src/brain/tools";
import { CoinGeckoClient, SOL_MINT } from "../src/clients/coingecko";
import { HeliusClient } from "../src/clients/helius";
import { formatNaira, formatNairaCompact, formatTokenAmount, formatUsd } from "../src/lib/format";
import {
  DUST_NGN,
  TOP_HOLDINGS,
  fetchPortfolio,
  summarizePortfolio,
  type Holding,
} from "../src/tools/portfolio";
import exchangeRates from "./fixtures/coingecko/exchange_rates.json";
import onchainTokenPrice from "./fixtures/coingecko/onchain_token_price.json";
import walletBalances from "./fixtures/coingecko/wallet_balances.json";
import dasAssets from "./fixtures/helius/das_assets.json";

const WALLET = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const RATE = exchangeRates.rates.ngn.value / exchangeRates.rates.usd.value;

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** CoinGecko and Helius answered from fixtures; `walletDown` makes the wallet endpoint fail. */
function fakeApis(opts: { walletBody?: unknown; walletDown?: boolean } = {}) {
  const urls: URL[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    urls.push(url);
    if (url.host.includes("helius")) {
      const { method } = JSON.parse(String(init?.body)) as { method: string };
      if (method === "getAssetsByOwner") return json(200, dasAssets);
      return json(200, { jsonrpc: "2.0", id: 1, error: { code: -32601, message: "nope" } });
    }
    if (url.pathname.endsWith("/exchange_rates")) return json(200, exchangeRates);
    if (url.pathname.includes("/onchain/wallets/")) {
      return opts.walletDown
        ? json(500, { error: "down" })
        : json(200, opts.walletBody ?? walletBalances);
    }
    if (url.pathname.includes("/token_price/")) return json(200, onchainTokenPrice);
    return json(404, { error: "not found" });
  });
  return urls;
}

const cg = () =>
  new CoinGeckoClient({
    apiKey: "test-cg-key",
    cache: null,
    memory: new Map(),
    sleep: async () => {},
    maxRetries: 0,
  });
const helius = () => new HeliusClient({ apiKey: "test-helius-key", maxRetries: 0 });

const h = (symbol: string, valueUsd: number, change24hPct: number | null = 0): Holding => ({
  mint: `${symbol}-mint`,
  symbol,
  name: symbol,
  amount: valueUsd,
  valueUsd,
  change24hPct,
});

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("summarizePortfolio", () => {
  it("sorts by value, lists the top tokens and groups the rest", () => {
    const holdings = [h("A", 10), ...Array.from({ length: 8 }, (_, i) => h(`T${i}`, 100 + i))];
    const s = summarizePortfolio(WALLET, { holdings, ngnRate: 1000 });
    expect(s.holdings).toHaveLength(TOP_HOLDINGS);
    expect(s.holdings[0]).toMatchObject({ token: "T7", valueNgn: "₦107,000", valueUsd: "$107.00" });
    // 2 smaller T tokens + A
    expect(s.otherSmallTokens).toEqual({ count: 3, valueNgn: "₦211,000", valueUsd: "$211.00" });
    expect(s.totalNgn).toBe(formatNaira((10 + 100 * 8 + 28) * 1000));
    expect(s.wallet).toBe("9WzD…AWWM");
    expect(s.isEmpty).toBe(false);
  });

  it("groups dust but always lists the biggest holding, even in a tiny wallet", () => {
    const rate = 1500;
    const tiny = summarizePortfolio(WALLET, { holdings: [h("SOL", 0.19)], ngnRate: rate });
    expect(tiny.holdings.map((x) => x.token)).toEqual(["SOL"]);
    expect(tiny.totalNgn).toBe(formatNaira(0.19 * rate));
    expect(tiny.otherSmallTokens).toBeNull();

    const dustUsd = (DUST_NGN - 1) / rate;
    const s = summarizePortfolio(WALLET, {
      holdings: [h("SOL", 50), h("DUST", dustUsd)],
      ngnRate: rate,
    });
    expect(s.holdings.map((x) => x.token)).toEqual(["SOL"]);
    expect(s.otherSmallTokens?.count).toBe(1);
  });

  it("computes the 24h change of the whole wallet from each token's change", () => {
    // 110 now after +10% (was 100), 90 now after -10% (was 100): 200 now, 200 before.
    const flat = summarizePortfolio(WALLET, {
      holdings: [h("UP", 110, 10), h("DOWN", 90, -10)],
      ngnRate: 1000,
    });
    expect(flat.change24h).toEqual({ percent: "0%", naira: "₦0" });
    expect(flat.holdings.map((x) => x.change24h)).toEqual(["+10%", "-10%"]);

    // 120 now after +20% (was 100), 100 unchanged: 220 now, 200 before → +10%, +₦20,000.
    const up = summarizePortfolio(WALLET, {
      holdings: [h("UP", 120, 20), h("SAME", 100, null)],
      ngnRate: 1000,
    });
    expect(up.change24h).toEqual({ percent: "+10%", naira: "+₦20,000" });
    expect(up.holdings[1]!.change24h).toBeNull();
  });

  it("counts value the source totalled but did not list as other tokens", () => {
    const s = summarizePortfolio(WALLET, {
      holdings: [h("SOL", 100)],
      ngnRate: 1000,
      totalUsd: 150,
      totalCount: 40,
    });
    expect(s.totalUsd).toBe("$150.00");
    expect(s.otherSmallTokens).toEqual({ count: 39, valueNgn: "₦50,000", valueUsd: "$50.00" });
  });

  it("an empty wallet (or only unpriced tokens) is empty", () => {
    const s = summarizePortfolio(WALLET, { holdings: [h("X", 0)], ngnRate: 1000 });
    expect(s).toMatchObject({ isEmpty: true, totalNgn: "₦0", holdings: [], change24h: null });
  });

  it("uses short naira for big wallets", () => {
    const s = summarizePortfolio(WALLET, { holdings: [h("SOL", 20_000)], ngnRate: 1500 });
    expect(s.totalNgn).toBe("₦30m");
    expect(s.totalUsd).toBe("$20,000");
  });
});

describe("fetchPortfolio", () => {
  it("uses CoinGecko's wallet endpoint, without spam tokens", async () => {
    const urls = fakeApis();
    const { summary, sources } = await fetchPortfolio(WALLET, { cg: cg(), helius: helius() });
    const walletUrl = urls.find((u) => u.pathname.includes("/onchain/wallets/"))!;
    expect(walletUrl.searchParams.get("reserve_in_usd_min")).toBe("1000");
    expect(walletUrl.searchParams.get("networks")).toBe("solana");

    const sol = walletBalances.data.attributes.balances[0]!;
    expect(summary.holdings[0]).toMatchObject({
      token: "SOL",
      amount: formatTokenAmount(Number(sol.balance), "SOL"),
      change24h: "-6.5%",
    });
    expect(summary.holdings).toHaveLength(TOP_HOLDINGS);
    // The fixture lists 8 of 3145 holdings: the API total covers all of them.
    const total = Number(walletBalances.data.attributes.total_value_usd);
    expect(summary.totalUsd).toBe("$1.7b");
    expect(summary.totalNgn).toBe(formatNairaCompact(total * RATE));
    expect(summary.otherSmallTokens?.count).toBe(3145 - TOP_HOLDINGS);
    expect(summary.oneDollarInNaira).toBe(formatNaira(RATE));
    expect(sources.map((s) => s.endpoint)).toEqual([
      "/onchain/wallets/{address}/balances",
      "/exchange_rates",
    ]);
  });

  it("falls back to balance_raw when balance is null", async () => {
    const body = structuredClone(walletBalances);
    const first = body.data.attributes.balances[0] as Record<string, unknown>;
    first.balance = null;
    fakeApis({ walletBody: body });
    const { summary } = await fetchPortfolio(WALLET, { cg: cg() });
    expect(summary.holdings[0]!.amount).toBe(formatTokenAmount(9300003.432457004, "SOL"));
  });

  it("an empty wallet comes back empty", async () => {
    fakeApis({
      walletBody: {
        data: {
          id: WALLET,
          type: "wallet_balance",
          attributes: { total_value_usd: "0.0", total_holdings: 0, balances: [] },
        },
      },
    });
    const { summary } = await fetchPortfolio(WALLET, { cg: cg() });
    expect(summary).toMatchObject({ isEmpty: true, holdings: [], otherSmallTokens: null });
  });

  it("falls back to Helius balances priced by CoinGecko when the wallet endpoint fails", async () => {
    const urls = fakeApis({ walletDown: true });
    const { summary, sources } = await fetchPortfolio(WALLET, { cg: cg(), helius: helius() });
    expect(urls.some((u) => u.host.includes("helius"))).toBe(true);
    // Only SOL has a price in the fixtures; the other tokens are left out.
    const solPrice = Number(
      onchainTokenPrice.data.attributes.token_prices[
        SOL_MINT as keyof typeof onchainTokenPrice.data.attributes.token_prices
      ],
    );
    const solUsd = (dasAssets.result.nativeBalance.lamports / 1e9) * solPrice;
    expect(summary.holdings.map((x) => x.token)).toEqual(["SOL"]);
    expect(summary.totalUsd).toBe(`$${Math.round(solUsd / 1e6)}m`);
    expect(sources.map((s) => s.endpoint)).toContain(
      "/onchain/simple/networks/solana/token_price/{addresses}",
    );
  });

  it("without Helius, a CoinGecko failure is an error", async () => {
    fakeApis({ walletDown: true });
    await expect(fetchPortfolio(WALLET, { cg: cg() })).rejects.toThrow();
  });
});

describe("get_wallet_portfolio and save_wallet tools", () => {
  it("uses the linked wallet when none is given", async () => {
    fakeApis();
    const r = await runTool(
      "get_wallet_portfolio",
      { wallet: null },
      {
        cg: cg(),
        linkedWallet: WALLET,
      },
    );
    expect(r.ok).toBe(true);
    expect(r.data).toMatchObject({ wallet: "9WzD…AWWM", isEmpty: false });
    expect(r.sources.length).toBe(2);
  });

  it("asks for an address when no wallet is linked", async () => {
    const r = await runTool("get_wallet_portfolio", { wallet: null }, { cg: cg() });
    expect(r).toMatchObject({ ok: false, error: "no_wallet" });
  });

  it("says when a wallet is empty", async () => {
    fakeApis({
      walletBody: {
        data: { attributes: { total_value_usd: "0.0", total_holdings: 0, balances: [] } },
      },
    });
    const r = await runTool("get_wallet_portfolio", { wallet: WALLET }, { cg: cg() });
    expect(r.data).toMatchObject({ isEmpty: true, message: expect.stringContaining("empty") });
  });

  it("save_wallet saves a wallet, refuses token addresses and bad input", async () => {
    const saved: string[] = [];
    const ctx = {
      cg: cg(),
      helius: helius(),
      linkedWallet: null as string | null,
      saveWallet: async (a: string) => (saved.push(a), "saved" as const),
    };
    const kinds: Record<string, unknown> = {
      [WALLET]: { owner: "11111111111111111111111111111111", lamports: 1, data: ["", "base64"] },
      DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263: {
        owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
        lamports: 1,
        data: { parsed: { type: "mint", info: {} } },
      },
    };
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      const { params } = JSON.parse(String(init?.body)) as { params: [string] };
      return json(200, { jsonrpc: "2.0", id: 1, result: { value: kinds[params[0]] ?? null } });
    });

    const bad = await runTool("save_wallet", { address: "not-an-address" }, ctx);
    expect(bad).toMatchObject({ ok: false, error: "bad_input" });

    const mint = await runTool(
      "save_wallet",
      { address: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263" },
      ctx,
    );
    expect(mint).toMatchObject({ ok: false, error: "not_a_wallet" });
    expect(saved).toEqual([]);

    const ok = await runTool("save_wallet", { address: WALLET }, ctx);
    expect(ok).toMatchObject({ ok: true, data: { wallet: "9WzD…AWWM", status: "saved" } });
    expect(saved).toEqual([WALLET]);
    // The same turn can now read the wallet it just linked.
    expect(ctx.linkedWallet).toBe(WALLET);
  });
});

describe("formatTokenAmount", () => {
  it("formats small, normal and huge amounts", () => {
    expect(formatTokenAmount(0.002817389, "SOL")).toBe("0.002817 SOL");
    expect(formatTokenAmount(1.25, "SOL")).toBe("1.25 SOL");
    expect(formatTokenAmount(12345.678, "USDC")).toBe("12,346 USDC");
    expect(formatTokenAmount(3_400_000, "BONK")).toBe("3.4m BONK");
    expect(formatTokenAmount(13_000_000_000.5, "PUMP")).toBe("13b PUMP");
    expect(formatTokenAmount(0)).toBe("0");
    expect(formatUsd(0.19)).toBe("$0.19");
  });
});
