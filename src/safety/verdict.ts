// Token scam verdict (SABI_PLAN.md Section 5.6): a pure function of the data, unit tested. Claude
// explains the verdict but never decides or changes it. Every reason carries the number behind it.
import { formatNairaCompact, formatUsdCompact } from "../lib/format";
import { THRESHOLDS as T } from "./config";

export type Verdict = "green" | "yellow" | "red";
/** "ok" reasons are good signs; "info" explains something that isn't a risk here. */
export type Severity = "red" | "yellow" | "ok" | "info";
export type ReasonSource = "solana" | "coingecko" | "geckoterminal";

export interface Reason {
  code: string;
  severity: Severity;
  /** The number or fact, formatted for people ("₦6.3m ($4,100)", "71%", "6 hours"). */
  value: string;
  /** What it means, in plain English (Claude puts it in the user's language). */
  meaning: string;
  source: ReasonSource;
}

export interface PoolFacts {
  liquidityUsd: number | null;
  buys24h: number | null;
  sells24h: number | null;
}

export interface SafetyInput {
  symbol: string;
  /** Listed on CoinGecko (a known coin; pool dates then say little about its real age). */
  listed?: boolean;
  /** Name of the stablecoin when this is a known one (USDC, USDT…), else null. */
  stablecoin: string | null;
  /** Mint/freeze authority from CoinGecko (null = unknown). */
  cg: {
    mintAuthority: boolean | null;
    freezeAuthority: boolean | null;
    isHoneypot: boolean | null;
    gtScore: number | null;
    hasSocials: boolean | null;
  } | null;
  /** Read from the token on Solana itself (null when the check failed). */
  onchain: {
    mintAuthority: boolean;
    freezeAuthority: boolean;
    permanentDelegate: boolean;
    transferHook: boolean;
    transferFeeBps: number | null;
  } | null;
  /** Share (%) held by the 10 biggest wallets that aren't pools or exchanges (null = unknown). */
  top10Pct: number | null;
  /** True when pools/exchanges could not be taken out of top10Pct. */
  top10IncludesPools?: boolean;
  /** Biggest pool against SOL/USDC/USDT. null = no pool found; undefined = pools not checked. */
  mainPool: PoolFacts | null | undefined;
  /** Age of the token's oldest real pool, in hours (null = unknown). */
  ageHours: number | null;
  /** How many other tokens use the same ticker and have more money in their pools. */
  copycats: number | null;
  /** Naira per dollar, to show money in both (null = dollars only). */
  ngnRate: number | null;
}

export interface VerdictResult {
  verdict: Verdict;
  reasons: Reason[];
}

const ORDER: Record<Severity, number> = { red: 0, yellow: 1, info: 2, ok: 3 };

export function tokenVerdict(input: SafetyInput): VerdictResult {
  const reasons: Reason[] = [];
  const add = (r: Reason) => reasons.push(r);
  const missing: string[] = [];
  const stable = input.stablecoin;

  // ----- Who controls the token (Solana is the truth; CoinGecko when Solana couldn't be read) -----
  const auth = (key: "mintAuthority" | "freezeAuthority") => {
    const onchain = input.onchain?.[key];
    const cg = input.cg?.[key] ?? null;
    if (onchain !== undefined) {
      if (cg !== null && cg !== onchain) {
        add({
          code: "data_mismatch",
          severity: "info",
          value: `CoinGecko says ${key === "mintAuthority" ? "mint" : "freeze"} authority is ${onOff(cg)}, Solana says ${onOff(onchain)}`,
          meaning: "The two sources disagree, so Sabi trusts the blockchain itself.",
          source: "solana",
        });
      }
      return { on: onchain, source: "solana" as const };
    }
    return { on: cg, source: "coingecko" as const };
  };
  const mint = auth("mintAuthority");
  const freeze = auth("freezeAuthority");

  if (freeze.on === true) {
    add(
      stable
        ? {
            code: "freeze_authority_stablecoin",
            severity: "info",
            value: "freeze authority ON",
            meaning: `${stable}'s issuer can freeze coins, for example stolen funds. This is normal for regulated stablecoins.`,
            source: freeze.source,
          }
        : {
            code: "freeze_authority_on",
            severity: "red",
            value: "freeze authority ON",
            meaning: "The creator can freeze your coins so you can't sell or send them.",
            source: freeze.source,
          },
    );
  }
  if (mint.on === true) {
    add(
      stable
        ? {
            code: "mint_authority_stablecoin",
            severity: "info",
            value: "mint authority ON",
            meaning: `${stable}'s issuer creates new coins when people deposit dollars. This is normal for stablecoins.`,
            source: mint.source,
          }
        : {
            code: "mint_authority_on",
            severity: "red",
            value: "mint authority ON",
            meaning:
              "The creator can still print more coins, which can make yours worth much less.",
            source: mint.source,
          },
    );
  }
  if (mint.on === false && freeze.on === false) {
    add({
      code: "authorities_off",
      severity: "ok",
      value: "mint and freeze authority OFF",
      meaning: "Nobody can print more of this coin or freeze your coins.",
      source: mint.source,
    });
  }
  if (mint.on === null) missing.push("mint authority");
  if (freeze.on === null) missing.push("freeze authority");

  if (input.cg?.isHoneypot === true) {
    add({
      code: "honeypot",
      severity: "red",
      value: "honeypot: yes",
      meaning: "Tests show you can buy this coin but not sell it.",
      source: "geckoterminal",
    });
  }

  const ext = input.onchain;
  if (ext?.permanentDelegate && !stable) {
    add({
      code: "permanent_delegate",
      severity: "red",
      value: "permanent delegate ON",
      meaning: "Someone can move or burn coins from any wallet, including yours.",
      source: "solana",
    });
  }
  if (ext?.transferHook) {
    add({
      code: "transfer_hook",
      severity: "yellow",
      value: "transfer hook ON",
      meaning: "Extra code runs on every transfer; it can be used to block selling.",
      source: "solana",
    });
  }
  if (ext?.transferFeeBps) {
    add({
      code: "transfer_fee",
      severity: "yellow",
      value: `${trimNum(ext.transferFeeBps / 100)}% fee on every transfer`,
      meaning: "Part of your coins is taken every time they move.",
      source: "solana",
    });
  }

  // ----- Can you sell? (liquidity of the main pool) -----
  if (input.mainPool === null) {
    add({
      code: "no_pool",
      severity: "red",
      value: "no trading pool with SOL, USDC or USDT",
      meaning: "There's no real market for this coin, so you may not be able to sell it.",
      source: "geckoterminal",
    });
  } else if (input.mainPool?.liquidityUsd != null) {
    const liq = input.mainPool.liquidityUsd;
    const value = money(liq, input.ngnRate);
    if (liq < T.liquidityRedUsd) {
      add({
        code: "liquidity_very_low",
        severity: "red",
        value: `${value} liquidity`,
        meaning: "Very little money in its main pool, so it can be hard to sell.",
        source: "geckoterminal",
      });
    } else if (liq < T.liquidityYellowUsd) {
      add({
        code: "liquidity_low",
        severity: "yellow",
        value: `${value} liquidity`,
        meaning: "Not much money in its main pool, so big sales move the price a lot.",
        source: "geckoterminal",
      });
    } else {
      add({
        code: "liquidity_ok",
        severity: "ok",
        value: `${value} liquidity`,
        meaning: "Enough money in its main pool to buy and sell normally.",
        source: "geckoterminal",
      });
    }
  } else {
    missing.push("liquidity");
  }

  // ----- Who owns it -----
  if (input.top10Pct != null) {
    const pct = input.top10Pct;
    const value = `top 10 wallets hold ${trimNum(pct)}%${input.top10IncludesPools ? " (pools included)" : ""}`;
    // With pools and exchanges counted in (fallback figure), the real share is lower: at most yellow.
    if (stable) {
      add({
        code: "holders_stablecoin",
        severity: "info",
        value,
        meaning: "For stablecoins the biggest holders are mostly exchanges and apps.",
        source: "geckoterminal",
      });
    } else if (pct > T.top10RedPct && !input.top10IncludesPools) {
      add({
        code: "top_holders_very_high",
        severity: "red",
        value,
        meaning: "A few wallets own most of the coins: they control the market for it.",
        source: "geckoterminal",
      });
    } else if (pct > T.top10YellowPct) {
      add({
        code: "top_holders_high",
        severity: "yellow",
        value,
        meaning: "A few wallets own a big share of the coins.",
        source: "geckoterminal",
      });
    } else {
      add({
        code: "top_holders_ok",
        severity: "ok",
        value,
        meaning: "Ownership is spread out.",
        source: "geckoterminal",
      });
    }
  } else {
    missing.push("top holders");
  }

  // ----- Age, trading, trust -----
  if (input.ageHours != null) {
    if (input.ageHours < T.newTokenHours) {
      add({
        code: "new_token",
        severity: "yellow",
        value: `${formatAge(input.ageHours)} old`,
        meaning: "Very new coin: most scams happen in the first days.",
        source: "geckoterminal",
      });
    } else if (!input.listed) {
      add({
        code: "age_ok",
        severity: "ok",
        value: `trading for ${formatAge(input.ageHours)}`,
        meaning: "It has been trading for a while.",
        source: "geckoterminal",
      });
    }
  }

  const pool = input.mainPool;
  if (
    pool?.sells24h != null &&
    pool.buys24h != null &&
    pool.sells24h >= T.sellPressureMinSells &&
    pool.sells24h >= T.sellPressureRatio * Math.max(pool.buys24h, 1)
  ) {
    add({
      code: "sell_pressure",
      severity: "yellow",
      value: `${count(pool.sells24h)} sells vs ${count(pool.buys24h)} buys in 24h`,
      meaning: "Many more people are selling than buying today.",
      source: "geckoterminal",
    });
  }

  const gt = input.cg?.gtScore;
  if (gt != null && gt < T.lowGtScore) {
    add({
      code: "low_trust_score",
      severity: "yellow",
      value: `GeckoTerminal trust score ${Math.round(gt)}/100`,
      meaning: "Low score from GeckoTerminal's checks of the token's info, pools and holders.",
      source: "geckoterminal",
    });
  }

  if (input.cg?.hasSocials === false && !stable) {
    add({
      code: "no_socials",
      severity: "yellow",
      value: "no website or social media",
      meaning: "Nobody publicly stands behind this coin.",
      source: "geckoterminal",
    });
  }

  if (input.copycats != null && input.copycats > 0) {
    add({
      code: "copycat",
      severity: "yellow",
      value: `${input.copycats} other token${input.copycats === 1 ? "" : "s"} called ${input.symbol || "this"} with more money in ${input.copycats === 1 ? "its pool" : "their pools"}`,
      meaning: "Scammers copy famous names. Check the address is the real one.",
      source: "geckoterminal",
    });
  }

  if (!input.cg) missing.push("token info (trust score, honeypot, socials)");
  if (input.copycats == null) missing.push("copycats");
  if (missing.length) {
    add({
      code: "missing_data",
      severity: "yellow",
      value: `couldn't check: ${missing.join(", ")}`,
      meaning: "Some data wasn't available, so Sabi can't call this coin safe.",
      source: "coingecko",
    });
  }

  reasons.sort((a, b) => ORDER[a.severity] - ORDER[b.severity]);
  const verdict: Verdict = reasons.some((r) => r.severity === "red")
    ? "red"
    : reasons.some((r) => r.severity === "yellow")
      ? "yellow"
      : "green";
  return { verdict, reasons };
}

// ---------- Formatting ----------

function onOff(on: boolean): string {
  return on ? "ON" : "OFF";
}

function money(usd: number, rate: number | null): string {
  return rate
    ? `${formatNairaCompact(usd * rate)} (${formatUsdCompact(usd)})`
    : formatUsdCompact(usd);
}

function trimNum(n: number): string {
  return (Math.round(n * 10) / 10).toString();
}

function count(n: number): string {
  return new Intl.NumberFormat("en-US").format(n);
}

/** 5 hours · 3 days · 4 months · 2 years */
export function formatAge(hours: number): string {
  const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;
  if (hours < 48) return plural(Math.max(1, Math.round(hours)), "hour");
  const days = hours / 24;
  if (days < 60) return plural(Math.round(days), "day");
  if (days < 730) return plural(Math.round(days / 30), "month");
  return plural(Math.floor(days / 365), "year");
}
