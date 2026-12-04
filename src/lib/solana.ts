// Solana address helpers. A wallet or token address is 32 bytes written in base58
// (letters and numbers without 0, O, I and l, so they are hard to misread).

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const MAP = new Map([...ALPHABET].map((c, i) => [c, i]));

/** Decodes base58 to bytes. Returns null if the text has characters that aren't base58. */
export function base58Decode(s: string): Uint8Array | null {
  if (!s) return null;
  const bytes: number[] = [0];
  for (const ch of s) {
    const value = MAP.get(ch);
    if (value === undefined) return null;
    let carry = value;
    for (let i = 0; i < bytes.length; i++) {
      carry += bytes[i]! * 58;
      bytes[i] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  // Each leading "1" is a leading zero byte.
  let zeros = 0;
  while (zeros < s.length && s[zeros] === "1") zeros++;
  const body = bytes.reverse();
  while (body.length > 0 && body[0] === 0) body.shift();
  return new Uint8Array([...new Array<number>(zeros).fill(0), ...body]);
}

/** True when the text is a valid Solana address (base58, exactly 32 bytes). */
export function isValidSolanaAddress(s: string): boolean {
  if (s.length < 32 || s.length > 44) return false;
  return base58Decode(s)?.length === 32;
}

const CANDIDATE = /[1-9A-HJ-NP-Za-km-z]{32,44}/g;

/** Finds Solana addresses inside any text (e.g. a forwarded WhatsApp message), in order, without repeats. */
export function findSolanaAddresses(text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(CANDIDATE)) {
    const s = match[0];
    // Skip pieces of longer base58 strings (e.g. a transaction signature).
    const before = text[match.index - 1];
    const after = text[match.index + s.length];
    if (
      (before && /[1-9A-HJ-NP-Za-km-z]/.test(before)) ||
      (after && /[1-9A-HJ-NP-Za-km-z]/.test(after))
    )
      continue;
    if (isValidSolanaAddress(s) && !found.includes(s)) found.push(s);
  }
  return found;
}

/** Encodes bytes as base58 (how Solana writes addresses and signatures). */
export function base58Encode(bytes: Uint8Array): string {
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  const digits: number[] = [];
  for (const byte of bytes.subarray(zeros)) {
    let carry = byte;
    for (let i = 0; i < digits.length; i++) {
      carry += digits[i]! * 256;
      digits[i] = carry % 58;
      carry = Math.floor(carry / 58);
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = Math.floor(carry / 58);
    }
  }
  return (
    "1".repeat(zeros) +
    digits
      .reverse()
      .map((d) => ALPHABET[d])
      .join("")
  );
}

/**
 * Checks a wallet's Ed25519 signature (what Phantom's signMessage makes) over a message.
 * Never throws: a bad key or signature just returns false.
 */
export async function verifyEd25519(
  publicKey: string,
  message: string | Uint8Array,
  signature: Uint8Array,
): Promise<boolean> {
  try {
    const key = base58Decode(publicKey);
    if (!key || key.length !== 32 || signature.length !== 64) return false;
    const cryptoKey = await crypto.subtle.importKey("raw", key, { name: "Ed25519" }, false, [
      "verify",
    ]);
    const data = typeof message === "string" ? new TextEncoder().encode(message) : message;
    return await crypto.subtle.verify({ name: "Ed25519" }, cryptoKey, signature, data);
  } catch {
    return false;
  }
}

// Ed25519 field prime and curve constant d = -121665/121666 (mod p).
const P = 2n ** 255n - 19n;
const D = mod(-121665n * modPow(121666n, P - 2n));

function mod(a: bigint): bigint {
  const r = a % P;
  return r >= 0n ? r : r + P;
}

function modPow(base: bigint, exp: bigint): bigint {
  let result = 1n;
  let b = mod(base);
  let e = exp;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % P;
    b = (b * b) % P;
    e >>= 1n;
  }
  return result;
}

/**
 * True when the address is a normal key someone can hold (a point on the Ed25519 curve). Addresses
 * that are off the curve are "program-derived": owned by a program (a trading pool, a bonding
 * curve, a lock), never by a person. Same test as Solana's PublicKey.isOnCurve.
 */
export function isOnCurve(address: string): boolean {
  const bytes = base58Decode(address);
  if (bytes?.length !== 32) return false;
  let y = 0n;
  for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(bytes[i]!);
  const xOdd = (y >> 255n) & 1n;
  y &= (1n << 255n) - 1n;
  if (y >= P) return false;
  const y2 = (y * y) % P;
  const u = mod(y2 - 1n);
  const v = mod(D * y2 + 1n);
  const x2 = (u * modPow(v, P - 2n)) % P;
  if (x2 === 0n) return xOdd === 0n;
  // x² must be a square: Euler's criterion.
  return modPow(x2, (P - 1n) / 2n) === 1n;
}
