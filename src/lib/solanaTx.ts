// Just enough of Solana's transaction format to build the practice transaction, read the swap
// transaction Jupiter builds, and put the user's signature into it (no web3.js in the Worker).
//   transaction = [number of signatures][64-byte signatures...][message]
//   message     = [0x80 if version 0][header: 3 bytes][account keys][recent blockhash][instructions]...
// The wallet signs the message bytes; the server checks that signature against those exact bytes.
import { base58Decode, base58Encode } from "./solana";

export const SYSTEM_PROGRAM_ID = "11111111111111111111111111111111";
export const MEMO_PROGRAM_ID = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
export const COMPUTE_BUDGET_PROGRAM_ID = "ComputeBudget111111111111111111111111111111";

/** An instruction before it is put in a message: program, accounts and raw data. */
export interface Instruction {
  programId: string;
  accounts: { pubkey: string; isSigner: boolean; isWritable: boolean }[];
  data: Uint8Array;
}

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

/** ComputeBudget "SetComputeUnitLimit" (instruction 2, then u32 units). */
export function computeUnitLimitInstruction(units: number): Instruction {
  if (!Number.isInteger(units) || units < 1 || units > 1_400_000) throw new Error("Bad unit limit");
  const data = new Uint8Array(5);
  data[0] = 2;
  new DataView(data.buffer).setUint32(1, units, true);
  return { programId: COMPUTE_BUDGET_PROGRAM_ID, accounts: [], data };
}

/** A memo with no signers (it only writes the text to the logs). */
export function memoInstruction(text: string): Instruction {
  const data = new TextEncoder().encode(text);
  if (data.length === 0 || data.length > 200) throw new Error("Memo must be 1-200 bytes");
  return { programId: MEMO_PROGRAM_ID, accounts: [], data };
}

interface KeyMeta {
  signer: boolean;
  writable: boolean;
  /** Called as a program: must stay in the static keys. */
  program: boolean;
}

/**
 * A version-0 message for these instructions, paid by `payer`. Accounts that are in one of the
 * lookup tables (and aren't signers or programs) are loaded from the table instead of being
 * written out, which is what lets a Jupiter swap fit in one transaction.
 */
export function compileV0Message(opts: {
  payer: string;
  instructions: Instruction[];
  lookupTables?: Record<string, string[]>;
  recentBlockhash: string;
}): Uint8Array {
  const metas = new Map<string, KeyMeta>();
  const note = (k: string, m: Partial<KeyMeta>) => {
    const was = metas.get(k) ?? { signer: false, writable: false, program: false };
    metas.set(k, {
      signer: was.signer || !!m.signer,
      writable: was.writable || !!m.writable,
      program: was.program || !!m.program,
    });
  };
  note(opts.payer, { signer: true, writable: true });
  for (const ix of opts.instructions) {
    note(ix.programId, { program: true });
    for (const a of ix.accounts) note(a.pubkey, { signer: a.isSigner, writable: a.isWritable });
  }

  // Lookups: per table, the accounts it can load (writable ones and read-only ones).
  const tables: { address: string; writable: number[]; readonly: number[] }[] = [];
  const loaded = new Set<string>();
  for (const [address, entries] of Object.entries(opts.lookupTables ?? {})) {
    const t = { address, writable: [] as number[], readonly: [] as number[] };
    entries.forEach((k, i) => {
      const m = metas.get(k);
      if (!m || m.signer || m.program || loaded.has(k) || k === opts.payer || i > 255) return;
      loaded.add(k);
      (m.writable ? t.writable : t.readonly).push(i);
    });
    if (t.writable.length || t.readonly.length) tables.push(t);
  }
  // Looked-up keys are numbered after the static ones: every table's writable keys first, then
  // every table's read-only keys (that's how the runtime resolves them).
  const orderedWritable = tables.flatMap((t) =>
    t.writable.map((i) => opts.lookupTables![t.address]![i]!),
  );
  const orderedReadonly = tables.flatMap((t) =>
    t.readonly.map((i) => opts.lookupTables![t.address]![i]!),
  );

  const statics = [...metas.entries()].filter(([k]) => !loaded.has(k));
  const group = (signer: boolean, writable: boolean) =>
    statics
      .filter(([k, m]) => k !== opts.payer && m.signer === signer && m.writable === writable)
      .map(([k]) => k);
  const signedWritable = [opts.payer, ...group(true, true)];
  const signedReadonly = group(true, false);
  const unsignedWritable = group(false, true);
  const unsignedReadonly = group(false, false);
  const staticKeys = [
    ...signedWritable,
    ...signedReadonly,
    ...unsignedWritable,
    ...unsignedReadonly,
  ];
  const allKeys = [...staticKeys, ...orderedWritable, ...orderedReadonly];
  if (allKeys.length > 256) throw new Error("Too many accounts for one transaction");
  const indexOf = new Map(allKeys.map((k, i) => [k, i]));

  const bytes: number[] = [
    0x80, // version 0
    signedWritable.length + signedReadonly.length,
    signedReadonly.length,
    unsignedReadonly.length,
    ...encodeLength(staticKeys.length),
    ...staticKeys.flatMap((k) => [...key(k)]),
    ...key(opts.recentBlockhash),
    ...encodeLength(opts.instructions.length),
  ];
  for (const ix of opts.instructions) {
    bytes.push(indexOf.get(ix.programId)!);
    bytes.push(...encodeLength(ix.accounts.length));
    for (const a of ix.accounts) bytes.push(indexOf.get(a.pubkey)!);
    bytes.push(...encodeLength(ix.data.length), ...ix.data);
  }
  bytes.push(...encodeLength(tables.length));
  for (const t of tables) {
    bytes.push(...key(t.address));
    bytes.push(...encodeLength(t.writable.length), ...t.writable);
    bytes.push(...encodeLength(t.readonly.length), ...t.readonly);
  }
  return new Uint8Array(bytes);
}

/**
 * Reads a version-0 message back into instructions, loading looked-up accounts from the given
 * tables. Used to check what /build will ask the wallet to sign.
 */
export function decompileV0Message(
  message: Uint8Array,
  lookupTables: Record<string, string[]> = {},
): {
  payer: string;
  recentBlockhash: string;
  requiredSignatures: number;
  instructions: Instruction[];
} {
  const { version, requiredSignatures, accountKeys } = readMessage(message);
  if (version !== 0) throw new Error("Not a version 0 message");
  const readonlySigned = message[2]!;
  const readonlyUnsigned = message[3]!;
  const [, keysStart] = decodeLength(message, 4);
  let at = keysStart + accountKeys.length * 32;
  const recentBlockhash = base58Encode(message.slice(at, at + 32));
  at += 32;
  const [count, first] = decodeLength(message, at);
  at = first;
  const raw: { program: number; accounts: number[]; data: Uint8Array }[] = [];
  for (let i = 0; i < count; i++) {
    const program = message[at]!;
    const [n, afterLen] = decodeLength(message, at + 1);
    const accounts = Array.from(message.slice(afterLen, afterLen + n));
    const [dataLen, afterData] = decodeLength(message, afterLen + n);
    raw.push({ program, accounts, data: message.slice(afterData, afterData + dataLen) });
    at = afterData + dataLen;
  }
  const [tableCount, tablesStart] = decodeLength(message, at);
  at = tablesStart;
  const writableLoaded: string[] = [];
  const readonlyLoaded: string[] = [];
  for (let t = 0; t < tableCount; t++) {
    const address = base58Encode(message.slice(at, at + 32));
    const entries = lookupTables[address];
    if (!entries) throw new Error("Unknown lookup table");
    const [w, afterW] = decodeLength(message, at + 32);
    for (const i of message.slice(afterW, afterW + w)) writableLoaded.push(entries[i]!);
    const [r, afterR] = decodeLength(message, afterW + w);
    for (const i of message.slice(afterR, afterR + r)) readonlyLoaded.push(entries[i]!);
    at = afterR + r;
  }
  const keys = [...accountKeys, ...writableLoaded, ...readonlyLoaded];
  const n = accountKeys.length;
  const meta = (i: number) => {
    if (i >= n) return { isSigner: false, isWritable: i < n + writableLoaded.length };
    if (i < requiredSignatures) {
      return { isSigner: true, isWritable: i < requiredSignatures - readonlySigned };
    }
    return { isSigner: false, isWritable: i < n - readonlyUnsigned };
  };
  const instructions = raw.map((r) => ({
    programId: keys[r.program]!,
    accounts: r.accounts.map((i) => ({ pubkey: keys[i]!, ...meta(i) })),
    data: r.data,
  }));
  return { payer: accountKeys[0]!, recentBlockhash, requiredSignatures, instructions };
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
