// Jupiter Swap API v2 (developers.jup.ag, checked 2026-12-04): the swap router for Solana.
//   GET  /swap/v2/order    quote; with `taker` it also builds the transaction for that wallet
//   POST /swap/v2/execute  sends the signed transaction and waits for the result
// Jupiter only works on mainnet. Quotes need no money in the wallet and work without a key
// (0.5 requests/s); with JUPITER_API_KEY (header x-api-key) the free plan allows 1/s.
import { log } from "../lib/logger";
import { isValidSolanaAddress } from "../lib/solana";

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

interface RawExecute {
  status?: string;
  signature?: string;
  code?: number;
  error?: string;
  outputAmountResult?: string | number;
  totalOutputAmount?: string | number;
}
