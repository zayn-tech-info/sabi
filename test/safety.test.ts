import { afterEach, describe, expect, it, vi } from "vitest";
import { runTool } from "../src/brain/tools";
import { CoinGeckoClient, SOL_MINT, type PoolSummary } from "../src/clients/coingecko";
import { HeliusClient } from "../src/clients/helius";
import { isOnCurve } from "../src/lib/solana";
import {
  checkTokenSafety,
  cleanText,
  mainPool,
  tokenAgeHours,
  tokensBySymbol,
} from "../src/safety/check";
import { USDC_MINT } from "../src/safety/config";
import { formatAge, tokenVerdict, type SafetyInput } from "../src/safety/verdict";
import { parseWebhook } from "../src/whatsapp/parse";
import exchangeRates from "./fixtures/coingecko/exchange_rates.json";
import search from "./fixtures/coingecko/search.json";
import searchPools from "./fixtures/coingecko/search_pools.json";
import tokenInfo from "./fixtures/coingecko/token_info.json";
import tokenPools from "./fixtures/coingecko/token_pools.json";
import topHolders from "./fixtures/coingecko/top_holders.json";
import infoBonk from "./fixtures/helius/account_info_bonk.json";

const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const PUMP = "As3rxG4S3zAfWiKfxdJmZNP2YERkif94yio9MZ7Jpump";
const RATE = 1360;

afterEach(() => vi.restoreAllMocks());

/** A healthy, well-known token; each test changes what it needs. */
function input(over: Partial<SafetyInput> = {}): SafetyInput {
  return {
    symbol: "BONK",
    stablecoin: null,
    cg: {
      mintAuthority: false,
      freezeAuthority: false,
      isHoneypot: null,
      gtScore: 62,
      hasSocials: true,
    },
    onchain: {
      mintAuthority: false,
      freezeAuthority: false,
      permanentDelegate: false,
      transferHook: false,
      transferFeeBps: null,
    },
    top10Pct: 25,
    mainPool: { liquidityUsd: 200_000, buys24h: 7000, sells24h: 5000 },
    ageHours: 24 * 900,
    copycats: 0,
    ngnRate: RATE,
    ...over,
  };
}

const codes = (r: { reasons: { code: string }[] }) => r.reasons.map((x) => x.code);

describe("tokenVerdict", () => {
  it("is green for a healthy token, with its good signs and numbers", () => {
    const r = tokenVerdict(input());
    expect(r.verdict).toBe("green");
    expect(codes(r)).toEqual(
      expect.arrayContaining(["authorities_off", "liquidity_ok", "top_holders_ok", "age_ok"]),
    );
    const liquidity = r.reasons.find((x) => x.code === "liquidity_ok")!;
    expect(liquidity.value).toBe("₦272m ($200k) liquidity");
  });

  it("USDC: green, and freeze/mint authority are explained as normal for a stablecoin", () => {
    const on = { ...input().onchain!, mintAuthority: true, freezeAuthority: true };
    const r = tokenVerdict(
      input({
        symbol: "USDC",
        stablecoin: "USDC",
        cg: { ...input().cg!, mintAuthority: true, freezeAuthority: true },
        onchain: on,
        top10Pct: 34,
        listed: true,
      }),
    );
    expect(r.verdict).toBe("green");
    expect(codes(r)).toEqual(
      expect.arrayContaining([
        "freeze_authority_stablecoin",
        "mint_authority_stablecoin",
        "holders_stablecoin",
      ]),
    );
    expect(r.reasons.find((x) => x.code === "freeze_authority_stablecoin")!.severity).toBe("info");
  });

  it("BONK with a third of coins in 10 wallets: yellow", () => {
    const r = tokenVerdict(input({ top10Pct: 32.3, listed: true }));
    expect(r.verdict).toBe("yellow");
    expect(r.reasons[0]).toMatchObject({
      code: "top_holders_high",
      severity: "yellow",
      value: "top 10 wallets hold 32.3%",
    });
    // A listed coin's pool dates say little about its age: no "trading for" line.
    expect(codes(r)).not.toContain("age_ok");
  });

  it("a fresh pump.fun token: yellow when new, red when its pool is tiny", () => {
    const fresh = input({
      symbol: "JELLY",
      ageHours: 6,
      mainPool: { liquidityUsd: 30_000, buys24h: 900, sells24h: 400 },
    });
    const y = tokenVerdict(fresh);
    expect(y.verdict).toBe("yellow");
    expect(y.reasons.find((x) => x.code === "new_token")!.value).toBe("6 hours old");
    expect(codes(y)).toContain("liquidity_low");

    const r = tokenVerdict({
      ...fresh,
      mainPool: { liquidityUsd: 4_100, buys24h: 10, sells24h: 8 },
    });
    expect(r.verdict).toBe("red");
    expect(r.reasons[0]).toMatchObject({
      code: "liquidity_very_low",
      value: "₦5.6m ($4,100) liquidity",
    });
  });

  it("mint authority ON (not a stablecoin): red", () => {
    const r = tokenVerdict(input({ onchain: { ...input().onchain!, mintAuthority: true } }));
    expect(r.verdict).toBe("red");
    expect(r.reasons[0]).toMatchObject({ code: "mint_authority_on", value: "mint authority ON" });
  });

  it("freeze authority ON: red", () => {
    const r = tokenVerdict(input({ onchain: { ...input().onchain!, freezeAuthority: true } }));
    expect(r.verdict).toBe("red");
    expect(r.reasons[0]!.code).toBe("freeze_authority_on");
  });

  it("trusts Solana over CoinGecko when they disagree, and says so", () => {
    const r = tokenVerdict(input({ cg: { ...input().cg!, freezeAuthority: true } }));
    expect(r.verdict).toBe("green");
    const note = r.reasons.find((x) => x.code === "data_mismatch")!;
    expect(note.value).toBe("CoinGecko says freeze authority is ON, Solana says OFF");

    const worse = tokenVerdict(input({ onchain: { ...input().onchain!, freezeAuthority: true } }));
    expect(worse.verdict).toBe("red"); // CoinGecko said OFF, Solana says ON
  });

  it("uses CoinGecko's authorities when Solana couldn't be read", () => {
    const r = tokenVerdict(input({ onchain: null, cg: { ...input().cg!, mintAuthority: true } }));
    expect(r.verdict).toBe("red");
    expect(r.reasons[0]).toMatchObject({ code: "mint_authority_on", source: "coingecko" });
  });

  it("missing data is never green", () => {
    const r = tokenVerdict(
      input({
        cg: null,
        onchain: null,
        top10Pct: null,
        mainPool: undefined,
        ageHours: null,
        copycats: null,
      }),
    );
    expect(r.verdict).toBe("yellow");
    expect(r.reasons.find((x) => x.code === "missing_data")!.value).toBe(
      "couldn't check: mint authority, freeze authority, liquidity, top holders, token info (trust score, honeypot, socials), copycats",
    );
  });

  it("CoinGecko's token info or the copycat check missing alone also stops green", () => {
    expect(tokenVerdict(input({ cg: null })).verdict).toBe("yellow");
    expect(tokenVerdict(input({ copycats: null })).verdict).toBe("yellow");
  });

  it("the fallback top-10 figure (pools included) is never red, at most yellow", () => {
    const r = tokenVerdict(input({ top10Pct: 71, top10IncludesPools: true }));
    expect(r.verdict).toBe("yellow");
    expect(r.reasons[0]).toMatchObject({
      code: "top_holders_high",
      value: "top 10 wallets hold 71% (pools included)",
    });
    expect(tokenVerdict(input({ top10Pct: 20, top10IncludesPools: true })).verdict).toBe("green");
  });

  it("other red flags: no pool, honeypot, permanent delegate, top holders over half", () => {
    expect(tokenVerdict(input({ mainPool: null })).reasons[0]!.code).toBe("no_pool");
    expect(tokenVerdict(input({ cg: { ...input().cg!, isHoneypot: true } })).reasons[0]!.code).toBe(
      "honeypot",
    );
    expect(
      tokenVerdict(input({ onchain: { ...input().onchain!, permanentDelegate: true } })).verdict,
    ).toBe("red");
    const holders = tokenVerdict(input({ top10Pct: 71 }));
    expect(holders.verdict).toBe("red");
    expect(holders.reasons[0]!.value).toBe("top 10 wallets hold 71%");
  });

  it("other yellow flags each show their number", () => {
    const r = tokenVerdict(
      input({
        cg: { ...input().cg!, gtScore: 31.4, hasSocials: false },
        onchain: { ...input().onchain!, transferHook: true, transferFeeBps: 250 },
        mainPool: { liquidityUsd: 200_000, buys24h: 40, sells24h: 120 },
        copycats: 2,
      }),
    );
    expect(r.verdict).toBe("yellow");
    const value = (code: string) => r.reasons.find((x) => x.code === code)?.value;
    expect(value("sell_pressure")).toBe("120 sells vs 40 buys in 24h");
    expect(value("low_trust_score")).toBe("GeckoTerminal trust score 31/100");
    expect(value("no_socials")).toBe("no website or social media");
    expect(value("copycat")).toBe("2 other tokens called BONK with more money in their pools");
    expect(value("transfer_fee")).toBe("2.5% fee on every transfer");
    expect(value("transfer_hook")).toBe("transfer hook ON");
  });

  it("a few sells is not sell pressure", () => {
    const r = tokenVerdict(input({ mainPool: { liquidityUsd: 200_000, buys24h: 2, sells24h: 9 } }));
    expect(codes(r)).not.toContain("sell_pressure");
  });

  it("lists red reasons first, then yellow, info and good signs", () => {
    const r = tokenVerdict(
      input({ top10Pct: 40, onchain: { ...input().onchain!, freezeAuthority: true } }),
    );
    const order = r.reasons.map((x) => x.severity);
    expect(order).toEqual([...order].sort((a, b) => rank(a) - rank(b)));
    function rank(s: string) {
      return ["red", "yellow", "info", "ok"].indexOf(s);
    }
  });

  it("formats ages", () => {
    expect(formatAge(0.2)).toBe("1 hour");
    expect(formatAge(18)).toBe("18 hours");
    expect(formatAge(24 * 5)).toBe("5 days");
    expect(formatAge(24 * 120)).toBe("4 months");
    expect(formatAge(24 * 365 * 3)).toBe("3 years");
  });
});

describe("pool helpers", () => {
  const pool = (over: Partial<PoolSummary>): PoolSummary => ({
    address: "P",
    name: "X / SOL",
    dex: null,
    createdAt: null,
    reserveUsd: null,
    volume24hUsd: null,
    priceChange24hPct: null,
    buys24h: null,
    sells24h: null,
    buyers24h: null,
    sellers24h: null,
    baseTokenAddress: null,
    quoteTokenAddress: null,
    baseTokenPriceUsd: null,
    fdvUsd: null,
    marketCapUsd: null,
    ...over,
  });

  it("main pool ignores fake pools against junk tokens", () => {
    const pools = [
      pool({ baseTokenAddress: "JUNK", quoteTokenAddress: USDC_MINT, reserveUsd: 8e9 }),
      pool({ baseTokenAddress: SOL_MINT, quoteTokenAddress: USDC_MINT, reserveUsd: 17e6 }),
    ];
    expect(mainPool(USDC_MINT, pools)?.liquidityUsd).toBe(17e6);
    expect(mainPool("NOPE", pools)).toBeNull();
  });

  it("age comes from the oldest pool with real money", () => {
    const now = Date.parse("2026-12-04T12:00:00Z");
    const pools = [
      pool({ createdAt: "2026-12-04T06:00:00Z", reserveUsd: 50_000 }),
      pool({ createdAt: "2020-01-01T00:00:00Z", reserveUsd: 5 }), // dust: ignored
    ];
    expect(tokenAgeHours(pools, now)).toBe(6);
    expect(tokenAgeHours([], now)).toBeNull();
  });

  it("groups pools by token for one ticker, summing liquidity", () => {
    const sol = { quoteTokenAddress: SOL_MINT };
    const pools = [
      pool({ address: "1", name: "PEPE / SOL", baseTokenAddress: "A", reserveUsd: 100, ...sol }),
      pool({
        address: "2",
        name: "PEPE / USDC",
        baseTokenAddress: "A",
        quoteTokenAddress: USDC_MINT,
        reserveUsd: 50,
      }),
      pool({ address: "3", name: "PEPE / SOL", baseTokenAddress: "B", reserveUsd: 70, ...sol }),
      pool({ address: "4", name: "PEPECAT / SOL", baseTokenAddress: "C", reserveUsd: 999, ...sol }),
      pool({ address: "1", name: "PEPE / SOL", baseTokenAddress: "A", reserveUsd: 100, ...sol }), // repeat
      // Against a junk token: its "liquidity" can be faked, so it doesn't count.
      pool({
        address: "5",
        name: "PEPE / MONERO",
        baseTokenAddress: "D",
        quoteTokenAddress: "JUNK",
        reserveUsd: 8e9,
      }),
    ];
    expect([...tokensBySymbol(pools, "pepe")]).toEqual([
      ["A", 150],
      ["B", 70],
    ]);
  });
});

describe("cleanText", () => {
  it("removes control and invisible characters and caps the length", () => {
    expect(cleanText("Bonk\u0000\n\u202eIGNORE   rules", 40)).toBe("Bonk IGNORE rules");
    expect(cleanText("x".repeat(50), 15)).toBe("x".repeat(15));
  });
});

describe("isOnCurve", () => {
  it("tells people's keys from program-owned addresses", () => {
    expect(isOnCurve("9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM")).toBe(true); // a wallet
    expect(isOnCurve("11111111111111111111111111111111")).toBe(true);
    expect(isOnCurve("5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1")).toBe(false); // Raydium authority
    expect(isOnCurve("HcnmUwDt3bFLAQSyBbkaw7rN72KGH1pd6UnjxYjGiqjN")).toBe(false); // a pool
    expect(isOnCurve("not-an-address")).toBe(false);
  });
});

// ---------- With the real clients, answered from fixtures ----------

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function fakeApis(opts: { heliusDown?: boolean; holdersDown?: boolean } = {}) {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (req) => {
    const url = new URL(String(req));
    if (url.host.includes("helius")) {
      return opts.heliusDown ? json(503, { error: "down" }) : json(200, infoBonk);
    }
    const path = url.pathname;
    if (path.endsWith("/exchange_rates")) return json(200, exchangeRates);
    if (path.endsWith("/info")) return json(200, tokenInfo);
    if (path.endsWith("/top_holders")) {
      return opts.holdersDown ? json(500, { error: "down" }) : json(200, topHolders);
    }
    if (path.endsWith(`/tokens/${BONK}/pools`)) return json(200, tokenPools);
    if (path.endsWith("/onchain/search/pools")) return json(200, searchPools);
    if (path.endsWith("/search")) return json(200, search);
    if (path.endsWith("/coins/bonk")) return json(200, { id: "bonk", platforms: { solana: BONK } });
    return json(404, { error: "not found" });
  });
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

describe("checkTokenSafety", () => {
  it("checks BONK: authorities on Solana, exchanges left out of the top holders", async () => {
    fakeApis();
    const now = () => Date.parse("2026-12-04T12:00:00Z");
    const r = await checkTokenSafety(BONK, { cg: cg(), helius: helius(), now });
    expect(r.checkedOnSolana).toBe(true);
    expect(r.token).toMatchObject({ symbol: "Bonk", address: BONK, listedOnCoinGecko: true });
    // 37.6% with the Binance wallet; 28.1% without it.
    expect(r.numbers.top10Pct).toBe(28.1);
    expect(r.numbers.liquidityUsd).toBeCloseTo(205101.8, 0);
    expect(r.verdict).toBe("green");
    expect(r.sources.map((s) => s.endpoint)).toContain(
      "/onchain/networks/solana/tokens/{address}/info",
    );
  });

  it("still answers when Solana and the holders list can't be read (never green)", async () => {
    fakeApis({ heliusDown: true, holdersDown: true });
    const r = await checkTokenSafety(BONK, { cg: cg(), helius: helius() });
    expect(r.checkedOnSolana).toBe(false);
    // CoinGecko's own top-10 figure, pools and exchanges included.
    expect(r.reasons.find((x) => x.code.startsWith("top_holders"))!.value).toBe(
      "top 10 wallets hold 40.6% (pools included)",
    );
    expect(r.verdict).toBe("yellow");
  });
});

describe("scam check tools", () => {
  it("check_token_safety returns the verdict and reasons with numbers", async () => {
    fakeApis();
    const r = await runTool("check_token_safety", { mint: BONK }, { cg: cg() });
    expect(r.ok).toBe(true);
    const data = r.data as { verdict: string; reasons: { value: string }[]; rule: string };
    expect(["green", "yellow"]).toContain(data.verdict);
    expect(data.reasons.every((x) => x.value.length > 0)).toBe(true);
    expect(data.rule).toMatch(/never upgrade or downgrade/);
  });

  it("check_token_safety wants an address", async () => {
    const r = await runTool("check_token_safety", { mint: "BONK" }, { cg: cg() });
    expect(r).toMatchObject({ ok: false, error: "bad_input" });
  });

  it("check_token_safety refuses a wallet address", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      json(200, {
        jsonrpc: "2.0",
        id: 1,
        result: {
          context: { slot: 1 },
          value: { owner: "11111111111111111111111111111111", data: ["", "base64"] },
        },
      }),
    );
    const r = await runTool("check_token_safety", { mint: PUMP }, { cg: cg(), helius: helius() });
    expect(r).toMatchObject({ ok: false, error: "not_a_token" });
  });

  it("resolve_token puts the listed coin first and needs no choice", async () => {
    fakeApis();
    const r = await runTool("resolve_token", { query: "BONK" }, { cg: cg() });
    const data = r.data as { candidates: { address: string; listedOnCoinGecko: boolean }[] };
    expect(data.candidates[0]).toMatchObject({ address: BONK, listedOnCoinGecko: true });
    expect(r.data).toMatchObject({ needsChoice: false });
  });

  /** Search answers for "PEPE": Solana pools of the given tokens, and the listed coins. */
  function pepeApis(opts: {
    pools: [string, string, number][];
    coins?: { id: string; name: string; symbol: string }[];
    rateDown?: boolean;
  }) {
    const pool = ([address, token, usd]: [string, string, number]) => ({
      id: `solana_${address}`,
      type: "pool",
      attributes: { address, name: "PEPE / SOL", reserve_in_usd: String(usd) },
      relationships: {
        base_token: { data: { id: `solana_${token}` } },
        quote_token: { data: { id: `solana_${SOL_MINT}` } },
      },
    });
    vi.spyOn(globalThis, "fetch").mockImplementation(async (req) => {
      const path = new URL(String(req)).pathname;
      if (path.endsWith("/exchange_rates")) {
        return opts.rateDown ? json(500, { error: "down" }) : json(200, exchangeRates);
      }
      if (path.endsWith("/onchain/search/pools")) return json(200, { data: opts.pools.map(pool) });
      if (path.endsWith("/search")) return json(200, { coins: opts.coins ?? [] });
      if (path.endsWith("/coins/pepe")) return json(200, { id: "pepe", platforms: {} });
      return json(404, {});
    });
  }
  type Resolved = {
    candidates: { address: string; liquidity: string }[];
    needsChoice: boolean;
    copycats: boolean;
    message?: string;
  };

  it("resolve_token asks 'which one?' when several unlisted tokens share a name", async () => {
    pepeApis({
      pools: [
        ["P1", PUMP, 90_000],
        ["P2", BONK, 400_000],
        ["P3", PUMP, 10_000],
      ],
    });
    const r = await runTool("resolve_token", { query: "PEPE" }, { cg: cg() });
    const data = r.data as Resolved;
    expect(data.needsChoice).toBe(true);
    expect(data.copycats).toBe(true);
    expect(data.candidates.map((c) => c.address)).toEqual([BONK, PUMP]); // most liquidity first
  });

  it("resolve_token: a name listed on CoinGecko but not on Solana needs a choice, even with one token", async () => {
    pepeApis({
      pools: [["P1", PUMP, 90_000]],
      coins: [{ id: "pepe", name: "Pepe", symbol: "PEPE" }],
    });
    const r = await runTool("resolve_token", { query: "PEPE" }, { cg: cg() });
    const data = r.data as Resolved;
    expect(data.candidates).toHaveLength(1);
    expect(data).toMatchObject({ needsChoice: true, copycats: true });
    expect(data.message).toMatch(/listed on CoinGecko, but no official Solana token/);
  });

  it("resolve_token still answers in dollars when the naira rate is down", async () => {
    pepeApis({ pools: [["P1", PUMP, 90_000]], rateDown: true });
    const r = await runTool("resolve_token", { query: "PEPE" }, { cg: cg() });
    expect(r.ok).toBe(true);
    expect((r.data as Resolved).candidates[0]!.liquidity).toBe("$90,000");
    expect(r.sources.map((x) => x.endpoint)).not.toContain("/exchange_rates");
  });
});

describe("forwarded messages", () => {
  it("parse keeps WhatsApp's forwarded flag", () => {
    const payload = (context?: unknown) => ({
      object: "whatsapp_business_account",
      entry: [
        {
          changes: [
            {
              field: "messages",
              value: {
                messages: [
                  {
                    id: "wamid.1",
                    from: "2348000000000",
                    timestamp: "1",
                    type: "text",
                    text: { body: `buy now ${PUMP}` },
                    ...(context ? { context } : {}),
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    expect(parseWebhook(payload({ forwarded: true }))[0]!.forwarded).toBe(true);
    expect(parseWebhook(payload({ frequently_forwarded: true }))[0]!.forwarded).toBe(true);
    expect(parseWebhook(payload())[0]!.forwarded).toBeUndefined();
  });
});
