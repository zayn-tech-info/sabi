import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAction, getAction } from "../src/actions/store";
import { runTool, type ToolContext } from "../src/brain/tools";
import { SOL_MINT, type CoinGeckoClient } from "../src/clients/coingecko";
import type { HeliusClient } from "../src/clients/helius";
import { JupiterClient, JupiterError } from "../src/clients/jupiter";
import { app } from "../src/index";
import { base58Decode, base58Encode, verifyEd25519 } from "../src/lib/solana";
import {
  COMPUTE_BUDGET_PROGRAM_ID,
  MEMO_PROGRAM_ID,
  SYSTEM_PROGRAM_ID,
  buildPracticeMessage,
  decompileV0Message,
  describeMessage,
  encodeLength,
  parseTransaction,
  readMessage,
  serializeTransaction,
  signerIndex,
  toBase64,
} from "../src/lib/solanaTx";
import { USDC_MINT } from "../src/safety/config";
import { createSwapLink } from "../src/swap/env";
import { JUPITER_PROGRAM_ID, receivedRaw, swapResultText } from "../src/swap/execute";
import { guardLimits, swapMode, type SwapDeps, type SwapPayload } from "../src/swap/prepare";

const BASE = "https://sabi.gift-card-balance-checker.workers.dev";
const ORIGIN = new URL(BASE).origin;
const RISKY = "9D45aLoVt6eVoRq7119kKp28Msg7AQh8E7T7VRZJpump";
const BLOCKHASH = base58Encode(new Uint8Array(32).fill(7));

// ₦5,000 of USDC at ₦1,600/$ = 3.125 USDC; SOL at $150 → the market gives 0.0208333 SOL.
const RATE = 1600;
const PRICES: Record<string, number> = { [USDC_MINT]: 1, [SOL_MINT]: 150, [RISKY]: 0.001 };
const FAIR_OUT = "20800000"; // 0.0208 SOL, 0.16% under the market
const BAD_OUT = "18000000"; // 13.6% under: the guard must block it

// ---------- Helpers ----------

async function makeWallet() {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const raw = new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer);
  return {
    address: base58Encode(raw),
    sign: async (bytes: Uint8Array) =>
      new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, pair.privateKey, bytes)),
  };
}

async function makeUser(language = "en"): Promise<string> {
  const id = crypto.randomUUID();
  await env.DB.prepare("INSERT INTO users (id, wa_id, language, created_at) VALUES (?, ?, ?, ?)")
    .bind(id, `234${Math.floor(1e9 + Math.random() * 9e9)}`, language, Date.now())
    .run();
  return id;
}

const src = (endpoint: string) => ({
  provider: "coingecko" as const,
  endpoint,
  fetchedAt: Date.now(),
  cached: false,
});

/** A CoinGecko stand-in with just what prepare_swap and the scam check use. */
function fakeCg(): CoinGeckoClient {
  const token = (mint: string) => ({
    address: mint,
    name: mint === RISKY ? "Rug Coin" : mint === SOL_MINT ? "Wrapped SOL" : "USD Coin",
    symbol: mint === RISKY ? "RUG" : mint === SOL_MINT ? "SOL" : "USDC",
    decimals: mint === RISKY ? 6 : null,
    imageUrl: null,
    coingeckoCoinId: null,
    priceUsd: PRICES[mint] ?? null,
    fdvUsd: null,
    marketCapUsd: null,
    totalReserveUsd: null,
    volume24hUsd: null,
    topPools: [],
  });
  return {
    getNgnRate: async () => ({ data: RATE, source: src("/exchange_rates") }),
    getOnchainToken: async (mint: string) => ({ data: token(mint), source: src("/tokens") }),
    getOnchainPrices: async (mints: string[]) => ({
      data: Object.fromEntries(mints.map((m) => [m, { priceUsd: PRICES[m] ?? null }])),
      source: src("/token_price"),
    }),
    // A token with no pool and a mint authority: the scam check says 🔴.
    getTokenInfo: async (mint: string) => ({
      data: {
        ...token(mint),
        websites: [],
        twitterHandle: null,
        telegramHandle: null,
        discordUrl: null,
        gtScore: 5,
        gtVerified: false,
        categories: [],
        holders: { count: 10, top10Pct: 95, top11to20Pct: 1, top21to40Pct: 1, restPct: 3 },
        mintAuthority: true,
        freezeAuthority: true,
        isHoneypot: true,
        developerHoldingPct: null,
      },
      source: src("/info"),
    }),
    getTopHolders: async () => ({ data: { holders: [] }, source: src("/top_holders") }),
    getTokenPools: async () => ({ data: [], source: src("/pools") }),
    searchTokens: async () => ({ data: { coins: [], pools: [] }, source: src("/search") }),
  } as unknown as CoinGeckoClient;
}

function fakeJupiter(outAmount = FAIR_OUT, impact = 0.02) {
  const calls: Record<string, unknown>[] = [];
  const jupiter = {
    order: async (q: { inputMint: string; outputMint: string; amount: bigint }) => {
      calls.push(q);
      return {
        inputMint: q.inputMint,
        outputMint: q.outputMint,
        inAmount: q.amount.toString(),
        outAmount,
        priceImpactPct: impact,
        slippageBps: 50,
        feeBps: 2,
        router: "metis",
        requestId: "req-1",
        transaction: null,
        lastValidBlockHeight: null,
        errorCode: null,
        errorMessage: null,
      };
    },
  } as unknown as JupiterClient;
  return { jupiter, calls };
}

function swapCtx(opts: {
  wallet?: string | null;
  outAmount?: string;
  devnetSol?: number;
  mode?: "practice" | "live";
  heliusAssets?: { sol: number; tokens: { mint: string; amount: number }[] };
}) {
  const { jupiter, calls } = fakeJupiter(opts.outAmount);
  const links: SwapPayload[] = [];
  const swap: SwapDeps = {
    mode: opts.mode ?? "practice",
    jupiter,
    practiceRpc: {
      getSolBalance: async () => ({ lamports: 0, sol: opts.devnetSol ?? 2 }),
    } as unknown as HeliusClient,
    createLink: async (payload) => {
      links.push(payload);
      return {
        phoneLink: "https://phantom.com/ul/browse/x",
        computerLink: `${BASE}/a/x`,
        expiresInMinutes: 10,
      };
    },
  };
  const helius = opts.heliusAssets
    ? ({
        getFungibleAssets: async () => ({
          owner: "x",
          sol: { lamports: 0, sol: opts.heliusAssets!.sol },
          tokens: opts.heliusAssets!.tokens,
        }),
      } as unknown as HeliusClient)
    : null;
  const ctx: ToolContext = {
    cg: fakeCg(),
    helius,
    linkedWallet:
      opts.wallet === undefined ? base58Encode(new Uint8Array(32).fill(3)) : opts.wallet,
    swap,
  };
  return { ctx, links, calls };
}

const SWAP = { from: "USDC", to: "SOL", amount: 5000, amountCurrency: "NGN" };

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

// ---------- Transaction format ----------

describe("solana transaction format", () => {
  it("encodes compact lengths", () => {
    expect(encodeLength(0)).toEqual([0]);
    expect(encodeLength(127)).toEqual([0x7f]);
    expect(encodeLength(128)).toEqual([0x80, 0x01]);
    expect(encodeLength(16384)).toEqual([0x80, 0x80, 0x01]);
  });

  it("builds the practice transaction: one signer, a self-transfer and a memo", () => {
    const payer = base58Encode(new Uint8Array(32).fill(9));
    const message = buildPracticeMessage({
      payer,
      lamports: 1000n,
      memo: "Sabi practice",
      recentBlockhash: BLOCKHASH,
    });
    const m = readMessage(message);
    expect(m).toEqual({
      version: "legacy",
      requiredSignatures: 1,
      accountKeys: [payer, SYSTEM_PROGRAM_ID, MEMO_PROGRAM_ID],
    });
    const tx = parseTransaction(serializeTransaction([new Uint8Array(64)], message));
    expect(tx.message).toEqual(message);
    expect(signerIndex(tx, payer)).toBe(0);
    expect(signerIndex(tx, SYSTEM_PROGRAM_ID)).toBe(-1); // listed, but not a signer
    expect(new TextDecoder().decode(message.slice(-13))).toBe("Sabi practice");
  });

  it("describes a message for the logs: keys, blockhash, programs called", () => {
    const payer = base58Encode(new Uint8Array(32).fill(3));
    const m = buildPracticeMessage({
      payer,
      lamports: 1000n,
      memo: "hi",
      recentBlockhash: BLOCKHASH,
    });
    expect(describeMessage(m)).toEqual({
      version: "legacy",
      keyCount: 3,
      recentBlockhash: BLOCKHASH,
      programs: [SYSTEM_PROGRAM_ID, MEMO_PROGRAM_ID],
    });
  });

  it("reads a version 0 message and refuses broken ones", () => {
    const signer = new Uint8Array(32).fill(1);
    const v0 = new Uint8Array([
      0x80,
      1,
      0,
      1,
      ...encodeLength(2),
      ...signer,
      ...new Uint8Array(32).fill(2),
      ...new Uint8Array(32),
      0,
      0,
    ]);
    expect(readMessage(v0)).toMatchObject({ version: 0, requiredSignatures: 1 });
    expect(() => readMessage(new Uint8Array([0x81, 1, 0, 0]))).toThrow("version");
    expect(() => parseTransaction(new Uint8Array([1, 2, 3]))).toThrow();
    // A message that wants 2 signatures with only 1 slot.
    const two = new Uint8Array([
      2,
      0,
      0,
      ...encodeLength(2),
      ...signer,
      ...signer,
      ...new Uint8Array(32),
      0,
    ]);
    expect(() => parseTransaction(serializeTransaction([new Uint8Array(64)], two))).toThrow();
  });
});

// ---------- Jupiter client ----------

describe("JupiterClient", () => {
  it("asks for a quote and reads it (key in x-api-key, never in the URL)", async () => {
    let seen: Request | null = null;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      seen = new Request(String(input), init);
      return Response.json({
        inAmount: "1000000",
        outAmount: "15550597",
        priceImpactPct: "-0.0003",
        priceImpact: -0.03,
        slippageBps: 0,
        feeBps: 2,
        router: "metis",
        requestId: "abc",
        transaction: null,
      });
    });
    const order = await new JupiterClient({ apiKey: "jup-key" }).order({
      inputMint: USDC_MINT,
      outputMint: SOL_MINT,
      amount: 1_000_000n,
    });
    expect(order).toMatchObject({
      inAmount: "1000000",
      outAmount: "15550597",
      priceImpactPct: -0.03,
      requestId: "abc",
      transaction: null,
    });
    const req = seen as unknown as Request;
    expect(new URL(req.url).pathname).toBe("/swap/v2/order");
    expect(new URL(req.url).searchParams.get("amount")).toBe("1000000");
    expect(req.url).not.toContain("jup-key");
    expect(req.headers.get("x-api-key")).toBe("jup-key");
  });

  it("throws a JupiterError when there is no route or the service fails", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      Response.json({ error: "No route" }, { status: 400 }),
    );
    const jup = new JupiterClient();
    await expect(
      jup.order({ inputMint: USDC_MINT, outputMint: SOL_MINT, amount: 1n }),
    ).rejects.toBeInstanceOf(JupiterError);
    await expect(
      jup.order({ inputMint: USDC_MINT, outputMint: SOL_MINT, amount: 0n }),
    ).rejects.toThrow("more than zero");
  });
});

// ---------- prepare_swap ----------

describe("prepare_swap tool", () => {
  it("₦5,000 of USDC → SOL: amount in tokens, fair price, a practice link", async () => {
    const { ctx, links, calls } = swapCtx({});
    const r = await runTool("prepare_swap", SWAP, ctx);
    expect(r.ok).toBe(true);
    expect(calls[0]).toMatchObject({
      inputMint: USDC_MINT,
      outputMint: SOL_MINT,
      amount: 3_125_000n,
    });
    expect(r.data).toMatchObject({
      pay: "3.125 USDC",
      payNgn: "₦5,000",
      getAbout: "0.0208 SOL",
      priceCheck: "✅ fair (0.2% from market)",
      mode: "practice",
      phoneLink: "https://phantom.com/ul/browse/x",
    });
    expect((r.data as { practice?: string }).practice).toContain("No real money");
    expect(links[0]).toMatchObject({
      mode: "practice",
      inRaw: "3125000",
      from: { decimals: 6 },
      to: { decimals: 9 },
    });
  });

  it("blocks a forced bad quote and makes no link", async () => {
    const { ctx, links } = swapCtx({ outAmount: BAD_OUT });
    const r = await runTool("prepare_swap", SWAP, ctx);
    expect(r).toMatchObject({ ok: false, error: "price_blocked" });
    expect((r.data as { priceCheck: string }).priceCheck).toContain("⛔");
    expect(links).toHaveLength(0);
  });

  it("refuses to buy a 🔴 token", async () => {
    const { ctx, links } = swapCtx({});
    const r = await runTool("prepare_swap", { ...SWAP, to: RISKY }, ctx);
    expect(r).toMatchObject({ ok: false, error: "token_red", data: { verdict: "🔴" } });
    expect(links).toHaveLength(0);
  });

  it("needs a linked wallet, an amount and devnet SOL (practice)", async () => {
    expect(await runTool("prepare_swap", SWAP, swapCtx({ wallet: null }).ctx)).toMatchObject({
      error: "no_wallet",
    });
    expect(await runTool("prepare_swap", { ...SWAP, amount: 0 }, swapCtx({}).ctx)).toMatchObject({
      error: "bad_amount",
    });
    expect(await runTool("prepare_swap", SWAP, swapCtx({ devnetSol: 0 }).ctx)).toMatchObject({
      error: "no_devnet_sol",
    });
    expect(await runTool("prepare_swap", { ...SWAP, to: "USDC" }, swapCtx({}).ctx)).toMatchObject({
      error: "same_token",
    });
  });

  it("live: checks the real balance and keeps 0.01 SOL for fees", async () => {
    const poor = swapCtx({
      mode: "live",
      heliusAssets: { sol: 1, tokens: [{ mint: USDC_MINT, amount: 2 }] },
    });
    expect(await runTool("prepare_swap", SWAP, poor.ctx)).toMatchObject({ error: "not_enough" });
    const noFee = swapCtx({
      mode: "live",
      heliusAssets: { sol: 0.005, tokens: [{ mint: USDC_MINT, amount: 10 }] },
    });
    expect(await runTool("prepare_swap", SWAP, noFee.ctx)).toMatchObject({ error: "no_fee_sol" });
    // SOL → USDC: ₦5,000 = 0.0208 SOL, plus the 0.01 reserve.
    const solSwap = { from: "SOL", to: "USDC", amount: 5000, amountCurrency: "NGN" };
    const tight = swapCtx({ mode: "live", heliusAssets: { sol: 0.025, tokens: [] } });
    expect(await runTool("prepare_swap", solSwap, tight.ctx)).toMatchObject({
      error: "not_enough",
    });
    const ok = swapCtx({
      mode: "live",
      outAmount: "3120000",
      heliusAssets: { sol: 0.05, tokens: [] },
    });
    const r = await runTool("prepare_swap", solSwap, ok.ctx);
    expect(r).toMatchObject({ ok: true, data: { mode: "live" } });
    expect((r.data as Record<string, unknown>).practice).toBeUndefined();
  });

  it("reads the mode and guard limits from settings (anything but live is practice)", () => {
    expect(swapMode({ SWAP_MODE: "live" })).toBe("live");
    expect(swapMode({ SWAP_MODE: "practice" })).toBe("practice");
    expect(swapMode({})).toBe("practice");
    expect(guardLimits({ PRICE_GUARD_WARN_PCT: "1.5", PRICE_GUARD_BLOCK_PCT: "5" })).toEqual({
      fairPct: 1.5,
      blockPct: 5,
    });
    expect(guardLimits({ PRICE_GUARD_WARN_PCT: "9", PRICE_GUARD_BLOCK_PCT: "5" })).toEqual({
      fairPct: 1.5,
      blockPct: 5,
    });
  });
});

// ---------- Approve page API ----------

interface Apis {
  sentTx: string[];
  whatsapp: string[];
  executed: { signedTransaction: string; requestId: string }[];
  orders: URLSearchParams[];
  builds: URLSearchParams[];
  /** Which RPC (devnet or mainnet) answered which method. */
  rpc: string[];
}

// What Jupiter's /build answers: a compute price, the swap (one pool loaded from a lookup table).
const LOOKUP_TABLE = base58Encode(new Uint8Array(32).fill(9));
const POOL = base58Encode(new Uint8Array(32).fill(11));
const ORACLE = base58Encode(new Uint8Array(32).fill(12));
const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

function buildResponse(taker: string, amount: string, outAmount: string) {
  const ix = (programId: string, accounts: [string, boolean, boolean][], data: number[]) => ({
    programId,
    accounts: accounts.map(([pubkey, isSigner, isWritable]) => ({ pubkey, isSigner, isWritable })),
    data: toBase64(Uint8Array.from(data)),
  });
  return {
    inAmount: amount,
    outAmount,
    otherAmountThreshold: String((BigInt(outAmount) * 99n) / 100n),
    slippageBps: 100,
    priceImpactPct: "0.0002",
    computeBudgetInstructions: [ix(COMPUTE_BUDGET_PROGRAM_ID, [], [3, 16, 39, 0, 0, 0, 0, 0, 0])],
    setupInstructions: [],
    swapInstruction: ix(
      JUPITER_PROGRAM_ID,
      [
        [taker, true, true],
        [POOL, false, true],
        [ORACLE, false, false],
        [TOKEN_PROGRAM, false, false],
      ],
      [1, 2, 3],
    ),
    cleanupInstruction: null,
    otherInstructions: [],
    addressesByLookupTableAddress: { [LOOKUP_TABLE]: [ORACLE, POOL] },
    blockhashWithMetadata: { blockhash: Array(32).fill(7), lastValidBlockHeight: 99 },
  };
}

/** Jupiter, CoinGecko, Helius devnet and WhatsApp answered by fakes (through the global fetch). */
function fakeApis(
  opts: {
    outAmount?: string;
    liveTx?: string;
    confirm?: "confirmed" | "failed";
    /** What getTransaction answers (a transaction Phantom sent itself). */
    landed?: () => unknown;
    /** What mainnet's simulateTransaction answers for a live /build. */
    simulate?: { err: unknown; unitsConsumed?: number; logs?: string[] };
  } = {},
): Apis {
  const apis: Apis = { sentTx: [], whatsapp: [], executed: [], orders: [], builds: [], rpc: [] };
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.host === "api.jup.ag") {
      if (url.pathname.endsWith("/order")) {
        apis.orders.push(url.searchParams);
        const taker = url.searchParams.get("taker");
        return Response.json({
          inAmount: url.searchParams.get("amount"),
          outAmount: opts.outAmount ?? FAIR_OUT,
          priceImpact: 0.02,
          requestId: "req-live",
          transaction: taker ? (opts.liveTx ?? "") : null,
          ...(taker && !opts.liveTx ? { errorCode: 1, errorMessage: "Insufficient funds" } : {}),
        });
      }
      if (url.pathname.endsWith("/build")) {
        apis.builds.push(url.searchParams);
        return Response.json(
          buildResponse(
            url.searchParams.get("taker")!,
            url.searchParams.get("amount")!,
            opts.outAmount ?? FAIR_OUT,
          ),
        );
      }
      const body = JSON.parse(String(init?.body)) as {
        signedTransaction: string;
        requestId: string;
      };
      apis.executed.push(body);
      const sig = parseTransaction(
        Uint8Array.from(atob(body.signedTransaction), (c) => c.charCodeAt(0)),
      ).signatures[0]!;
      return Response.json({
        status: "Success",
        code: 0,
        signature: base58Encode(sig),
        outputAmountResult: "20790000",
      });
    }
    if (url.host === "pro-api.coingecko.com") {
      const mints = url.pathname.split("/").pop()!.split(",");
      return Response.json({
        data: {
          attributes: {
            token_prices: Object.fromEntries(mints.map((m) => [m, String(PRICES[m])])),
          },
        },
      });
    }
    if (url.host === "devnet.helius-rpc.com" || url.host === "mainnet.helius-rpc.com") {
      const rpc = JSON.parse(String(init?.body)) as {
        id: number;
        method: string;
        params: unknown[];
      };
      apis.rpc.push(`${url.host.split(".")[0]}:${rpc.method}`);
      if (rpc.method === "simulateTransaction") {
        return Response.json({
          jsonrpc: "2.0",
          id: rpc.id,
          result: {
            context: { slot: 1 },
            value: opts.simulate ?? { err: null, unitsConsumed: 200_000, logs: [] },
          },
        });
      }
      const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id: rpc.id, result });
      if (rpc.method === "getLatestBlockhash") {
        return reply({
          context: { slot: 1 },
          value: { blockhash: BLOCKHASH, lastValidBlockHeight: 99 },
        });
      }
      if (rpc.method === "sendTransaction") {
        const tx = rpc.params[0] as string;
        apis.sentTx.push(tx);
        const sig = parseTransaction(Uint8Array.from(atob(tx), (c) => c.charCodeAt(0)))
          .signatures[0]!;
        return reply(base58Encode(sig));
      }
      if (rpc.method === "getTransaction") return reply(opts.landed?.() ?? null);
      if (rpc.method === "getSignatureStatuses") {
        return reply({
          value: [
            opts.confirm === "failed"
              ? { slot: 5, err: { InstructionError: [0, "Custom"] } }
              : { slot: 5, err: null, confirmationStatus: "confirmed" },
          ],
        });
      }
    }
    if (url.host === "graph.facebook.com") {
      const body = JSON.parse(String(init?.body)) as { text: { body: string } };
      apis.whatsapp.push(body.text.body);
      return Response.json({ messages: [{ id: `wamid.OUT${apis.whatsapp.length}` }] });
    }
    return Response.json({ error: "unexpected" }, { status: 500 });
  });
  return apis;
}

function payloadFor(wallet: string, mode: "practice" | "live" = "practice"): SwapPayload {
  return {
    mode,
    wallet,
    from: { mint: USDC_MINT, symbol: "USDC", decimals: 6, priceUsd: 1 },
    to: { mint: SOL_MINT, symbol: "SOL", decimals: 9, priceUsd: 150 },
    inRaw: "3125000",
    ngnRate: RATE,
    summary: {
      pay: "3.13 USDC",
      payNgn: "₦5,000",
      getAbout: "0.0208 SOL",
      getNgn: "₦4,992",
      priceCheck: "✅ fair (0.2% from market)",
      wallet: "x…y",
    },
  };
}

function call(path: string, init: RequestInit = {}, e: Env = env) {
  return app.request(`${BASE}${path}`, init, e);
}
function post(path: string, body: unknown, e: Env = env) {
  return call(
    path,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: ORIGIN },
      body: JSON.stringify(body),
    },
    e,
  );
}

async function swapLink(wallet: string, mode: "practice" | "live" = "practice") {
  const userId = await makeUser();
  const link = await createSwapLink(env, userId, payloadFor(wallet, mode), Date.now());
  return { userId, token: link.token };
}

/** The one-time code /build put in the practice memo. */
async function builtNonce(token: string): Promise<string> {
  const lookup = await getAction(env.DB, token, Date.now());
  if (!lookup.ok) throw new Error("no action");
  return (lookup.action.payload as unknown as SwapPayload).built!.nonce!;
}

/** A landed devnet transaction as getTransaction returns it ("json" encoding). */
function landed(payer: string, nonce: string, err: unknown = null) {
  return {
    slot: 5,
    transaction: { message: { accountKeys: [payer, SYSTEM_PROGRAM_ID, MEMO_PROGRAM_ID] } },
    meta: {
      err,
      fee: 5000,
      logMessages: [
        `Program ${MEMO_PROGRAM_ID} invoke [1]`,
        `Program log: Memo (len 80): "Sabi practice swap: 3.13 USDC to SOL (devnet, no real money) #${nonce}"`,
      ],
      preBalances: [1_000_000_000, 1, 1],
      postBalances: [999_995_000, 1, 1],
      preTokenBalances: [],
      postTokenBalances: [],
    },
  };
}

/** The one-time code /build put in a live link's memo. */
async function liveNonce(token: string, e: Env): Promise<string | undefined> {
  const lookup = await getAction(e.DB, token, Date.now());
  if (!lookup.ok) throw new Error("no action");
  return (lookup.action.payload as unknown as SwapPayload).built?.nonce;
}

/** A landed mainnet swap (USDC → SOL): Jupiter ran, the memo, the SOL the wallet gained. */
function landedLive(payer: string, nonce: string, o: { jupiter?: boolean; gained?: number } = {}) {
  const fee = 10_000;
  const pre = 1_000_000_000;
  return {
    slot: 7,
    transaction: { message: { accountKeys: [payer, POOL, JUPITER_PROGRAM_ID, MEMO_PROGRAM_ID] } },
    meta: {
      err: null,
      fee,
      logMessages: [
        ...(o.jupiter === false ? [] : [`Program ${JUPITER_PROGRAM_ID} invoke [1]`]),
        `Program ${MEMO_PROGRAM_ID} invoke [1]`,
        `Program log: Memo (len 40): "Sabi swap: 3.13 USDC to SOL #${nonce}"`,
      ],
      preBalances: [pre, 1, 1, 1],
      postBalances: [pre + (o.gained ?? 20_790_000) - fee, 1, 1, 1],
      preTokenBalances: [],
      postTokenBalances: [],
    },
  };
}

describe("swap approve API (practice on devnet)", () => {
  it("shows the summary, builds for the linked wallet, checks the signature, sends and confirms", async () => {
    const w = await makeWallet();
    const { token, userId } = await swapLink(w.address);
    const apis = fakeApis();

    const page = (await (await call(`/api/actions/${token}`)).json()) as Record<string, unknown>;
    expect(page).toMatchObject({ kind: "swap", mode: "practice", summary: { payNgn: "₦5,000" } });
    expect(page).not.toHaveProperty("wallet");

    const built = await post(`/api/actions/${token}/build`, { publicKey: w.address });
    expect(built.status).toBe(200);
    const b = (await built.json()) as {
      message: string;
      transaction: string;
      priceCheck: string;
      mode: string;
    };
    expect(b).toMatchObject({ mode: "practice", priceCheck: "✅ fair (0.2% from market)" });
    const message = base58Decode(b.message)!;
    expect(readMessage(message).accountKeys[0]).toBe(w.address);
    // The whole unsigned transaction too, for wallets that sign transaction bytes.
    const unsigned = parseTransaction(Uint8Array.from(atob(b.transaction), (c) => c.charCodeAt(0)));
    expect(unsigned.message).toEqual(message);
    expect(unsigned.signatures[0]).toEqual(new Uint8Array(64));
    expect(apis.orders[0]!.get("taker")).toBeNull(); // practice: a quote only

    const signature = await w.sign(message);
    const res = await post(`/api/actions/${token}/submit`, {
      publicKey: w.address,
      signature: base58Encode(signature),
    });
    expect(res.status).toBe(200);
    const done = (await res.json()) as { status: string; explorerUrl: string };
    expect(done.status).toBe("confirmed");
    expect(done.explorerUrl).toBe(
      `https://solscan.io/tx/${base58Encode(signature)}?cluster=devnet`,
    );

    // The sent transaction carries the wallet's signature over the exact message.
    const sent = parseTransaction(Uint8Array.from(atob(apis.sentTx[0]!), (c) => c.charCodeAt(0)));
    expect(await verifyEd25519(w.address, sent.message, sent.signatures[0]!)).toBe(true);

    const row = await env.DB.prepare("SELECT status, tx_signature FROM actions WHERE user_id = ?")
      .bind(userId)
      .first<{ status: string; tx_signature: string }>();
    expect(row).toEqual({ status: "confirmed", tx_signature: base58Encode(signature) });
    expect(apis.whatsapp[0]).toContain("Practice swap done ✅");
    expect(apis.whatsapp[0]).toContain("?cluster=devnet");

    // The link works once.
    const again = await post(`/api/actions/${token}/submit`, {
      publicKey: w.address,
      signature: base58Encode(signature),
    });
    expect(again.status).toBe(409);
    expect(apis.sentTx).toHaveLength(1);
  });

  it("accepts the whole signed transaction from Phantom too, but only with the same message", async () => {
    const w = await makeWallet();
    const { token } = await swapLink(w.address);
    fakeApis();
    const b = (await (
      await post(`/api/actions/${token}/build`, { publicKey: w.address })
    ).json()) as { message: string };
    const message = base58Decode(b.message)!;
    // A different message (e.g. changed by a script on the page) is refused.
    const other = buildPracticeMessage({
      payer: w.address,
      lamports: 999_999_999n,
      memo: "x",
      recentBlockhash: BLOCKHASH,
    });
    const forged = serializeTransaction([await w.sign(other)], other);
    expect(
      (
        await post(`/api/actions/${token}/submit`, {
          publicKey: w.address,
          signedTransaction: toBase64(forged),
        })
      ).status,
    ).toBe(400);
    const good = serializeTransaction([await w.sign(message)], message);
    const res = await post(`/api/actions/${token}/submit`, {
      publicKey: w.address,
      signedTransaction: toBase64(good),
    });
    expect(res.status).toBe(200);
  });

  it("rejects a different wallet and a wrong signature, and the link still works after", async () => {
    const w = await makeWallet();
    const stranger = await makeWallet();
    const { token } = await swapLink(w.address);
    const apis = fakeApis();
    expect(
      (await post(`/api/actions/${token}/build`, { publicKey: stranger.address })).status,
    ).toBe(403);
    const b = (await (
      await post(`/api/actions/${token}/build`, { publicKey: w.address })
    ).json()) as { message: string };
    const message = base58Decode(b.message)!;
    const wrongWallet = await post(`/api/actions/${token}/submit`, {
      publicKey: stranger.address,
      signature: base58Encode(await stranger.sign(message)),
    });
    expect(wrongWallet.status).toBe(403);
    const badSig = await post(`/api/actions/${token}/submit`, {
      publicKey: w.address,
      signature: base58Encode(await stranger.sign(message)),
    });
    expect(badSig.status).toBe(400);
    expect(await badSig.json()).toEqual({ error: "bad_signature" });
    expect(apis.sentTx).toHaveLength(0);
    expect((await getAction(env.DB, token, Date.now())).ok).toBe(true);
  });

  it("blocks a bad fresh quote at build time", async () => {
    const w = await makeWallet();
    const { token } = await swapLink(w.address);
    fakeApis({ outAmount: BAD_OUT });
    const res = await post(`/api/actions/${token}/build`, { publicKey: w.address });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "price_blocked" });
  });

  it("refuses expired links, links of another mode, and submit before build", async () => {
    const w = await makeWallet();
    fakeApis();
    const userId = await makeUser();
    const { token: old } = await createAction(env.DB, {
      userId,
      kind: "swap",
      payload: payloadFor(w.address) as unknown as Record<string, unknown>,
      now: Date.now() - 11 * 60_000,
    });
    expect((await post(`/api/actions/${old}/build`, { publicKey: w.address })).status).toBe(410);

    const { token: live } = await swapLink(w.address, "live");
    expect(
      await (await post(`/api/actions/${live}/build`, { publicKey: w.address })).json(),
    ).toEqual({
      error: "mode_changed",
    });

    const { token } = await swapLink(w.address);
    const early = await post(`/api/actions/${token}/submit`, {
      publicKey: w.address,
      signature: base58Encode(new Uint8Array(64)),
    });
    expect(early.status).toBe(409);
  });

  it("Phantom signs and sends itself: Sabi checks what landed (fee payer, memo code) and confirms", async () => {
    const w = await makeWallet();
    const { token, userId } = await swapLink(w.address);
    let nonce = "";
    const apis = fakeApis({ landed: () => landed(w.address, nonce) });
    const b = (await (
      await post(`/api/actions/${token}/build`, { publicKey: w.address })
    ).json()) as { message: string };
    nonce = await builtNonce(token);
    expect(nonce).toMatch(/^[0-9a-f]{16}$/);
    // The one-time code is in the memo Phantom shows and Solana logs.
    expect(new TextDecoder().decode(base58Decode(b.message)!)).toContain(`#${nonce}`);

    const sig = base58Encode(crypto.getRandomValues(new Uint8Array(64)));
    const res = await post(`/api/actions/${token}/submit`, {
      publicKey: w.address,
      sentSignature: sig,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      ok: true,
      status: "confirmed",
      explorerUrl: `https://solscan.io/tx/${sig}?cluster=devnet`,
    });
    expect(apis.sentTx).toHaveLength(0); // Phantom sent it, not Sabi
    const row = await env.DB.prepare("SELECT status, tx_signature FROM actions WHERE user_id = ?")
      .bind(userId)
      .first<{ status: string; tx_signature: string }>();
    expect(row).toEqual({ status: "confirmed", tx_signature: sig });
    expect(apis.whatsapp[0]).toContain("Practice swap done ✅");

    // The link works once.
    const again = await post(`/api/actions/${token}/submit`, {
      publicKey: w.address,
      sentSignature: sig,
    });
    expect(again.status).toBe(409);
  });

  it("a sent transaction that isn't this swap counts as failed", async () => {
    const w = await makeWallet();
    const other = await makeWallet();
    const cases = [
      { name: "another fee payer", landed: (n: string) => landed(other.address, n) },
      { name: "no memo code", landed: () => landed(w.address, "0000000000000000") },
      {
        name: "failed on Solana",
        landed: (n: string) => landed(w.address, n, { InstructionError: [0, "Custom"] }),
        confirm: "failed" as const,
      },
    ];
    for (const c of cases) {
      const { token } = await swapLink(w.address);
      let nonce = "";
      vi.restoreAllMocks();
      const apis = fakeApis({ landed: () => c.landed(nonce), confirm: c.confirm });
      await post(`/api/actions/${token}/build`, { publicKey: w.address });
      nonce = await builtNonce(token);
      const res = await post(`/api/actions/${token}/submit`, {
        publicKey: w.address,
        sentSignature: base58Encode(crypto.getRandomValues(new Uint8Array(64))),
      });
      expect(res.status, c.name).toBe(502);
      expect(await res.json(), c.name).toMatchObject({ ok: false, status: "failed" });
      expect(apis.whatsapp[0], c.name).toContain("didn't go through");
    }
  });

  it("refuses a bad sent signature (the link still works) and self-sent /execute links", async () => {
    const w = await makeWallet();
    const { token } = await swapLink(w.address);
    fakeApis();
    await post(`/api/actions/${token}/build`, { publicKey: w.address });
    const bad = await post(`/api/actions/${token}/submit`, {
      publicKey: w.address,
      sentSignature: "not-a-signature",
    });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: "bad_request" });
    expect((await call(`/api/actions/${token}`)).status).toBe(200);

    // A link built for Jupiter's /execute (it has a request id) can't be sent by the wallet.
    const built = { message: "AA==", transaction: "AA==", outRaw: "1", requestId: "req" };
    const live = await createSwapLink(
      env,
      await makeUser(),
      { ...payloadFor(w.address, "live"), built },
      Date.now(),
    );
    const res = await post(
      `/api/actions/${live.token}/submit`,
      { publicKey: w.address, sentSignature: base58Encode(new Uint8Array(64).fill(1)) },
      { ...env, SWAP_MODE: "live" } as unknown as Env,
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "unsupported" });
  });

  it("a transaction that fails on Solana is reported calmly", async () => {
    const w = await makeWallet();
    const { token } = await swapLink(w.address);
    const apis = fakeApis({ confirm: "failed" });
    const b = (await (
      await post(`/api/actions/${token}/build`, { publicKey: w.address })
    ).json()) as { message: string };
    const res = await post(`/api/actions/${token}/submit`, {
      publicKey: w.address,
      signature: base58Encode(await w.sign(base58Decode(b.message)!)),
    });
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ ok: false, status: "failed" });
    expect(apis.whatsapp[0]).toContain("didn't go through");
  });
});

describe("swap approve API (live)", () => {
  it("builds from Jupiter's /build instructions; Phantom sends; Sabi checks what landed on mainnet", async () => {
    const w = await makeWallet();
    const liveEnv = { ...env, SWAP_MODE: "live" } as unknown as Env;
    const userId = await makeUser("pcm");
    const link = await createSwapLink(liveEnv, userId, payloadFor(w.address, "live"), Date.now());
    let nonce = "";
    const apis = fakeApis({ landed: () => landedLive(w.address, nonce) });

    const res = await post(`/api/actions/${link.token}/build`, { publicKey: w.address }, liveEnv);
    expect(res.status).toBe(200);
    const b = (await res.json()) as { message: string; transaction: string };
    expect(apis.orders).toHaveLength(0); // /order transactions are only for /execute
    expect(apis.builds[0]!.get("taker")).toBe(w.address);
    expect(apis.builds[0]!.get("maxAccounts")).toBe("48");
    expect(apis.rpc).toContain("mainnet:simulateTransaction");
    nonce = (await liveNonce(link.token, liveEnv))!;

    // One signer (the wallet), the compute limit sized from the simulation (200k × 1.3 + 20k),
    // Jupiter's instructions, the memo with the one-time code; the pool comes from the table.
    const msg = decompileV0Message(base58Decode(b.message)!, {
      [LOOKUP_TABLE]: [ORACLE, POOL],
    });
    expect(msg.requiredSignatures).toBe(1);
    expect(msg.payer).toBe(w.address);
    const [limit, price, swap, memo] = msg.instructions;
    expect(limit!.programId).toBe(COMPUTE_BUDGET_PROGRAM_ID);
    expect(Array.from(limit!.data)).toEqual([2, 0xc0, 0x45, 0x04, 0x00]); // 280,000
    expect(price!.data[0]).toBe(3);
    expect(swap!.programId).toBe(JUPITER_PROGRAM_ID);
    expect(swap!.accounts).toEqual([
      { pubkey: w.address, isSigner: true, isWritable: true },
      { pubkey: POOL, isSigner: false, isWritable: true },
      { pubkey: ORACLE, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
    ]);
    expect(memo!.programId).toBe(MEMO_PROGRAM_ID);
    expect(new TextDecoder().decode(memo!.data)).toBe(`Sabi swap: 3.13 USDC to SOL #${nonce}`);

    const sig = base58Encode(crypto.getRandomValues(new Uint8Array(64)));
    const sub = await post(
      `/api/actions/${link.token}/submit`,
      { publicKey: w.address, sentSignature: sig },
      liveEnv,
    );
    expect(sub.status).toBe(200);
    expect(await sub.json()).toMatchObject({
      ok: true,
      status: "confirmed",
      explorerUrl: `https://solscan.io/tx/${sig}`,
    });
    expect(apis.rpc).toContain("mainnet:getTransaction");
    expect(apis.executed).toHaveLength(0);
    // The amount the wallet really received (lamports gained + the fee it paid).
    expect(apis.whatsapp[0]).toBe(
      `Done ✅ You don get 0.02079 SOL.\nReceipt: https://solscan.io/tx/${sig}`,
    );
  });

  it("a live transaction without Jupiter, or that paid nothing out, counts as failed", async () => {
    const w = await makeWallet();
    const liveEnv = { ...env, SWAP_MODE: "live" } as unknown as Env;
    const cases = [
      { name: "no Jupiter", landed: (n: string) => landedLive(w.address, n, { jupiter: false }) },
      { name: "nothing received", landed: (n: string) => landedLive(w.address, n, { gained: 0 }) },
    ];
    for (const c of cases) {
      vi.restoreAllMocks();
      const link = await createSwapLink(
        liveEnv,
        await makeUser(),
        payloadFor(w.address, "live"),
        Date.now(),
      );
      let nonce = "";
      const apis = fakeApis({ landed: () => c.landed(nonce) });
      await post(`/api/actions/${link.token}/build`, { publicKey: w.address }, liveEnv);
      nonce = (await liveNonce(link.token, liveEnv))!;
      const res = await post(
        `/api/actions/${link.token}/submit`,
        {
          publicKey: w.address,
          sentSignature: base58Encode(crypto.getRandomValues(new Uint8Array(64))),
        },
        liveEnv,
      );
      expect(res.status, c.name).toBe(502);
      expect(apis.whatsapp[0], c.name).toContain("didn't go through");
    }
  });

  it("a wallet that can only sign: Sabi sends it on mainnet and checks what landed", async () => {
    const w = await makeWallet();
    const liveEnv = { ...env, SWAP_MODE: "live" } as unknown as Env;
    const link = await createSwapLink(
      liveEnv,
      await makeUser(),
      payloadFor(w.address, "live"),
      Date.now(),
    );
    let nonce = "";
    const apis = fakeApis({ landed: () => landedLive(w.address, nonce) });
    const b = (await (
      await post(`/api/actions/${link.token}/build`, { publicKey: w.address }, liveEnv)
    ).json()) as { message: string };
    nonce = (await liveNonce(link.token, liveEnv))!;
    const signature = await w.sign(base58Decode(b.message)!);
    const res = await post(
      `/api/actions/${link.token}/submit`,
      { publicKey: w.address, signature: base58Encode(signature) },
      liveEnv,
    );
    expect(res.status).toBe(200);
    expect(apis.rpc).toContain("mainnet:sendTransaction");
    expect(apis.executed).toHaveLength(0);
    expect(apis.whatsapp[0]).toContain("0.02079 SOL");
  });

  it("says when the wallet can't pay (the simulation runs out of funds)", async () => {
    const w = await makeWallet();
    const liveEnv = { ...env, SWAP_MODE: "live" } as unknown as Env;
    const link = await createSwapLink(
      liveEnv,
      await makeUser(),
      payloadFor(w.address, "live"),
      Date.now(),
    );
    fakeApis({
      simulate: {
        err: { InstructionError: [3, { Custom: 1 }] },
        logs: ["Program log: Error: insufficient funds"],
      },
    });
    const res = await post(`/api/actions/${link.token}/build`, { publicKey: w.address }, liveEnv);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "not_enough" });
  });
});

describe("what a live swap paid out", () => {
  it("counts the wallet's own token accounts, and SOL with the fee added back", () => {
    const toUsdc: SwapPayload = {
      ...payloadFor("W", "live"),
      to: { mint: USDC_MINT, symbol: "USDC", decimals: 6, priceUsd: 1 },
    };
    const tx = {
      signature: "S",
      slot: 1,
      accountKeys: ["W"],
      err: null,
      fee: 5000,
      logMessages: [],
      preBalances: [100],
      postBalances: [50],
      preTokenBalances: [
        { accountIndex: 1, mint: USDC_MINT, owner: "W", amount: "1000", decimals: 6 },
        { accountIndex: 2, mint: USDC_MINT, owner: "POOL", amount: "9000000", decimals: 6 },
      ],
      postTokenBalances: [
        { accountIndex: 1, mint: USDC_MINT, owner: "W", amount: "3201000", decimals: 6 },
        { accountIndex: 2, mint: USDC_MINT, owner: "POOL", amount: "5800000", decimals: 6 },
      ],
    };
    expect(receivedRaw(toUsdc, tx)).toBe(3_200_000n);
    // A new token account (no balance before) counts from zero.
    expect(receivedRaw(toUsdc, { ...tx, preTokenBalances: [] })).toBe(3_201_000n);
    // SOL out: lamports gained plus the fee the wallet paid.
    expect(receivedRaw(payloadFor("W", "live"), { ...tx, postBalances: [1_999_995_100] })).toBe(
      2_000_000_000n,
    );
  });
});

describe("swap result messages", () => {
  it("uses the amount that really came out, and the devnet receipt in practice", () => {
    const p = payloadFor("w", "live");
    expect(
      swapResultText(p, { status: "confirmed", signature: "SIG", outRaw: "20790000" }, "en"),
    ).toBe("Done ✅ You got 0.02079 SOL.\nReceipt: https://solscan.io/tx/SIG");
    expect(
      swapResultText(
        { ...p, mode: "practice" },
        { status: "confirmed", signature: "SIG", outRaw: null },
        "pcm",
      ),
    ).toContain("https://solscan.io/tx/SIG?cluster=devnet");
    expect(
      swapResultText(p, { status: "timeout", signature: "SIG", outRaw: null }, "yo"),
    ).toContain("⏳");
  });
});

describe("approve page error reports", () => {
  it("logs what went wrong in Phantom, without link tokens, and only for real links", async () => {
    const w = await makeWallet();
    const { token } = await swapLink(w.address);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = await post(`/api/actions/${token}/client-log`, {
      stage: "sign",
      name: "Error",
      code: "-32601",
      message: `Method not found at ${BASE}/a/${token}`,
      shape: "",
    });
    expect(res.status).toBe(200);
    const logged = warn.mock.calls.map((c) => String(c[0])).join("\n");
    expect(logged).toContain("approve_page_error");
    expect(logged).toContain("-32601");
    expect(logged).not.toContain(token);
    expect(
      (await post(`/api/actions/${"x".repeat(43)}/client-log`, { stage: "sign" })).status,
    ).toBe(404);
  });
});
