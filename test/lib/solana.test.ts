import { describe, expect, it } from "vitest";
import { base58Decode, findSolanaAddresses, isValidSolanaAddress } from "../../src/lib/solana";
import { base58Encode, randomBytes } from "./base58";

// Public token mint addresses (not secrets).
const SOL = "So11111111111111111111111111111111111111112";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const SYSTEM = "11111111111111111111111111111111"; // System Program: 32 zero bytes

describe("base58Decode", () => {
  it("round-trips random bytes", () => {
    for (let i = 0; i < 20; i++) {
      const bytes = randomBytes(32);
      expect([...base58Decode(base58Encode(bytes))!]).toEqual([...bytes]);
    }
  });
  it("keeps leading zero bytes", () => {
    expect(base58Decode(SYSTEM)).toEqual(new Uint8Array(32));
    for (const n of [32, 64]) {
      const bytes = new Uint8Array([0, 0, ...randomBytes(n - 2)]);
      const encoded = base58Encode(bytes);
      expect(encoded.startsWith("11")).toBe(true);
      expect([...base58Decode(encoded)!]).toEqual([...bytes]);
    }
  });
  it("rejects characters that aren't base58", () => {
    expect(base58Decode("0OIl")).toBeNull();
    expect(base58Decode("")).toBeNull();
  });
});

describe("isValidSolanaAddress", () => {
  it("accepts real token mints, a wallet and the system program", () => {
    for (const a of [SOL, USDC, BONK, SYSTEM, base58Encode(randomBytes(32))]) {
      expect(isValidSolanaAddress(a), a).toBe(true);
    }
  });
  it("rejects wrong lengths and bad characters", () => {
    expect(isValidSolanaAddress(base58Encode(randomBytes(31)))).toBe(false);
    expect(isValidSolanaAddress(base58Encode(randomBytes(33)))).toBe(false);
    expect(isValidSolanaAddress(USDC.replace("E", "0"))).toBe(false);
    expect(isValidSolanaAddress(USDC.slice(0, -1) + "l")).toBe(false);
    expect(isValidSolanaAddress("")).toBe(false);
    expect(isValidSolanaAddress("hello")).toBe(false);
  });
});

describe("findSolanaAddresses", () => {
  it("finds token addresses inside a forwarded message, without repeats", () => {
    const msg = `🚀🚀 NEW GEM!! Buy now: ${BONK}\nCA: ${BONK}\nPair with USDC (${USDC}) 100x guaranteed`;
    expect(findSolanaAddresses(msg)).toEqual([BONK, USDC]);
  });
  it("ignores pieces of longer strings like transaction signatures", () => {
    const sig = base58Encode(randomBytes(64));
    expect(findSolanaAddresses(`tx ${sig} done`)).toEqual([]);
  });
  it("returns nothing for normal text", () => {
    expect(findSolanaAddresses("How much my wallet worth for naira?")).toEqual([]);
  });
});
