// Just enough of Solana's transaction format to build the practice transaction, read the swap
// transaction Jupiter builds, and put the user's signature into it (no web3.js in the Worker).
//   transaction = [number of signatures][64-byte signatures...][message]
//   message     = [0x80 if version 0][header: 3 bytes][account keys][recent blockhash][instructions]...
// The wallet signs the message bytes; the server checks that signature against those exact bytes.
import { base58Decode, base58Encode } from "./solana";

export const SYSTEM_PROGRAM_ID = "11111111111111111111111111111111";
export const MEMO_PROGRAM_ID = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";

export interface ParsedTransaction {
  signatures: Uint8Array[];
  message: Uint8Array;
  version: "legacy" | 0;
  /** How many of the first account keys must sign. */
  requiredSignatures: number;
  /** The account keys written in the message (base58). Signers come first. */
  accountKeys: string[];
}

/** Solana's "compact-u16": 7 bits per byte, high bit = more bytes follow. */
export function encodeLength(n: number): number[] {
  if (!Number.isInteger(n) || n < 0 || n > 0xffff) throw new Error("Bad length");
  const out: number[] = [];
  let rest = n;
  for (;;) {
    const byte = rest & 0x7f;
    rest >>= 7;
    if (rest === 0) {
      out.push(byte);
      return out;
    }
    out.push(byte | 0x80);
  }
}

function decodeLength(bytes: Uint8Array, at: number): [value: number, next: number] {
  let value = 0;
  for (let i = 0; i < 3; i++) {
    const b = bytes[at + i];
    if (b === undefined) throw new Error("Transaction is cut off");
    value |= (b & 0x7f) << (7 * i);
    if ((b & 0x80) === 0) return [value, at + i + 1];
  }
  throw new Error("Bad length");
}

/** Reads a serialized transaction. Throws on anything malformed. */
export function parseTransaction(bytes: Uint8Array): ParsedTransaction {
  const [count, sigStart] = decodeLength(bytes, 0);
  const signatures: Uint8Array[] = [];
  let at = sigStart;
  for (let i = 0; i < count; i++, at += 64) {
    if (at + 64 > bytes.length) throw new Error("Transaction is cut off");
    signatures.push(bytes.slice(at, at + 64));
  }
  const message = bytes.slice(at);
  const { version, requiredSignatures, accountKeys } = readMessage(message);
  if (requiredSignatures !== count) throw new Error("Signature count doesn't match the message");
  return { signatures, message, version, requiredSignatures, accountKeys };
}

/** The header and account keys of a message (legacy or version 0). */
export function readMessage(message: Uint8Array): {
  version: "legacy" | 0;
  requiredSignatures: number;
  accountKeys: string[];
} {
  let at = 0;
  let version: "legacy" | 0 = "legacy";
  const first = message[0];
  if (first === undefined) throw new Error("Empty message");
  if (first & 0x80) {
    if ((first & 0x7f) !== 0) throw new Error("Unsupported transaction version");
    version = 0;
    at = 1;
  }
  const requiredSignatures = message[at];
  if (requiredSignatures === undefined || message.length < at + 3) {
    throw new Error("Message is cut off");
  }
  const [keyCount, keysStart] = decodeLength(message, at + 3);
  if (keysStart + keyCount * 32 + 32 > message.length) throw new Error("Message is cut off");
  const accountKeys: string[] = [];
  for (let i = 0; i < keyCount; i++) {
    accountKeys.push(base58Encode(message.slice(keysStart + i * 32, keysStart + (i + 1) * 32)));
  }
  if (requiredSignatures < 1 || requiredSignatures > keyCount) throw new Error("Bad header");
  return { version, requiredSignatures, accountKeys };
}

/**
 * A short description of a message for the logs: keys, blockhash and the programs it calls. Used to
 * see what a wallet changed when it signs something other than what Sabi built.
 */
export function describeMessage(message: Uint8Array): {
  version: "legacy" | 0;
  keyCount: number;
  recentBlockhash: string;
  programs: string[];
} {
  const { version, accountKeys } = readMessage(message);
  const [, keysStart] = decodeLength(message, version === 0 ? 4 : 3);
  let at = keysStart + accountKeys.length * 32;
  const recentBlockhash = base58Encode(message.slice(at, at + 32));
  at += 32;
  const [count, first] = decodeLength(message, at);
  at = first;
  const programs: string[] = [];
  for (let i = 0; i < count; i++) {
    const index = message[at];
    if (index === undefined) throw new Error("Message is cut off");
    programs.push(accountKeys[index] ?? `lookup#${index}`);
    const [accounts, afterLen] = decodeLength(message, at + 1);
    const [dataLen, afterData] = decodeLength(message, afterLen + accounts);
    at = afterData + dataLen;
  }
  return { version, keyCount: accountKeys.length, recentBlockhash, programs };
}

/** Which signature slot belongs to `signer`, or -1 if it isn't asked to sign. */
export function signerIndex(
  tx: Pick<ParsedTransaction, "accountKeys" | "requiredSignatures">,
  signer: string,
): number {
  const i = tx.accountKeys.indexOf(signer);
  return i >= 0 && i < tx.requiredSignatures ? i : -1;
}

/** Writes a transaction: the signatures (64 zero bytes for "not signed yet") and the message. */
export function serializeTransaction(signatures: Uint8Array[], message: Uint8Array): Uint8Array {
  const head = encodeLength(signatures.length);
  const out = new Uint8Array(head.length + signatures.length * 64 + message.length);
  out.set(head, 0);
  signatures.forEach((s, i) => {
    if (s.length !== 64) throw new Error("A signature is 64 bytes");
    out.set(s, head.length + i * 64);
  });
  out.set(message, head.length + signatures.length * 64);
  return out;
}

/**
 * The practice transaction (SWAP_MODE=practice, devnet): the wallet sends `lamports` to itself and
 * writes a memo. It needs the user's approval in Phantom like a swap would, but moves nothing.
 */
export function buildPracticeMessage(opts: {
  payer: string;
  lamports: bigint;
  memo: string;
  recentBlockhash: string;
}): Uint8Array {
  const payer = key(opts.payer);
  const blockhash = key(opts.recentBlockhash);
  const memo = new TextEncoder().encode(opts.memo);
  if (memo.length === 0 || memo.length > 200) throw new Error("Memo must be 1-200 bytes");
  if (opts.lamports < 0n || opts.lamports > 0xffffffffffffffffn) throw new Error("Bad amount");

  // System program "Transfer" = instruction 2, then the amount (u64, little-endian).
  const transfer = new Uint8Array(12);
  const view = new DataView(transfer.buffer);
  view.setUint32(0, 2, true);
  view.setBigUint64(4, opts.lamports, true);

  // Accounts: 0 = payer (signs, writable), 1 = System program, 2 = Memo program (both read-only).
  const bytes: number[] = [
    1, // required signatures
    0, // read-only signed accounts
    2, // read-only unsigned accounts
    ...encodeLength(3),
    ...payer,
    ...key(SYSTEM_PROGRAM_ID),
    ...key(MEMO_PROGRAM_ID),
    ...blockhash,
    ...encodeLength(2),
    // Transfer payer → payer.
    1,
    ...encodeLength(2),
    0,
    0,
    ...encodeLength(transfer.length),
    ...transfer,
    // Memo, signed by the payer.
    2,
    ...encodeLength(1),
    0,
    ...encodeLength(memo.length),
    ...memo,
  ];
  return new Uint8Array(bytes);
}

function key(address: string): Uint8Array {
  const bytes = base58Decode(address);
  if (!bytes || bytes.length !== 32) throw new Error("Not a Solana address");
  return bytes;
}

export function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(s);
}

export function fromBase64(s: string): Uint8Array | null {
  try {
    const bin = atob(s.trim());
    return Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
  } catch {
    return null;
  }
}
