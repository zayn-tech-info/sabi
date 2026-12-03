// Live smoke test for the CoinGecko client: calls every method with real Solana tokens and checks the
// answers make sense. With --save-fixtures it also saves trimmed responses to test/fixtures/coingecko/
// for the unit tests (no keys: the key is only ever sent in a request header).
//
//   COINGECKO_API_KEY=... npm run smoke:coingecko -- --save-fixtures
//   In the cloud dev session the proxy adds the key, and Node's fetch must be told to use the proxy:
//   NODE_USE_ENV_PROXY=1 COINGECKO_API_KEY=proxy-injected npm run smoke:coingecko
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { CoinGeckoClient, SOL_MINT } from "../src/clients/coingecko";

const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const BONK_USDC_POOL_FALLBACK = "31p1hptjhFo6ZD8oBqkfutNXQKGGPyi7YcEAfsyKW777";
// A big public wallet (a top BONK holder), used only to check the wallet endpoints work for Solana.
const PUBLIC_WALLET = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";

const apiKey = process.env.COINGECKO_API_KEY;
if (!apiKey) {
  console.error("Set COINGECKO_API_KEY (use 'proxy-injected' in the cloud dev session).");
  process.exit(1);
}
const save = process.argv.includes("--save-fixtures");
const FIXTURES = join(fileURLToPath(import.meta.url), "../../test/fixtures/coingecko");

const raw = new Map<string, unknown>();
let lastUrl = "";
const cg = new CoinGeckoClient({
  apiKey,
  cache: null,
  memory: false,
  onResponse: (_endpoint, url, body) => {
    lastUrl = url;
    raw.set(url, body);
  },
});

let failures = 0;
function check(name: string, ok: boolean, detail: string): void {
  console.log(`${ok ? "✅" : "❌"} ${name.padEnd(22)} ${detail}`);
  if (!ok) failures++;
}

async function step<T>(name: string, fn: () => Promise<T>, fixture?: string): Promise<T | null> {
  try {
    const result = await fn();
    if (save && fixture) writeFixture(fixture, raw.get(lastUrl));
    return result;
  } catch (err) {
    check(name, false, err instanceof Error ? `${err.name}: ${err.message}` : String(err));
    return null;
  }
}

/** Keeps fixtures small: long lists are cut to a few items. */
function trim(value: unknown, depth = 0): unknown {
  if (Array.isArray(value)) {
    return value.slice(0, depth === 0 ? 5 : 8).map((v) => trim(v, depth + 1));
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (k === "description") out[k] = typeof v === "string" ? v.slice(0, 120) : v;
      else if (k === "rates" && v && typeof v === "object") {
        const r = v as Record<string, unknown>;
        out[k] = { btc: r.btc, usd: r.usd, ngn: r.ngn, eur: r.eur };
      } else out[k] = trim(v, depth + 1);
    }
    return out;
  }
  return value;
}

function writeFixture(name: string, body: unknown): void {
  mkdirSync(FIXTURES, { recursive: true });
  const text = JSON.stringify(trim(body), null, 2) + "\n";
  if (apiKey && apiKey !== "proxy-injected" && text.includes(apiKey)) {
    throw new Error("API key found in fixture: not saving");
  }
  writeFileSync(join(FIXTURES, `${name}.json`), text);
}

const usd = (n: number | null | undefined) => `$${Math.round(n ?? 0).toLocaleString("en-US")}`;

const rate = await step("NGN rate", () => cg.getNgnRate(), "exchange_rates");
if (rate)
  check("NGN rate", rate.data > 100 && rate.data < 100_000, `$1 = ₦${rate.data.toFixed(2)}`);

const simple = await step(
  "simple prices",
  () => cg.getSimplePrices(["solana", "usd-coin", "bonk"]),
  "simple_price",
);
if (simple) {
  const sol = simple.data.solana?.ngn?.price ?? 0;
  const usdc = simple.data["usd-coin"]?.usd?.price ?? 0;
  check("simple prices", sol > 0 && usdc > 0.9, `SOL = ₦${sol}, USDC = $${usdc}`);
}

const prices = await step(
  "onchain prices",
  () => cg.getOnchainPrices([SOL_MINT, USDC, BONK]),
  "onchain_token_price",
);
if (prices) {
  const n = Object.keys(prices.data).length;
  check("onchain prices", n === 3, `${n}/3 tokens, BONK $${prices.data[BONK]?.priceUsd}`);
}

const token = await step("onchain token", () => cg.getOnchainToken(BONK), "onchain_token");
if (token) {
  const t = token.data;
  check(
    "onchain token",
    (t.priceUsd ?? 0) > 0 && t.topPools.length > 0,
    `${t.symbol} FDV ${usd(t.fdvUsd)}, ${t.topPools.length} top pools`,
  );
}

const info = await step("token info", () => cg.getTokenInfo(BONK), "token_info");
if (info) {
  const i = info.data;
  check(
    "token info",
    i.mintAuthority === false && (i.holders.count ?? 0) > 0,
    `mint=${i.mintAuthority} freeze=${i.freezeAuthority} honeypot=${i.isHoneypot} ` +
      `GT score=${i.gtScore?.toFixed(1)} holders=${i.holders.count} top10=${i.holders.top10Pct}%`,
  );
}

const usdcInfo = await step("token info (USDC)", () => cg.getTokenInfo(USDC), "token_info_usdc");
if (usdcInfo) {
  check(
    "token info (USDC)",
    usdcInfo.data.freezeAuthority === true,
    `freeze=${usdcInfo.data.freezeAuthority} (normal for stablecoins)`,
  );
}

const holders = await step("top holders", () => cg.getTopHolders(BONK, 40), "top_holders");
if (holders) {
  const h = holders.data.holders;
  check("top holders", h.length > 10, `${h.length} holders, #1 holds ${h[0]?.percentage}%`);
}

const chart = await step("holders chart", () => cg.getHoldersChart(BONK), "holders_chart");
if (chart) check("holders chart", chart.data.length > 1, `${chart.data.length} points`);

const pools = await step("token pools", () => cg.getTokenPools(BONK), "token_pools");
if (pools) {
  const p = pools.data[0];
  check(
    "token pools",
    pools.data.length > 0,
    `${pools.data.length} pools, top: ${p?.name} ${usd(p?.reserveUsd)} liquidity`,
  );
}

const pool = pools?.data[0]?.address ?? BONK_USDC_POOL_FALLBACK;
const trades = await step("pool trades", () => cg.getPoolTrades(pool, 20), "pool_trades");
if (trades) {
  const sells = trades.data.filter((t) => t.kind === "sell").length;
  check("pool trades", trades.data.length > 0, `${trades.data.length} trades, ${sells} sells`);
}

// searchTokens makes two calls at once, so save each fixture by its URL.
const search = await step("search", () => cg.searchTokens("bonk"));
if (search) {
  check(
    "search",
    search.data.coins.some((c) => c.id === "bonk"),
    `${search.data.coins.length} coins, ${search.data.pools.length} Solana pools`,
  );
  if (save) {
    const byPath = (p: string) => [...raw.entries()].find(([u]) => new URL(u).pathname.endsWith(p));
    writeFixture("search", byPath("/search")?.[1]);
    writeFixture("search_pools", byPath("/onchain/search/pools")?.[1]);
  }
}

const trending = await step("trending pools", () => cg.getTrendingPools(), "trending_pools");
const pump = trending?.data.find((p) => p.baseTokenAddress?.endsWith("pump"))?.baseTokenAddress;
if (trending) {
  check(
    "trending pools",
    trending.data.length > 0,
    `${trending.data.length} pools; fresh pump.fun token: ${pump ?? "none trending"}`,
  );
}

if (pump) {
  const pInfo = await step("pump.fun token info", () => cg.getTokenInfo(pump), "token_info_pump");
  const pToken = await step("pump.fun token", () => cg.getOnchainToken(pump));
  if (pInfo && pToken) {
    const i = pInfo.data;
    check(
      "pump.fun token",
      pToken.data.priceUsd !== null,
      `${i.symbol}: $${pToken.data.priceUsd}, mint=${i.mintAuthority} freeze=${i.freezeAuthority} ` +
        `top10=${i.holders.top10Pct}% GT score=${i.gtScore?.toFixed(1)}`,
    );
  }
}

const balances = await step(
  "wallet balances",
  () => cg.getWalletBalances(PUBLIC_WALLET),
  "wallet_balances",
);
if (balances) {
  const h = balances.data.holdings;
  check(
    "wallet balances",
    h.length > 0 && h.some((x) => x.isNative && x.mint === SOL_MINT),
    `${h.length} holdings, native SOL included (Solana supported)`,
  );
}

const pnl = await step("wallet PnL", () => cg.getWalletPnl(PUBLIC_WALLET), "wallet_pnl");
if (pnl) {
  check("wallet PnL", pnl.data.tokenCount >= 0, `${pnl.data.tokenCount} traded tokens (works)`);
}

console.log(failures ? `\n${failures} check(s) failed` : "\nAll CoinGecko checks passed");
if (save) console.log("Fixtures saved to test/fixtures/coingecko/");
process.exit(failures ? 1 : 0);
