import { describe, expect, it } from "vitest";
import {
  fromRawAmount,
  ngnToTokens,
  priceGuard,
  toRawAmount,
  type GuardInput,
} from "../src/safety/priceGuard";

// 3.2 USDC → SOL at SOL = $150: the market gives 0.021333 SOL.
const fair: GuardInput = {
  inAmount: 3.2,
  outAmount: 0.02125,
  inPriceUsd: 1,
  outPriceUsd: 150,
  priceImpactPct: 0.1,
};

describe("priceGuard", () => {
  it("✅ fair within 1.5%", () => {
    const r = priceGuard(fair);
    expect(r).toMatchObject({ level: "ok", reason: "fair" });
    expect(r.deviationPct).toBeCloseTo(0.39, 2);
  });

  it("⚠️ warns between 1.5% and 5%", () => {
    const r = priceGuard({ ...fair, outAmount: 0.0207 }); // 2.97% less than market
    expect(r).toMatchObject({ level: "warn", reason: "small_difference" });
    expect(r.deviationPct).toBeCloseTo(2.97, 2);
  });

  it("⛔ blocks a forced bad quote (more than 5% worse)", () => {
    const r = priceGuard({ ...fair, outAmount: 0.018 }); // 15.6% less
    expect(r).toMatchObject({ level: "block", reason: "bad_price" });
  });

  it("the edges: exactly 1.5% is fair, exactly 5% is a warning", () => {
    const market = 3.2 / 150;
    expect(priceGuard({ ...fair, outAmount: market * 0.985 }).level).toBe("ok");
    expect(priceGuard({ ...fair, outAmount: market * 0.95 }).level).toBe("warn");
    expect(priceGuard({ ...fair, outAmount: market * 0.9499 }).level).toBe("block");
  });

  it("blocks a quote far better than the market too (a price is wrong)", () => {
    expect(priceGuard({ ...fair, outAmount: 0.03 })).toMatchObject({
      level: "block",
      reason: "bad_price",
    });
  });

  it("blocks when the swap moves the price more than 5%", () => {
    expect(priceGuard({ ...fair, priceImpactPct: 7.2 })).toMatchObject({
      level: "block",
      reason: "high_price_impact",
    });
    expect(priceGuard({ ...fair, priceImpactPct: null }).level).toBe("ok");
  });

  it("never calls a quote fair without market prices or with empty amounts", () => {
    expect(priceGuard({ ...fair, outPriceUsd: null }).reason).toBe("no_market_price");
    expect(priceGuard({ ...fair, inPriceUsd: 0 }).level).toBe("block");
    expect(priceGuard({ ...fair, outAmount: 0 }).reason).toBe("bad_quote");
    expect(priceGuard({ ...fair, inAmount: Number.NaN }).reason).toBe("bad_quote");
  });
});

describe("amounts", () => {
  it("converts naira to tokens", () => {
    expect(ngnToTokens(5000, 1562.5)).toBe(3.2);
    expect(ngnToTokens(0, 1500)).toBe(0);
    expect(ngnToTokens(5000, 0)).toBe(0);
  });

  it("converts to and from Solana's integer amounts", () => {
    expect(toRawAmount(3.2, 6)).toBe(3_200_000n);
    expect(toRawAmount(0.1, 9)).toBe(100_000_000n);
    expect(toRawAmount(0.021333333333, 9)).toBe(21_333_333n); // rounds down
    expect(toRawAmount(1234567.891, 5)).toBe(123_456_789_100n);
    expect(toRawAmount(-1, 6)).toBe(0n);
    expect(fromRawAmount(3_200_000n, 6)).toBe(3.2);
    expect(fromRawAmount("21333333", 9)).toBe(0.021333333);
    expect(fromRawAmount(5n, 0)).toBe(5);
  });
});
