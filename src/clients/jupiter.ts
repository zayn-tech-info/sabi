// Jupiter Swap API v2 (developers.jup.ag, checked 2026-12-04): the swap router for Solana.
//   GET  /swap/v2/order    quote; with `taker` it also builds the transaction for that wallet
//   POST /swap/v2/execute  sends the signed transaction and waits for the result
//   GET  /swap/v2/build    (checked 2026-12-10) quote + the swap's instructions, for a transaction
//                          the wallet signs and sends itself (Metis routes; never via /execute)
// Jupiter only works on mainnet. Quotes need no money in the wallet and work without a key
// (0.5 requests/s); with JUPITER_API_KEY (header x-api-key) the free plan allows 1/s.
import { log } from "../lib/logger";
import { base58Encode, isValidSolanaAddress } from "../lib/solana";

export const JUPITER_BASE = "https://api.jup.ag/swap/v2";

export interface JupiterOrder {
  inputMint: string;
  outputMint: string;
  /** Integer amounts (smallest units) as strings. */
  inAmount: string;
  outAmount: string;
  /** How much the swap itself moves the price, in percent (0.03 = 0.03%). */
  priceImpactPct: number | null;
  slippageBps: number | null;
  feeBps: number | null;
  router: string | null;
  requestId: string;
  /** base64 transaction for the taker; null without a taker; "" if it couldn't be built. */
  transaction: string | null;
  lastValidBlockHeight: number | null;
  /** Why the transaction couldn't be built (e.g. not enough funds), when it couldn't. */
  errorCode: number | null;
  errorMessage: string | null;
}

/** One instruction from /build: program, accounts and base64 data. */
export interface JupiterInstruction {
  programId: string;
  accounts: { pubkey: string; isSigner: boolean; isWritable: boolean }[];
  data: string;
}

export interface JupiterBuild {
  inAmount: string;
  outAmount: string;
  /** The least that can come out after slippage (smallest units). */
  otherAmountThreshold: string;
  /** In percent, like JupiterOrder (0.03 = 0.03%). */
  priceImpactPct: number | null;
  slippageBps: number | null;
  /** Compute-unit price instructions; the caller adds the unit limit. */
  computeBudgetInstructions: JupiterInstruction[];
  setupInstructions: JupiterInstruction[];
  swapInstruction: JupiterInstruction;
  cleanupInstruction: JupiterInstruction | null;
  otherInstructions: JupiterInstruction[];
  /** Lookup table address → the addresses in it. */
  lookupTables: Record<string, string[]>;
  blockhash: string;
  lastValidBlockHeight: number | null;
}

export interface JupiterExecuteResult {
  status: "Success" | "Failed";
  signature: string | null;
  code: number | null;
  error: string | null;
  /** What actually came out of the swap (smallest units), when Jupiter reports it. */
  outputAmount: string | null;
}

export class JupiterError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "JupiterError";
  }
}

export interface JupiterOptions {
  apiKey?: string | null;
  baseUrl?: string;
  timeoutMs?: number;
}

export class JupiterClient {
  private readonly base: string;
  constructor(private readonly opts: JupiterOptions = {}) {
    this.base = opts.baseUrl ?? JUPITER_BASE;
  }

  /** A quote for `amount` (smallest units) of inputMint; with `taker`, also the transaction. */
  async order(q: {
    inputMint: string;
    outputMint: string;
    amount: bigint;
    taker?: string;
  }): Promise<JupiterOrder> {
    if (!isValidSolanaAddress(q.inputMint) || !isValidSolanaAddress(q.outputMint)) {
      throw new JupiterError("Not a token address", 400);
    }
    if (q.amount <= 0n) throw new JupiterError("Amount must be more than zero", 400);
    const params = new URLSearchParams({
      inputMint: q.inputMint,
      outputMint: q.outputMint,
      amount: q.amount.toString(),
    });
    if (q.taker) {
      if (!isValidSolanaAddress(q.taker)) throw new JupiterError("Not a wallet address", 400);
      params.set("taker", q.taker);
    }
    const raw = await this.call<RawOrder>("order", `/order?${params.toString()}`);
    if (typeof raw.inAmount !== "string" || typeof raw.outAmount !== "string" || !raw.requestId) {
      throw new JupiterError(raw.error ?? raw.errorMessage ?? "No route for this swap", 200);
    }
    return {
      inputMint: raw.inputMint ?? q.inputMint,
      outputMint: raw.outputMint ?? q.outputMint,
      inAmount: raw.inAmount,
      outAmount: raw.outAmount,
      priceImpactPct: num(raw.priceImpact),
      slippageBps: num(raw.slippageBps),
      feeBps: num(raw.feeBps),
      router: typeof raw.router === "string" ? raw.router : null,
      requestId: raw.requestId,
      transaction: typeof raw.transaction === "string" ? raw.transaction : null,
      lastValidBlockHeight: num(raw.lastValidBlockHeight),
      errorCode: num(raw.errorCode),
      errorMessage: typeof raw.errorMessage === "string" ? raw.errorMessage : null,
    };
  }

  /**
   * The quote and the instructions for `taker`'s own transaction. The wallet signs and sends it;
   * Jupiter's docs: "/build transactions cannot use /execute".
   */
  async build(q: {
    inputMint: string;
    outputMint: string;
    amount: bigint;
    taker: string;
    slippageBps?: number;
    /** Fewer accounts leave room for the caller's own instructions (Jupiter's default is 64). */
    maxAccounts?: number;
  }): Promise<JupiterBuild> {
    for (const a of [q.inputMint, q.outputMint, q.taker]) {
      if (!isValidSolanaAddress(a)) throw new JupiterError("Not a Solana address", 400);
    }
    if (q.amount <= 0n) throw new JupiterError("Amount must be more than zero", 400);
    const params = new URLSearchParams({
      inputMint: q.inputMint,
      outputMint: q.outputMint,
      amount: q.amount.toString(),
      taker: q.taker,
      slippageBps: String(q.slippageBps ?? 100),
    });
    if (q.maxAccounts) params.set("maxAccounts", String(q.maxAccounts));
    const raw = await this.call<RawBuild>("build", `/build?${params.toString()}`);
    const swap = instruction(raw.swapInstruction);
    const blockhash = blockhashOf(raw.blockhashWithMetadata?.blockhash);
    if (
      !swap ||
      !blockhash ||
      typeof raw.inAmount !== "string" ||
      typeof raw.outAmount !== "string" ||
      typeof raw.otherAmountThreshold !== "string"
    ) {
      throw new JupiterError(raw.error ?? "No route for this swap", 200);
    }
    const list = (v: unknown): JupiterInstruction[] => {
      if (!Array.isArray(v)) return [];
      const out = v.map(instruction);
      if (out.some((i) => !i)) throw new JupiterError("Bad instruction from Jupiter", 200);
      return out as JupiterInstruction[];
    };
    const lookupTables: Record<string, string[]> = {};
    for (const [table, addrs] of Object.entries(raw.addressesByLookupTableAddress ?? {})) {
      if (!isValidSolanaAddress(table) || !Array.isArray(addrs)) {
        throw new JupiterError("Bad lookup table from Jupiter", 200);
      }
      lookupTables[table] = addrs.map(String);
    }
    const impact = num(raw.priceImpactPct);
    return {
      inAmount: raw.inAmount,
      outAmount: raw.outAmount,
      otherAmountThreshold: raw.otherAmountThreshold,
      // /build gives a ratio ("0.001" = 0.1%); /order and the guard use percent.
      priceImpactPct: impact === null ? null : impact * 100,
      slippageBps: num(raw.slippageBps),
      computeBudgetInstructions: list(raw.computeBudgetInstructions),
      setupInstructions: list(raw.setupInstructions),
      swapInstruction: swap,
      cleanupInstruction: raw.cleanupInstruction ? instruction(raw.cleanupInstruction) : null,
      otherInstructions: list(raw.otherInstructions),
      lookupTables,
      blockhash,
      lastValidBlockHeight: num(raw.blockhashWithMetadata?.lastValidBlockHeight),
    };
  }

  /** Sends the signed swap; Jupiter lands it and answers with the result. */
  async execute(signedTransaction: string, requestId: string): Promise<JupiterExecuteResult> {
    const raw = await this.call<RawExecute>("execute", "/execute", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ signedTransaction, requestId }),
    });
    return {
      status: raw.status === "Success" ? "Success" : "Failed",
      signature: typeof raw.signature === "string" && raw.signature ? raw.signature : null,
      code: num(raw.code),
      error: typeof raw.error === "string" ? raw.error : null,
      outputAmount: intString(raw.outputAmountResult ?? raw.totalOutputAmount),
    };
  }

  private async call<T>(name: string, path: string, init: RequestInit = {}): Promise<T> {
    const started = Date.now();
    const headers = new Headers(init.headers);
    if (this.opts.apiKey) headers.set("x-api-key", this.opts.apiKey);
    let res: Response;
    try {
      res = await fetch(`${this.base}${path}`, {
        ...init,
        headers,
        signal: AbortSignal.timeout(this.opts.timeoutMs ?? 10_000),
      });
    } catch (err) {
      throw new JupiterError(err instanceof Error ? err.name : "Network error", 0);
    }
    const body = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
    log.info("jupiter_call", { call: name, status: res.status, ms: Date.now() - started });
    if (!res.ok || !body) {
      const msg =
        body && typeof body.error === "string" ? body.error : `Jupiter error ${res.status}`;
      throw new JupiterError(msg.slice(0, 200), res.status);
    }
    return body;
  }
}

export function jupiterFromEnv(env: Env): JupiterClient {
  return new JupiterClient({ apiKey: env.JUPITER_API_KEY || null });
}

function num(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" && v !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
}

function instruction(v: unknown): JupiterInstruction | null {
  const i = v as RawInstruction | null;
  if (!i || typeof i.programId !== "string" || !isValidSolanaAddress(i.programId)) return null;
  if (typeof i.data !== "string" || !Array.isArray(i.accounts)) return null;
  const accounts = i.accounts.map((a) => ({
    pubkey: String(a?.pubkey ?? ""),
    isSigner: a?.isSigner === true,
    isWritable: a?.isWritable === true,
  }));
  if (accounts.some((a) => !isValidSolanaAddress(a.pubkey))) return null;
  return { programId: i.programId, accounts, data: i.data };
}

/** The blockhash comes as 32 bytes (a number array) or already as base58. */
function blockhashOf(v: unknown): string | null {
  if (typeof v === "string") return isValidSolanaAddress(v) ? v : null;
  if (Array.isArray(v) && v.length === 32 && v.every((n) => Number.isInteger(n))) {
    return base58Encode(Uint8Array.from(v as number[]));
  }
  return null;
}

function intString(v: unknown): string | null {
  const s = typeof v === "number" && Number.isSafeInteger(v) ? String(v) : v;
  return typeof s === "string" && /^\d{1,30}$/.test(s) ? s : null;
}

interface RawOrder {
  inputMint?: string;
  outputMint?: string;
  inAmount?: string;
  outAmount?: string;
  priceImpact?: number | string;
  slippageBps?: number;
  feeBps?: number;
  router?: string;
  requestId?: string;
  transaction?: string | null;
  lastValidBlockHeight?: number | string;
  errorCode?: number;
  errorMessage?: string;
  error?: string;
}

interface RawInstruction {
  programId?: unknown;
  accounts?: { pubkey?: unknown; isSigner?: unknown; isWritable?: unknown }[];
  data?: unknown;
}

interface RawBuild {
  inAmount?: string;
  outAmount?: string;
  otherAmountThreshold?: string;
  priceImpactPct?: string | number;
  slippageBps?: number;
  computeBudgetInstructions?: unknown[];
  setupInstructions?: unknown[];
  swapInstruction?: unknown;
  cleanupInstruction?: unknown;
  otherInstructions?: unknown[];
  addressesByLookupTableAddress?: Record<string, unknown> | null;
  blockhashWithMetadata?: { blockhash?: unknown; lastValidBlockHeight?: number | string };
  error?: string;
}

interface RawExecute {
  status?: string;
  signature?: string;
  code?: number;
  error?: string;
  outputAmountResult?: string | number;
  totalOutputAmount?: string | number;
}
