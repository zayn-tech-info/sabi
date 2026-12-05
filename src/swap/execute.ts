// F4 Safe swap, steps 2-3 (SABI_PLAN.md Section 3.5): the approve page asks for a fresh
// transaction (/build), the user signs it in Phantom, and the Worker checks and sends it (/submit).
// The wallet only ever signs a message the server built and stored, for the linked wallet: the
// signature is checked against those exact bytes before anything is sent.
import type { Language } from "../brain/prompt";
import type { CoinGeckoClient } from "../clients/coingecko";
import type { HeliusClient, LandedTransaction } from "../clients/helius";
import type { JupiterClient } from "../clients/jupiter";
import { formatTokenAmount } from "../lib/format";
import { log } from "../lib/logger";
import { base58Decode, base58Encode, verifyEd25519 } from "../lib/solana";
import {
  buildPracticeMessage,
  describeMessage,
  fromBase64,
  parseTransaction,
  serializeTransaction,
  signerIndex,
  toBase64,
} from "../lib/solanaTx";
import { fromRawAmount } from "../safety/priceGuard";
import { guardOrder, guardText, type SwapMode, type SwapPayload } from "./prepare";

export interface ExecDeps {
  mode: SwapMode;
  cg: CoinGeckoClient;
  jupiter: JupiterClient;
  /** Devnet RPC (practice transactions). */
  practiceRpc: HeliusClient;
  limits?: { fairPct: number; blockPct: number };
}

export type BuildResult =
  | { ok: true; payload: SwapPayload; message: string; priceCheck: string; getAbout: string }
  | { ok: false; error: BuildError };

export type BuildError =
  "mode_changed" | "price_blocked" | "no_quote" | "not_enough" | "build_failed";

/** Lamports the practice transaction sends from the wallet back to itself. */
const PRACTICE_LAMPORTS = 1000n;

/**
 * A fresh quote, the price guard again, then the transaction for the linked wallet. Returns the
 * payload to store (with `built`) and the message for Phantom to sign (base58).
 */
export async function buildSwap(deps: ExecDeps, payload: SwapPayload): Promise<BuildResult> {
  // A practice link must never turn into a real swap (or the other way round).
  if (payload.mode !== deps.mode) return { ok: false, error: "mode_changed" };
  const { from, to, wallet } = payload;

  // Fresh market prices for the guard (the ones from the chat may be minutes old).
  const prices = await deps.cg.getOnchainPrices([from.mint, to.mint]).catch(() => null);
  const fresh = {
    from: { ...from, priceUsd: prices?.data[from.mint]?.priceUsd || from.priceUsd },
    to: { ...to, priceUsd: prices?.data[to.mint]?.priceUsd || to.priceUsd },
  };

  let order;
  try {
    order = await deps.jupiter.order({
      inputMint: from.mint,
      outputMint: to.mint,
      amount: BigInt(payload.inRaw),
      ...(deps.mode === "live" ? { taker: wallet } : {}),
    });
  } catch (err) {
    log.warn("swap_quote_failed", { error: err instanceof Error ? err.message : "unknown" });
    return { ok: false, error: "no_quote" };
  }
  const guard = guardOrder(order, fresh.from, fresh.to, deps.limits);
  if (guard.level === "block") return { ok: false, error: "price_blocked" };

  let message: Uint8Array;
  let transaction: Uint8Array;
  // A one-time code in the practice memo: Phantom may send the transaction itself (and change it
  // a little), so /submit finds this code in the landed transaction to know it is this swap.
  const nonce = deps.mode === "practice" ? randomNonce() : undefined;
  try {
    if (deps.mode === "practice") {
      const { blockhash } = await deps.practiceRpc.getLatestBlockhash();
      message = buildPracticeMessage({
        payer: wallet,
        lamports: PRACTICE_LAMPORTS,
        memo: `Sabi practice swap: ${payload.summary.pay} to ${to.symbol} (devnet, no real money) #${nonce}`,
        recentBlockhash: blockhash,
      });
      transaction = serializeTransaction([new Uint8Array(64)], message);
    } else {
      if (!order.transaction) {
        // Jupiter says why: 1 = not enough of the token, 2 = not enough SOL for fees.
        return { ok: false, error: order.errorCode ? "not_enough" : "build_failed" };
      }
      const bytes = fromBase64(order.transaction);
      if (!bytes) return { ok: false, error: "build_failed" };
      const tx = parseTransaction(bytes);
      if (signerIndex(tx, wallet) < 0) return { ok: false, error: "build_failed" };
      message = tx.message;
      transaction = bytes;
    }
  } catch (err) {
    log.warn("swap_build_failed", { error: err instanceof Error ? err.message : "unknown" });
    return { ok: false, error: "build_failed" };
  }

  const getAbout = formatTokenAmount(fromRawAmount(order.outAmount, to.decimals), to.symbol);
  return {
    ok: true,
    payload: {
      ...payload,
      built: {
        message: toBase64(message),
        transaction: toBase64(transaction),
        outRaw: order.outAmount,
        ...(deps.mode === "live" ? { requestId: order.requestId } : {}),
        ...(nonce ? { nonce } : {}),
      },
    },
    message: base58Encode(message),
    priceCheck: guardText(guard),
    getAbout,
  };
}

/**
 * The wallet's signature over the stored message, from what Phantom gave the page: either the
 * signature itself (base58 or base64) or the whole signed transaction (base64). null if neither.
 */
export function readSignature(
  payload: SwapPayload,
  body: { signature?: unknown; signedTransaction?: unknown },
): Uint8Array | null {
  const built = payload.built;
  if (!built) return null;
  if (typeof body.signedTransaction === "string" && body.signedTransaction.length < 4000) {
    const bytes = fromBase64(body.signedTransaction);
    if (!bytes) return null;
    try {
      const tx = parseTransaction(bytes);
      // The page must send back exactly the message the server built.
      if (toBase64(tx.message) !== built.message) {
        logMismatch(built.message, tx.message);
        return null;
      }
      return tx.signatures[signerIndex(tx, payload.wallet)] ?? null;
    } catch {
      return null;
    }
  }
  if (typeof body.signature === "string" && body.signature.length < 200) {
    // base64 of 64 bytes always ends in "==", which base58 never contains.
    const s = body.signature.trim();
    const bytes = base58Decode(s) ?? fromBase64(s);
    return bytes?.length === 64 ? bytes : null;
  }
  return null;
}

/** Logs what a wallet changed in the message (no addresses: counts, programs, blockhash). */
function logMismatch(builtBase64: string, got: Uint8Array): void {
  try {
    const want = describeMessage(fromBase64(builtBase64) ?? new Uint8Array());
    const have = describeMessage(got);
    log.warn("swap_message_changed", {
      keys: `${want.keyCount}->${have.keyCount}`,
      version: `${want.version}->${have.version}`,
      blockhashChanged: want.recentBlockhash !== have.recentBlockhash,
      programs: have.programs.map((p) => p.slice(0, 6)).join(","),
    });
  } catch {
    log.warn("swap_message_changed", { unreadable: true });
  }
}

function randomNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** A transaction signature the wallet sent itself (base58, 64 bytes), or null. */
export function readSentSignature(body: { sentSignature?: unknown }): string | null {
  const s = typeof body.sentSignature === "string" ? body.sentSignature.trim() : "";
  if (s.length > 100) return null;
  return base58Decode(s)?.length === 64 ? s : null;
}

export type LandedCheck =
  { ok: true } | { ok: false; reason: "tx_failed" | "wrong_payer" | "not_this_swap" | "not_found" };

/**
 * Is this landed transaction the practice swap Sabi built? The wallet pays the fee (account 0), it
 * succeeded, and the memo carries this build's one-time code. Phantom may add instructions or a
 * new blockhash, so the exact bytes are not compared.
 */
export function checkLanded(payload: SwapPayload, tx: LandedTransaction | null): LandedCheck {
  if (!tx) return { ok: false, reason: "not_found" };
  if (tx.accountKeys[0] !== payload.wallet) return { ok: false, reason: "wrong_payer" };
  if (tx.err !== null && tx.err !== undefined) return { ok: false, reason: "tx_failed" };
  const nonce = payload.built?.nonce;
  if (!nonce || !tx.logMessages.some((l) => l.includes(`#${nonce}`))) {
    return { ok: false, reason: "not_this_swap" };
  }
  return { ok: true };
}

/**
 * Practice: Phantom signed and sent the transaction itself. Waits for it on devnet, then checks it
 * is this swap. A transaction that isn't ours counts as failed.
 */
export async function confirmSentSwap(
  deps: ExecDeps,
  payload: SwapPayload,
  signature: string,
  opts: { timeoutMs?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<SendResult> {
  const rpc = deps.practiceRpc;
  const c = await rpc.confirmSignature(signature, { timeoutMs: opts.timeoutMs ?? 30_000 });
  if (c.status === "timeout") return { status: "timeout", signature, outRaw: null };
  // Read it even when it failed: a failed transaction from another wallet isn't this swap.
  const sleep = opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  let tx: LandedTransaction | null = null;
  for (let i = 0; i < 4 && !tx; i++) {
    if (i > 0) await sleep(1_000);
    tx = await rpc.getTransaction(signature);
  }
  const check = checkLanded(payload, tx);
  if (!check.ok) {
    log.warn("swap_landed_check_failed", { reason: check.reason, status: c.status });
    // A transaction we can't read yet but that confirmed: say "still confirming", not "failed".
    if (check.reason === "not_found" && c.status !== "failed") {
      return { status: "timeout", signature, outRaw: null };
    }
    return {
      status: "failed",
      signature: check.reason === "tx_failed" ? signature : null,
      outRaw: null,
    };
  }
  return { status: "confirmed", signature, outRaw: null };
}

/** Checks the signature against the stored message and the linked wallet; returns the signed tx. */
export async function signedTransaction(
  payload: SwapPayload,
  signature: Uint8Array,
): Promise<string | null> {
  const built = payload.built;
  const message = built ? fromBase64(built.message) : null;
  const unsigned = built ? fromBase64(built.transaction) : null;
  if (!message || !unsigned) return null;
  if (!(await verifyEd25519(payload.wallet, message, signature))) return null;
  const tx = parseTransaction(unsigned);
  const slot = signerIndex(tx, payload.wallet);
  if (slot < 0) return null;
  const signatures = tx.signatures.map((s, i) => (i === slot ? signature : s));
  return toBase64(serializeTransaction(signatures, tx.message));
}

export interface SendResult {
  status: "confirmed" | "failed" | "timeout";
  signature: string | null;
  /** What came out, in smallest units (live: from Jupiter's result). */
  outRaw: string | null;
}

/** Sends the signed transaction and waits for the result (about 30 seconds at most). */
export async function sendSwap(
  deps: ExecDeps,
  payload: SwapPayload,
  signedTxBase64: string,
): Promise<SendResult> {
  if (deps.mode === "practice") {
    const signature = await deps.practiceRpc.sendRawTransaction(signedTxBase64);
    const c = await deps.practiceRpc.confirmSignature(signature, { timeoutMs: 30_000 });
    return {
      status: c.status === "failed" ? "failed" : c.status === "timeout" ? "timeout" : "confirmed",
      signature,
      outRaw: null,
    };
  }
  const requestId = payload.built?.requestId;
  if (!requestId) throw new Error("No Jupiter request id");
  const r = await deps.jupiter.execute(signedTxBase64, requestId);
  return {
    status: r.status === "Success" ? "confirmed" : "failed",
    signature: r.signature,
    outRaw: r.outputAmount,
  };
}

/** The first signature is the transaction's id (what Solscan shows). */
export function transactionId(signedTxBase64: string): string | null {
  const bytes = fromBase64(signedTxBase64);
  const first = bytes ? parseTransaction(bytes).signatures[0] : undefined;
  return first ? base58Encode(first) : null;
}

export function explorerUrl(signature: string, mode: SwapMode): string {
  return `https://solscan.io/tx/${signature}${mode === "practice" ? "?cluster=devnet" : ""}`;
}

/** The WhatsApp message after a swap link was used. */
export function swapResultText(payload: SwapPayload, result: SendResult, lang: Language): string {
  const url = result.signature ? explorerUrl(result.signature, payload.mode) : "";
  const s = payload.summary;
  if (result.status === "failed") return FAILED[lang];
  if (result.status === "timeout") return TIMEOUT[lang](url);
  if (payload.mode === "practice") return PRACTICE_DONE[lang](s.pay, s.payNgn, s.getAbout, url);
  const got = result.outRaw
    ? formatTokenAmount(fromRawAmount(result.outRaw, payload.to.decimals), payload.to.symbol)
    : s.getAbout;
  return DONE[lang](got, url);
}

const PRACTICE_DONE: Record<
  Language,
  (pay: string, payNgn: string, get: string, url: string) => string
> = {
  pcm: (pay, ngn, get, url) =>
    `Practice swap done ✅ (devnet, no real money)\nIf e be real: you go pay ${pay} (${ngn}) → get about ${get}.\nReceipt: ${url}`,
  en: (pay, ngn, get, url) =>
    `Practice swap done ✅ (devnet, no real money moved)\nFor real, you'd pay ${pay} (${ngn}) → about ${get}.\nReceipt: ${url}`,
  yo: (pay, ngn, get, url) =>
    `Swap ìdánrawò ti parí ✅ (devnet, kò sí owó gidi)\nTí ó bá jẹ́ gidi: ẹ ó san ${pay} (${ngn}) → ẹ ó gba nǹkan bí ${get}.\nRisiti: ${url}`,
};

const DONE: Record<Language, (got: string, url: string) => string> = {
  pcm: (got, url) => `Done ✅ You don get ${got}.\nReceipt: ${url}`,
  en: (got, url) => `Done ✅ You got ${got}.\nReceipt: ${url}`,
  yo: (got, url) => `Ó ti parí ✅ Ẹ ti gba ${got}.\nRisiti: ${url}`,
};

const FAILED: Record<Language, string> = {
  pcm: "The swap no go through ❌. Your coins no move (na only small network fee fit comot). Ask me again if you wan try.",
  en: "The swap didn't go through ❌. Your coins didn't move (at most a tiny network fee was paid). Ask me again if you want to try.",
  yo: "Swap náà kò ṣẹ ❌. Owó yín kò lọ (àfi owó network kékeré). Ẹ bi mí lẹ́ẹ̀kan si tí ẹ bá fẹ́ gbìyànjú.",
};

const TIMEOUT: Record<Language, (url: string) => string> = {
  pcm: (url) => `Swap don send, e still dey confirm ⏳. Check am here: ${url}`,
  en: (url) => `Swap sent, still confirming ⏳. Check it here: ${url}`,
  yo: (url) => `A ti fi swap ránṣẹ́, ó ṣì ń jẹ́rìí ⏳. Ẹ wò ó níbí: ${url}`,
};
