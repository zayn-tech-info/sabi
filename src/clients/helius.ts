// Helius Solana RPC client (JSON-RPC + DAS). Docs: https://www.helius.dev/docs
// Helius only accepts the API key as a URL query parameter (?api-key=…), so the URL is a secret:
// it is never logged, never put in error messages, and never returned to callers.
import { requireSecrets } from "../lib/config";
import { log } from "../lib/logger";
import { isValidSolanaAddress } from "../lib/solana";

export const LAMPORTS_PER_SOL = 1_000_000_000;
export type SolanaCluster = "mainnet-beta" | "devnet";

const HOSTS: Record<SolanaCluster, string> = {
  "mainnet-beta": "https://mainnet.helius-rpc.com/",
  devnet: "https://devnet.helius-rpc.com/",
};

// ---------- Result types ----------

export interface SolBalance {
  lamports: number;
  sol: number;
}

export interface FungibleToken {
  mint: string;
  name: string;
  symbol: string;
  decimals: number;
  /** Raw amount (integer, as a string to keep precision). */
  rawAmount: string;
  /** Amount in normal units (rawAmount / 10^decimals). */
  amount: number;
  tokenProgram: string | null;
  imageUrl: string | null;
  /** Helius price (only for the top ~10k tokens). Sabi prices with CoinGecko; this is a fallback. */
  priceUsd: number | null;
}

export interface WalletAssets {
  owner: string;
  sol: SolBalance;
  tokens: FungibleToken[];
}

export interface MintAuthorities {
  mint: string;
  program: "spl-token" | "spl-token-2022";
  decimals: number;
  supply: string;
  /** Who can still create new tokens (null = nobody, mint authority OFF). */
  mintAuthority: string | null;
  /** Who can freeze holders' tokens (null = nobody, freeze authority OFF). */
  freezeAuthority: string | null;
  /** Token-2022 extensions that matter for safety (all null/false for classic tokens). */
  extensions: {
    /** Someone who can move or burn anybody's tokens. */
    permanentDelegate: string | null;
    /** A program that runs on every transfer (can block selling). */
    transferHookProgram: string | null;
    /** Fee taken on every transfer, in basis points (100 = 1%). */
    transferFeeBps: number | null;
    names: string[];
  };
}

/**
 * What an address is on Solana: a normal wallet (owned by the System Program), a token mint, a
 * token account (holds one token for a wallet), "empty" (no account yet: a new wallet that never
 * got SOL, or a typo-free but unused address), or something else (a program, a pool…).
 */
export type AccountKind = "wallet" | "token_mint" | "token_account" | "empty" | "other";

export const SYSTEM_PROGRAM = "11111111111111111111111111111111";

export type ConfirmationStatus = "processed" | "confirmed" | "finalized" | "failed" | "timeout";

/** A landed transaction, as much of it as Sabi checks (getTransaction, "json" encoding). */
export interface LandedTransaction {
  signature: string;
  slot: number | null;
  /** Account keys written in the message (signers first; key 0 pays the fee). */
  accountKeys: string[];
  /** The on-chain error, or null when it succeeded. */
  err: unknown;
  fee: number;
  logMessages: string[];
  preBalances: number[];
  postBalances: number[];
  preTokenBalances: TokenBalance[];
  postTokenBalances: TokenBalance[];
}

export interface TokenBalance {
  accountIndex: number;
  mint: string;
  owner: string | null;
  /** Raw amount (integer string). */
  amount: string;
  decimals: number;
}

export interface Confirmation {
  status: ConfirmationStatus;
  slot: number | null;
  /** The on-chain error when status = failed. */
  error: unknown;
}

// ---------- Errors ----------

export class HeliusError extends Error {
  constructor(
    message: string,
    /** HTTP status (0 = network/timeout, 200 with an RPC error). */
    readonly status: number,
    /** JSON-RPC error code, e.g. -32602 for bad params. */
    readonly code?: number,
  ) {
    super(message);
    this.name = "HeliusError";
  }

  get retryable(): boolean {
    if (this.status === 0 || this.status === 429 || this.status >= 500) return true;
    // -32005 node is behind / rate limited, -32004 block not available yet
    return this.code === -32005 || this.code === -32004;
  }
}

// ---------- Client ----------

export interface HeliusOptions {
  apiKey: string;
  cluster?: SolanaCluster;
  /** Full RPC URL override (tests, or the public RPC). When set, apiKey is not added. */
  rpcUrl?: string;
  timeoutMs?: number;
  maxRetries?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Called with every successful RPC result (method, raw JSON). The smoke route uses it for fixtures. */
  onResponse?: (method: string, body: unknown) => void;
}

export class HeliusClient {
  readonly cluster: SolanaCluster;
  private readonly url: string;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private nextId = 1;

  constructor(private readonly opts: HeliusOptions) {
    this.cluster = opts.cluster ?? "mainnet-beta";
    if (opts.rpcUrl) this.url = opts.rpcUrl;
    else {
      const u = new URL(HOSTS[this.cluster]);
      u.searchParams.set("api-key", opts.apiKey);
      this.url = u.toString();
    }
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.now = opts.now ?? Date.now;
  }

  /** SOL balance of a wallet. */
  async getSolBalance(owner: string): Promise<SolBalance> {
    const res = await this.rpc<{ value: number }>("getBalance", [address(owner)]);
    return toSol(res.value);
  }

  /** A recent blockhash, needed to build a transaction (it expires after about a minute). */
  async getLatestBlockhash(): Promise<{ blockhash: string; lastValidBlockHeight: number }> {
    const res = await this.rpc<{ value: { blockhash: string; lastValidBlockHeight: number } }>(
      "getLatestBlockhash",
      [{ commitment: "confirmed" }],
    );
    if (!isValidSolanaAddress(res.value?.blockhash ?? "")) {
      throw new HeliusError("Bad blockhash from Solana", 502);
    }
    return res.value;
  }

  /**
   * SOL + every token a wallet holds (DAS getAssetsByOwner with fungible tokens and native balance).
   * Reads up to `maxPages` pages of `limit` assets (NFTs count towards the page size too).
   */
  async getFungibleAssets(
    owner: string,
    opts: { limit?: number; maxPages?: number } = {},
  ): Promise<WalletAssets> {
    const ownerAddress = address(owner);
    const limit = Math.min(Math.max(1, Math.floor(opts.limit ?? 1000)), 1000);
    const maxPages = Math.max(1, Math.floor(opts.maxPages ?? 5));
    const items: NonNullable<DasAssetsResult["items"]> = [];
    let native: DasAssetsResult["nativeBalance"];
    for (let page = 1; page <= maxPages; page++) {
      const res = await this.rpc<DasAssetsResult>("getAssetsByOwner", {
        ownerAddress,
        page,
        limit,
        options: { showFungible: true, showNativeBalance: true, showZeroBalance: false },
      });
      if (page === 1) native = res.nativeBalance;
      const got = res.items ?? [];
      items.push(...got);
      // A short page is the last one (count raw items, not just the tokens we keep).
      if (got.length < limit) break;
    }
    const tokens: FungibleToken[] = [];
    for (const item of items) {
      const t = item.token_info;
      if (!t || (item.interface !== "FungibleToken" && item.interface !== "FungibleAsset"))
        continue;
      const decimals = Number(t.decimals ?? 0);
      const rawAmount = String(t.balance ?? "0");
      if (rawAmount === "0") continue;
      tokens.push({
        mint: item.id,
        name: item.content?.metadata?.name?.trim() ?? "",
        symbol: (t.symbol ?? item.content?.metadata?.symbol ?? "").trim(),
        decimals,
        rawAmount,
        amount: Number(rawAmount) / 10 ** decimals,
        tokenProgram: t.token_program ?? null,
        imageUrl: httpUrl(item.content?.links?.image),
        priceUsd: finite(t.price_info?.price_per_token),
      });
    }
    return {
      owner,
      sol: toSol(Number(native?.lamports ?? 0)),
      tokens,
    };
  }

  /** Tells a wallet address from a token address (and others) before saving or checking it. */
  async getAccountKind(addr: string): Promise<AccountKind> {
    const res = await this.rpc<{ value: ParsedAccount | null }>("getAccountInfo", [
      address(addr),
      { encoding: "jsonParsed", commitment: "confirmed" },
    ]);
    const acc = res.value;
    if (!acc) return "empty";
    if (acc.owner === SYSTEM_PROGRAM) return "wallet";
    const parsed = typeof acc.data === "object" && !Array.isArray(acc.data) ? acc.data : null;
    if (parsed?.parsed?.type === "mint") return "token_mint";
    if (parsed?.parsed?.type === "account") return "token_account";
    return "other";
  }

  /** Reads the token mint itself: mint/freeze authority and risky Token-2022 extensions. */
  async getMintAuthorities(mint: string): Promise<MintAuthorities> {
    const res = await this.rpc<{ value: ParsedAccount | null }>("getAccountInfo", [
      address(mint),
      { encoding: "jsonParsed", commitment: "confirmed" },
    ]);
    const acc = res.value;
    if (!acc) throw new HeliusError("Token not found on Solana", 404);
    const parsed = typeof acc.data === "object" && !Array.isArray(acc.data) ? acc.data : null;
    if (!parsed || parsed.parsed?.type !== "mint") {
      throw new HeliusError("This address is not a token mint", 400);
    }
    const info = parsed.parsed.info;
    const ext = info.extensions ?? [];
    const find = (name: string) => ext.find((e) => e.extension === name)?.state;
    const fee = find("transferFeeConfig") as TransferFeeConfig | undefined;
    return {
      mint,
      program: parsed.program === "spl-token-2022" ? "spl-token-2022" : "spl-token",
      decimals: info.decimals,
      supply: info.supply,
      mintAuthority: info.mintAuthority ?? null,
      freezeAuthority: info.freezeAuthority ?? null,
      extensions: {
        permanentDelegate:
          (find("permanentDelegate") as { delegate?: string | null } | undefined)?.delegate ?? null,
        transferHookProgram:
          (find("transferHook") as { programId?: string | null } | undefined)?.programId ?? null,
        transferFeeBps: fee ? await this.currentFeeBps(fee) : null,
        names: ext.map((e) => e.extension),
      },
    };
  }

  /** The newer fee only applies from its epoch on; before that the older fee is charged. */
  private async currentFeeBps(fee: TransferFeeConfig): Promise<number> {
    const older = fee.olderTransferFee?.transferFeeBasisPoints ?? 0;
    const newer = fee.newerTransferFee?.transferFeeBasisPoints ?? older;
    const from = Number(fee.newerTransferFee?.epoch ?? 0);
    if (older === newer) return newer;
    const { epoch } = await this.rpc<{ epoch: number }>("getEpochInfo", [
      { commitment: "confirmed" },
    ]);
    return epoch >= from ? newer : older;
  }

  /** Sends a transaction the user already signed (base64). Returns its signature. */
  async sendRawTransaction(
    signedTxBase64: string,
    opts: { skipPreflight?: boolean } = {},
  ): Promise<string> {
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(signedTxBase64)) {
      throw new HeliusError("Transaction must be base64", 400);
    }
    return this.rpc<string>("sendTransaction", [
      signedTxBase64,
      {
        encoding: "base64",
        skipPreflight: opts.skipPreflight ?? false,
        preflightCommitment: "confirmed",
        maxRetries: 3,
      },
    ]);
  }

  /**
   * Runs a transaction without sending it (no signature needed, latest blockhash swapped in).
   * Tells how much compute it uses and whether it would fail, e.g. for lack of funds.
   */
  async simulateTransaction(
    txBase64: string,
  ): Promise<{ err: unknown; unitsConsumed: number | null; logs: string[] }> {
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(txBase64)) {
      throw new HeliusError("Transaction must be base64", 400);
    }
    const res = await this.rpc<{
      value?: { err?: unknown; unitsConsumed?: number; logs?: unknown[] | null };
    }>("simulateTransaction", [
      txBase64,
      {
        encoding: "base64",
        sigVerify: false,
        replaceRecentBlockhash: true,
        commitment: "confirmed",
      },
    ]);
    const v = res.value ?? {};
    return {
      err: v.err ?? null,
      unitsConsumed: typeof v.unitsConsumed === "number" ? v.unitsConsumed : null,
      logs: Array.isArray(v.logs) ? v.logs.map(String) : [],
    };
  }

  /** Waits until a transaction is confirmed, fails, or the time runs out. */
  async confirmSignature(
    signature: string,
    opts: { timeoutMs?: number; pollMs?: number; until?: "confirmed" | "finalized" } = {},
  ): Promise<Confirmation> {
    if (!/^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(signature)) {
      throw new HeliusError("Not a transaction signature", 400);
    }
    const deadline = this.now() + (opts.timeoutMs ?? 60_000);
    const until = opts.until ?? "confirmed";
    let last: Confirmation = { status: "timeout", slot: null, error: null };
    for (;;) {
      const res = await this.rpc<{ value: (SignatureStatus | null)[] }>("getSignatureStatuses", [
        [signature],
        { searchTransactionHistory: true },
      ]);
      const s = res.value?.[0];
      if (s) {
        if (s.err) return { status: "failed", slot: s.slot ?? null, error: s.err };
        const status = s.confirmationStatus ?? "processed";
        last = { status, slot: s.slot ?? null, error: null };
        if (status === "finalized" || (until === "confirmed" && status === "confirmed")) {
          return last;
        }
      }
      if (this.now() >= deadline) return { ...last, status: "timeout" };
      await this.sleep(opts.pollMs ?? 2_000);
    }
  }

  /**
   * Reads a landed transaction. null while the RPC doesn't have it yet (just after confirmation it
   * can take a moment), so callers retry a few times.
   */
  async getTransaction(signature: string): Promise<LandedTransaction | null> {
    if (!/^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(signature)) {
      throw new HeliusError("Not a transaction signature", 400);
    }
    const res = await this.rpc<RawTransaction | null>("getTransaction", [
      signature,
      { encoding: "json", commitment: "confirmed", maxSupportedTransactionVersion: 0 },
    ]);
    if (!res?.transaction?.message || !res.meta) return null;
    const keys = res.transaction.message.accountKeys;
    const nums = (a: unknown): number[] => (Array.isArray(a) ? a.map((n) => Number(n)) : []);
    const tokens = (a: RawTokenBalance[] | undefined): TokenBalance[] =>
      (a ?? []).map((b) => ({
        accountIndex: Number(b.accountIndex),
        mint: String(b.mint ?? ""),
        owner: typeof b.owner === "string" ? b.owner : null,
        amount: String(b.uiTokenAmount?.amount ?? "0"),
        decimals: Number(b.uiTokenAmount?.decimals ?? 0),
      }));
    return {
      signature,
      slot: typeof res.slot === "number" ? res.slot : null,
      accountKeys: Array.isArray(keys) ? keys.map(String) : [],
      err: res.meta.err ?? null,
      fee: Number(res.meta.fee ?? 0),
      logMessages: Array.isArray(res.meta.logMessages) ? res.meta.logMessages.map(String) : [],
      preBalances: nums(res.meta.preBalances),
      postBalances: nums(res.meta.postBalances),
      preTokenBalances: tokens(res.meta.preTokenBalances),
      postTokenBalances: tokens(res.meta.postTokenBalances),
    };
  }

  // ---------- JSON-RPC ----------

  private async rpc<T>(method: string, params: unknown): Promise<T> {
    const maxRetries = this.opts.maxRetries ?? 2;
    const body = JSON.stringify({ jsonrpc: "2.0", id: this.nextId++, method, params });
    for (let attempt = 0; ; attempt++) {
      const started = this.now();
      let error: HeliusError;
      try {
        const res = await fetch(this.url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body,
          signal: AbortSignal.timeout(this.opts.timeoutMs ?? 10_000),
        });
        const json = parseRpc<T>(await res.text().catch(() => ""));
        log.info("helius_call", { method, status: res.status, ms: this.now() - started });
        if (res.ok && json && json.error === undefined && "result" in json) {
          this.opts.onResponse?.(method, json);
          return json.result as T;
        }
        const msg = json?.error?.message ?? `Helius error ${res.status}`;
        error = new HeliusError(scrub(msg), res.ok ? 200 : res.status, json?.error?.code);
      } catch (err) {
        // Only the error name: some runtimes put the request URL (with the key) in the message.
        error = new HeliusError(err instanceof Error ? err.name : "Network error", 0);
      }
      if (!error.retryable || attempt >= maxRetries) throw error;
      const delay = Math.min(500 * 2 ** attempt, 4_000);
      log.warn("helius_retry", { method, status: error.status, code: error.code, attempt });
      await this.sleep(delay);
    }
  }
}

/** Client for the Worker: key from Cloudflare secrets, cluster from SOLANA_CLUSTER. */
export function heliusFromEnv(
  env: Env,
  cluster?: SolanaCluster,
  extra: Omit<HeliusOptions, "apiKey" | "cluster" | "rpcUrl"> = {},
): HeliusClient {
  const { HELIUS_API_KEY } = requireSecrets(env, ["HELIUS_API_KEY"]);
  const c = cluster ?? (String(env.SOLANA_CLUSTER) === "devnet" ? "devnet" : "mainnet-beta");
  return new HeliusClient({ ...extra, apiKey: HELIUS_API_KEY, cluster: c });
}

// ---------- Helpers ----------

function address(a: string): string {
  const s = a.trim();
  if (!isValidSolanaAddress(s)) throw new HeliusError("Not a Solana address", 400);
  return s;
}

function toSol(lamports: number): SolBalance {
  return { lamports, sol: lamports / LAMPORTS_PER_SOL };
}

function finite(v: unknown): number | null {
  const n = typeof v === "number" ? v : Number(v);
  return v !== null && v !== undefined && v !== "" && Number.isFinite(n) ? n : null;
}

function httpUrl(v: unknown): string | null {
  return typeof v === "string" && /^https?:\/\//.test(v) ? v : null;
}

/** Removes anything that looks like our URL or key from an upstream message. */
function scrub(msg: string): string {
  return msg.replace(/https?:\/\/\S+/g, "[url]").replace(/api-key=[^&\s]+/gi, "api-key=[redacted]");
}

/**
 * JSON.parse turns integers above 2^53 into rounded numbers, and token amounts can be that big.
 * Amount fields are quoted first so they stay exact strings.
 */
function parseRpc<T>(text: string): RpcResponse<T> | null {
  try {
    return JSON.parse(
      text.replace(/"(balance|lamports|supply)":\s*(\d{16,})/g, '"$1":"$2"'),
    ) as RpcResponse<T>;
  } catch {
    return null;
  }
}

// ---------- Raw shapes ----------

interface RpcResponse<T> {
  jsonrpc: "2.0";
  id: number;
  result?: T;
  error?: { code: number; message: string; data?: unknown };
}

interface DasAssetsResult {
  total?: number;
  items?: {
    id: string;
    interface?: string;
    content?: { metadata?: { name?: string; symbol?: string }; links?: { image?: string } };
    token_info?: {
      symbol?: string;
      balance?: number | string;
      decimals?: number;
      token_program?: string;
      price_info?: { price_per_token?: number; total_price?: number; currency?: string };
    };
  }[];
  nativeBalance?: { lamports?: number | string; price_per_sol?: number; total_price?: number };
}

interface TransferFeeConfig {
  olderTransferFee?: { epoch?: number; transferFeeBasisPoints?: number };
  newerTransferFee?: { epoch?: number; transferFeeBasisPoints?: number };
}

interface ParsedAccount {
  lamports: number | string;
  owner: string;
  data:
    | [string, string]
    | {
        program?: string;
        parsed?: {
          type?: string;
          info: {
            decimals: number;
            supply: string;
            mintAuthority?: string | null;
            freezeAuthority?: string | null;
            extensions?: { extension: string; state?: unknown }[];
          };
        };
      };
}

interface RawTokenBalance {
  accountIndex?: number;
  mint?: string;
  owner?: string;
  uiTokenAmount?: { amount?: string; decimals?: number };
}

interface RawTransaction {
  slot?: number;
  transaction?: { message?: { accountKeys: string[] } };
  meta?: {
    err?: unknown;
    fee?: number;
    logMessages?: string[] | null;
    preBalances?: number[];
    postBalances?: number[];
    preTokenBalances?: RawTokenBalance[];
    postTokenBalances?: RawTokenBalance[];
  } | null;
}

interface SignatureStatus {
  slot?: number;
  err: unknown;
  confirmationStatus?: "processed" | "confirmed" | "finalized";
}
