// Scam check settings (SABI_PLAN.md Section 5.6). Tune the thresholds here, not in the rules.
import { SOL_MINT } from "../clients/coingecko";

export const THRESHOLDS = {
  /** Main pool liquidity below this (USD) is red: very hard to sell. */
  liquidityRedUsd: 10_000,
  /** Below this (USD) is yellow. */
  liquidityYellowUsd: 50_000,
  /** Top 10 holders (not counting pools and exchanges) above this share (%) is red. */
  top10RedPct: 50,
  top10YellowPct: 30,
  /** A token whose oldest pool is younger than this (hours) is yellow. */
  newTokenHours: 72,
  /** 24h sells at least this many times the buys is yellow... */
  sellPressureRatio: 2,
  /** ...when there were at least this many sells (a handful of trades says nothing). */
  sellPressureMinSells: 50,
  /** GeckoTerminal trust score (0-100) below this is yellow. */
  lowGtScore: 50,
  /** Pools with less than this (USD) are ignored when working out the token's age. */
  agePoolMinUsd: 1_000,
} as const;

export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const USDT_MINT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";

/** Stablecoins whose issuer can freeze or mint by design (regulated companies, not scammers). */
export const STABLECOINS: Record<string, string> = {
  [USDC_MINT]: "USDC",
  [USDT_MINT]: "USDT",
  "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo": "PYUSD",
  HzwqbKZw8HxMN6bF2yFZNrht3c2iXXzpKcFu7uBEDKtr: "EURC",
};

/** A token's "main pool" is its biggest pool against one of these (fake pools pair junk with junk). */
export const REFERENCE_MINTS = new Set([SOL_MINT, USDC_MINT, USDT_MINT]);

/**
 * Big exchange wallets (best effort, public addresses). Coins held there belong to many customers, so
 * they don't count as "a few wallets own everything".
 */
export const EXCHANGE_WALLETS: Record<string, string> = {
  "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM": "Binance",
  "5tzFkiKscXHK5ZXCGbXZxdw7gTjjD1mBwuoFbhLdwq2x": "Binance",
  H8sMJSCQxfKiFTCfDR3DUMLPwcRbM61LGFJ8N4dK3WjS: "Coinbase",
  "2AQdpHJ2JpcEgPiATUXjQxA8QmafFegfQwSLWSprPicm": "Coinbase",
  "5VCwKtCXgCJ6kit5FybXjvriW3xELsFDhYrPSqtJNmcD": "OKX",
  AC5RDfQFmDS1deWZos921JfqscXdByf8BKHs5ACWjtW2: "Bybit",
  FWznbcNXWQuHTawe9RxvQ2LdCENssh12dsznf4RiouN5: "Kraken",
};

/** CoinGecko holder labels that mean a pool or an exchange, not a person. */
export const POOL_OR_EXCHANGE_LABEL =
  /\b(lp|pool|amm|vault|raydium|orca|meteora|pump\s?(fun|swap)|jupiter|binance|coinbase|okx|bybit|kraken|kucoin|gate|mexc|bitget|exchange)\b/i;
