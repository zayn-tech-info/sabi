import { describe, expect, it } from "vitest";
import {
  formatNaira,
  formatNairaCompact,
  formatPercent,
  formatUsd,
  formatUsdCompact,
  shortAddress,
} from "../../src/lib/format";

describe("formatNaira", () => {
  it("uses the ₦ symbol (en-NG works in the Workers runtime)", () => {
    expect(formatNaira(5)).toMatch(/^₦/);
  });
  it("shows whole naira from ₦1,000 up", () => {
    expect(formatNaira(84_320.5)).toBe("₦84,321");
    expect(formatNaira(1_000)).toBe("₦1,000");
  });
  it("shows kobo between ₦1 and ₦1,000", () => {
    expect(formatNaira(512.4)).toBe("₦512.40");
    expect(formatNaira(1)).toBe("₦1.00");
  });
  it("keeps 3 significant digits for tiny memecoin prices", () => {
    expect(formatNaira(0.03124)).toBe("₦0.0312");
    expect(formatNaira(0.000012345)).toBe("₦0.0000123");
  });
  it("handles zero, negatives and bad numbers", () => {
    expect(formatNaira(0)).toBe("₦0");
    expect(formatNaira(-2_500)).toBe("-₦2,500");
    expect(formatNaira(Number.NaN)).toBe("—");
    expect(formatNaira(Number.POSITIVE_INFINITY)).toBe("—");
  });
});

describe("formatUsd", () => {
  it("formats normal, small and tiny amounts", () => {
    expect(formatUsd(2_600)).toBe("$2,600");
    expect(formatUsd(52.1)).toBe("$52.10");
    expect(formatUsd(0.0000123)).toBe("$0.0000123");
    expect(formatUsd(0)).toBe("$0");
  });
});

describe("compact formats", () => {
  it("naira: m, b, t and k", () => {
    expect(formatNairaCompact(4_100_000)).toBe("₦4.1m");
    expect(formatNairaCompact(2_340_000_000)).toBe("₦2.3b");
    expect(formatNairaCompact(1_200_000_000_000)).toBe("₦1.2t");
    expect(formatNairaCompact(950_000)).toBe("₦950k");
    expect(formatNairaCompact(12_000_000)).toBe("₦12m");
    expect(formatNairaCompact(-4_100_000)).toBe("-₦4.1m");
  });
  it("moves up a unit when rounding reaches 1000 (no '1000m')", () => {
    expect(formatNairaCompact(999_960_000)).toBe("₦1b");
    expect(formatNairaCompact(999_999)).toBe("₦1m");
    expect(formatNairaCompact(999_400)).toBe("₦999k");
    expect(formatNairaCompact(-999_999)).toBe("-₦1m");
    expect(formatUsdCompact(999_960_000)).toBe("$1b");
    expect(formatUsdCompact(999_999)).toBe("$1m");
    expect(formatUsdCompact(999_400)).toBe("$999k");
  });
  it("falls back to the full format below 100k", () => {
    expect(formatNairaCompact(84_320)).toBe("₦84,320");
    expect(formatNairaCompact(0.5)).toBe("₦0.5");
  });
  it("dollars", () => {
    expect(formatUsdCompact(2_600_000)).toBe("$2.6m");
    expect(formatUsdCompact(410_000)).toBe("$410k");
    expect(formatUsdCompact(52.1)).toBe("$52.10");
  });
});

describe("formatPercent", () => {
  it("adds a + sign and rounds to one decimal", () => {
    expect(formatPercent(4.237)).toBe("+4.2%");
    expect(formatPercent(-1.25)).toBe("-1.3%");
    expect(formatPercent(0.01)).toBe("0%");
    expect(formatPercent(0)).toBe("0%");
    expect(formatPercent(Number.NaN)).toBe("—");
  });
});

describe("shortAddress", () => {
  it("keeps the first and last 4 characters", () => {
    expect(shortAddress("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v")).toBe("EPjF…Dt1v");
    expect(shortAddress("short")).toBe("short");
  });
});
