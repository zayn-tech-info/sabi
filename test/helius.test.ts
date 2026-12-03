import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HeliusClient, HeliusError, heliusFromEnv } from "../src/clients/helius";
import { app } from "../src/index";
import { ConfigError } from "../src/lib/config";
import { SMOKE } from "../src/routes/admin";
import infoBonk from "./fixtures/helius/account_info_bonk.json";
import infoMissing from "./fixtures/helius/account_info_missing.json";
import infoSystem from "./fixtures/helius/account_info_system.json";
import infoToken2022 from "./fixtures/helius/account_info_token2022.json";
import infoUsdc from "./fixtures/helius/account_info_usdc.json";
import infoWallet from "./fixtures/helius/account_info_wallet.json";
import balance from "./fixtures/helius/balance.json";
import dasAssets from "./fixtures/helius/das_assets.json";
import sendError from "./fixtures/helius/send_error.json";
import signatureStatuses from "./fixtures/helius/signature_statuses.json";

const KEY = "test-helius-key";
const ADMIN = "test-admin-token-for-unit-tests-only";

interface Call {
  url: URL;
  method: string;
  params: unknown;
}

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** Fakes Helius: answers each JSON-RPC method from a fixture and records the calls. */
function fakeHelius(overrides: Record<string, (params: unknown) => unknown> = {}) {
  const calls: Call[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const { method, params } = JSON.parse(String(init?.body)) as {
      method: string;
      params: unknown;
    };
    calls.push({ url: new URL(String(input)), method, params });
    if (overrides[method]) return json(200, overrides[method]!(params));
    switch (method) {
      case "getBalance":
        return json(200, balance);
      case "getAssetsByOwner":
        return json(200, dasAssets);
      case "getSignatureStatuses":
        return json(200, signatureStatuses);
      case "sendTransaction":
        return json(200, sendError);
      case "getAccountInfo": {
        const addr = (params as [string])[0];
        const byMint: Record<string, unknown> = {
          [SMOKE.usdc]: infoUsdc,
          [SMOKE.bonk]: infoBonk,
          [SMOKE.pyusd]: infoToken2022,
          "11111111111111111111111111111112": infoSystem,
        };
        return json(200, byMint[addr] ?? infoMissing);
      }
      default:
        return json(200, {
          jsonrpc: "2.0",
          id: 1,
          error: { code: -32601, message: "Method not found" },
        });
    }
  });
  return calls;
}

const client = (extra: Partial<ConstructorParameters<typeof HeliusClient>[0]> = {}) =>
  new HeliusClient({ apiKey: KEY, sleep: async () => {}, ...extra });

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("requests", () => {
  it("uses the Helius mainnet URL with the key as ?api-key=", async () => {
    const calls = fakeHelius();
    await client().getSolBalance(SMOKE.wallet);
    expect(calls[0]!.url.origin).toBe("https://mainnet.helius-rpc.com");
    expect(calls[0]!.url.searchParams.get("api-key")).toBe(KEY);
    expect(calls[0]!.method).toBe("getBalance");
  });

  it("devnet uses the devnet host", async () => {
    const calls = fakeHelius();
    await client({ cluster: "devnet" }).getSolBalance(SMOKE.wallet);
    expect(calls[0]!.url.host).toBe("devnet.helius-rpc.com");
  });

  it("never logs the key or the URL", async () => {
    fakeHelius();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await client().getMintAuthorities(SMOKE.bonk);
    const out = log.mock.calls.map((c) => String(c[0])).join("\n");
    expect(out).toContain("helius_call");
    expect(out).not.toContain(KEY);
    expect(out).not.toContain("helius-rpc.com");
  });

  it("refuses bad addresses without calling Helius", async () => {
    const calls = fakeHelius();
    await expect(client().getSolBalance("nope")).rejects.toMatchObject({ status: 400 });
    await expect(client().getMintAuthorities("0OIl")).rejects.toBeInstanceOf(HeliusError);
    await expect(client().sendRawTransaction("not base64!")).rejects.toMatchObject({ status: 400 });
    await expect(client().confirmSignature("short")).rejects.toMatchObject({ status: 400 });
    expect(calls).toHaveLength(0);
  });
});

describe("balances", () => {
  it("getSolBalance: lamports and SOL", async () => {
    fakeHelius();
    const b = await client().getSolBalance(SMOKE.wallet);
    expect(b.lamports).toBe(balance.result.value);
    expect(b.sol).toBeCloseTo(balance.result.value / 1e9, 6);
  });

  it("getFungibleAssets: SOL + tokens, NFTs and empty balances skipped", async () => {
    const calls = fakeHelius();
    const a = await client().getFungibleAssets(SMOKE.wallet, { limit: 20 });
    expect(calls[0]!.method).toBe("getAssetsByOwner");
    expect(calls[0]!.params).toMatchObject({
      ownerAddress: SMOKE.wallet,
      limit: 20,
      options: { showFungible: true, showNativeBalance: true },
    });
    expect(a.sol.lamports).toBeGreaterThanOrEqual(0);
    expect(a.tokens.length).toBeGreaterThan(0);
    for (const t of a.tokens) {
      expect(t.mint).toMatch(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
      expect(t.amount).toBeGreaterThan(0);
      expect(t.amount).toBeCloseTo(Number(t.rawAmount) / 10 ** t.decimals, 6);
    }
  });

  it("getFungibleAssets: caps the page size at 1000", async () => {
    const calls = fakeHelius();
    await client().getFungibleAssets(SMOKE.wallet, { limit: 5000 });
    expect((calls[0]!.params as { limit: number }).limit).toBe(1000);
  });

  it("getFungibleAssets: reads the next page until a short page, NFTs count towards the page", async () => {
    const items = dasAssets.result.items;
    const nft = { id: SMOKE.bonk, interface: "V1_NFT" };
    const pages: Record<number, unknown[]> = { 1: [nft, items[0]!], 2: [items[1]!] };
    const calls = fakeHelius({
      getAssetsByOwner: (p) => ({
        jsonrpc: "2.0",
        id: 1,
        result: {
          items: pages[(p as { page: number }).page] ?? [],
          nativeBalance: { lamports: 5 },
        },
      }),
    });
    const a = await client().getFungibleAssets(SMOKE.wallet, { limit: 2 });
    expect(calls.map((c) => (c.params as { page: number }).page)).toEqual([1, 2]);
    expect(a.tokens.map((t) => t.mint)).toEqual([items[0]!.id, items[1]!.id]);
    expect(a.sol.lamports).toBe(5);
  });

  it("getFungibleAssets: stops at maxPages", async () => {
    const full = { jsonrpc: "2.0", id: 1, result: { items: dasAssets.result.items.slice(0, 2) } };
    const calls = fakeHelius({ getAssetsByOwner: () => full });
    await client().getFungibleAssets(SMOKE.wallet, { limit: 2, maxPages: 3 });
    expect(calls).toHaveLength(3);
  });

  it("getFungibleAssets: keeps token amounts above 2^53 exact", async () => {
    const item = dasAssets.result.items.find((i) => i.token_info)!;
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, result: { items: [item] } }).replace(
      /"balance":\s*"?\d+"?/g,
      '"balance": 12345678901234567891',
    );
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(body, { status: 200 }));
    const a = await client().getFungibleAssets(SMOKE.wallet);
    expect(a.tokens[0]!.rawAmount).toBe("12345678901234567891");
  });
});

describe("getAccountKind", () => {
  it("tells wallets, tokens, empty and other accounts apart", async () => {
    const tokenAccount = {
      jsonrpc: "2.0",
      id: 1,
      result: {
        value: {
          owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
          lamports: 2039280,
          data: { program: "spl-token", parsed: { type: "account", info: {} } },
        },
      },
    };
    const program = {
      jsonrpc: "2.0",
      id: 1,
      result: {
        value: {
          owner: "BPFLoaderUpgradeab1e11111111111111111111111",
          lamports: 1,
          data: ["", "base64"],
        },
      },
    };
    const byAddress: Record<string, unknown> = {
      [SMOKE.wallet]: infoWallet,
      [SMOKE.bonk]: infoBonk,
      [SMOKE.pyusd]: infoToken2022,
      [SMOKE.usdc]: tokenAccount,
      "11111111111111111111111111111112": program,
    };
    fakeHelius({
      getAccountInfo: (params) => byAddress[(params as [string])[0]] ?? infoMissing,
    });
    const c = client();
    expect(await c.getAccountKind(SMOKE.wallet)).toBe("wallet");
    expect(await c.getAccountKind(SMOKE.bonk)).toBe("token_mint");
    expect(await c.getAccountKind(SMOKE.pyusd)).toBe("token_mint");
    expect(await c.getAccountKind(SMOKE.usdc)).toBe("token_account");
    expect(await c.getAccountKind("11111111111111111111111111111112")).toBe("other");
    expect(await c.getAccountKind("11111111111111111111111111111113")).toBe("empty");
    await expect(c.getAccountKind("not-an-address")).rejects.toBeInstanceOf(HeliusError);
  });
});

describe("getMintAuthorities (read from the chain)", () => {
  it("USDC: mint and freeze authority ON", async () => {
    fakeHelius();
    const m = await client().getMintAuthorities(SMOKE.usdc);
    expect(m).toMatchObject({ program: "spl-token", decimals: 6 });
    expect(m.mintAuthority).toMatch(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
    expect(m.freezeAuthority).toMatch(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
    expect(m.extensions).toEqual({
      permanentDelegate: null,
      transferHookProgram: null,
      transferFeeBps: null,
      names: [],
    });
  });

  it("BONK: both OFF", async () => {
    fakeHelius();
    const m = await client().getMintAuthorities(SMOKE.bonk);
    expect(m.mintAuthority).toBeNull();
    expect(m.freezeAuthority).toBeNull();
    expect(m.decimals).toBe(5);
  });

  it("Token-2022 (PYUSD): reports risky extensions", async () => {
    fakeHelius();
    const m = await client().getMintAuthorities(SMOKE.pyusd);
    expect(m.program).toBe("spl-token-2022");
    expect(m.extensions.permanentDelegate).toMatch(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
    expect(m.extensions.transferFeeBps).toBe(0);
    expect(m.extensions.transferHookProgram).toBeNull();
    expect(m.extensions.names).toContain("transferHook");
  });

  it("transfer fee: the newer fee only counts from its epoch on", async () => {
    const withFee = (epoch: number) => {
      const info = structuredClone(infoToken2022);
      const ext = info.result.value.data.parsed.info.extensions.find(
        (e) => e.extension === "transferFeeConfig",
      )!.state as {
        olderTransferFee: { epoch: number; transferFeeBasisPoints: number };
        newerTransferFee: { epoch: number; transferFeeBasisPoints: number };
      };
      ext.olderTransferFee.transferFeeBasisPoints = 50;
      ext.newerTransferFee = { ...ext.newerTransferFee, epoch, transferFeeBasisPoints: 300 };
      return info;
    };
    const epochInfo = () => ({ jsonrpc: "2.0", id: 1, result: { epoch: 700 } });

    fakeHelius({ getAccountInfo: () => withFee(800), getEpochInfo: epochInfo });
    expect((await client().getMintAuthorities(SMOKE.pyusd)).extensions.transferFeeBps).toBe(50);

    vi.restoreAllMocks();
    fakeHelius({ getAccountInfo: () => withFee(700), getEpochInfo: epochInfo });
    expect((await client().getMintAuthorities(SMOKE.pyusd)).extensions.transferFeeBps).toBe(300);
  });

  it("onResponse only sees successful results (no error bodies saved as fixtures)", async () => {
    fakeHelius();
    const seen: string[] = [];
    const c = client({ onResponse: (m) => seen.push(m) });
    await c.sendRawTransaction("AQID").catch(() => {});
    await c.getSolBalance(SMOKE.wallet);
    expect(seen).toEqual(["getBalance"]);
  });

  it("a wallet address is not a mint; an empty address is not found", async () => {
    fakeHelius();
    await expect(
      client().getMintAuthorities("11111111111111111111111111111112"),
    ).rejects.toMatchObject({ status: 400, message: "This address is not a token mint" });
    await expect(client().getMintAuthorities(SMOKE.wallet)).rejects.toMatchObject({ status: 404 });
  });
});

describe("send and confirm", () => {
  it("sendRawTransaction: returns the signature", async () => {
    const sig = SMOKE.finalizedTx;
    const calls = fakeHelius({ sendTransaction: () => ({ jsonrpc: "2.0", id: 1, result: sig }) });
    expect(await client().sendRawTransaction("AQID")).toBe(sig);
    expect(calls[0]!.params).toEqual([
      "AQID",
      expect.objectContaining({ encoding: "base64", skipPreflight: false }),
    ]);
  });

  it("sendRawTransaction: a bad transaction fails once, without retrying", async () => {
    const calls = fakeHelius();
    await expect(client().sendRawTransaction("AQID")).rejects.toMatchObject({
      code: -32602,
      retryable: false,
    });
    expect(calls).toHaveLength(1);
  });

  it("confirmSignature: finalized right away", async () => {
    fakeHelius();
    const c = await client().confirmSignature(SMOKE.finalizedTx);
    expect(c).toEqual({
      status: "finalized",
      slot: signatureStatuses.result.value[0]!.slot,
      error: null,
    });
  });

  it("confirmSignature: polls until confirmed", async () => {
    let n = 0;
    const statuses = [
      null,
      { slot: 5, err: null, confirmationStatus: "processed" },
      { slot: 5, err: null, confirmationStatus: "confirmed" },
    ];
    const calls = fakeHelius({
      getSignatureStatuses: () => ({ jsonrpc: "2.0", id: 1, result: { value: [statuses[n++]] } }),
    });
    const sleep = vi.fn(async () => {});
    const c = await client({ sleep }).confirmSignature(SMOKE.finalizedTx, { pollMs: 1000 });
    expect(c.status).toBe("confirmed");
    expect(calls).toHaveLength(3);
    expect(sleep).toHaveBeenCalledWith(1000);
  });

  it("confirmSignature: reports an on-chain failure", async () => {
    fakeHelius({
      getSignatureStatuses: () => ({
        jsonrpc: "2.0",
        id: 1,
        result: {
          value: [
            { slot: 9, err: { InstructionError: [0, "Custom"] }, confirmationStatus: "confirmed" },
          ],
        },
      }),
    });
    const c = await client().confirmSignature(SMOKE.finalizedTx);
    expect(c).toMatchObject({ status: "failed", slot: 9 });
  });

  it("confirmSignature: gives up after the timeout", async () => {
    let now = 0;
    fakeHelius({
      getSignatureStatuses: () => ({ jsonrpc: "2.0", id: 1, result: { value: [null] } }),
    });
    const c = await client({
      now: () => now,
      sleep: async (ms) => {
        now += ms;
      },
    }).confirmSignature(SMOKE.finalizedTx, { timeoutMs: 10_000, pollMs: 2_000 });
    expect(c.status).toBe("timeout");
  });
});

describe("errors and retries", () => {
  it("429 and 5xx are retried, then succeed", async () => {
    let n = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      ++n < 3 ? json(n === 1 ? 429 : 503, {}) : json(200, balance),
    );
    const sleep = vi.fn(async () => {});
    const b = await client({ sleep }).getSolBalance(SMOKE.wallet);
    expect(b.lamports).toBe(balance.result.value);
    expect(sleep.mock.calls.map((c) => (c as unknown[])[0])).toEqual([500, 1000]);
  });

  it("a network error never leaks the URL (it contains the key)", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      throw new TypeError(`fetch failed for https://mainnet.helius-rpc.com/?api-key=${KEY}`);
    });
    const err = (await client({ maxRetries: 0 })
      .getSolBalance(SMOKE.wallet)
      .catch((e: unknown) => e)) as HeliusError;
    expect(err).toBeInstanceOf(HeliusError);
    expect(err.status).toBe(0);
    expect(err.retryable).toBe(true);
    expect(err.message).not.toContain(KEY);
  });

  it("upstream error messages are scrubbed of URLs and keys", async () => {
    fakeHelius({
      getBalance: () => ({
        jsonrpc: "2.0",
        id: 1,
        error: { code: -32602, message: `bad request to https://x.test/?api-key=${KEY}` },
      }),
    });
    const err = (await client()
      .getSolBalance(SMOKE.wallet)
      .catch((e: unknown) => e)) as Error;
    expect(err.message).not.toContain(KEY);
    expect(err.message).toContain("[url]");
  });
});

describe("heliusFromEnv", () => {
  it("uses HELIUS_API_KEY and SOLANA_CLUSTER", async () => {
    const calls = fakeHelius();
    await heliusFromEnv(env).getSolBalance(SMOKE.wallet);
    expect(calls[0]!.url.host).toBe("mainnet.helius-rpc.com");
    expect(calls[0]!.url.searchParams.get("api-key")).toBe(KEY);
  });
  it("explains a missing key", () => {
    expect(() => heliusFromEnv({ ...env, HELIUS_API_KEY: "" } as unknown as Env)).toThrow(
      ConfigError,
    );
  });
});

describe("GET /admin/smoke/helius", () => {
  const URL_ = "https://sabi.test/admin/smoke/helius";

  it("does not exist when ADMIN_TOKEN is not set", async () => {
    const res = await app.request(URL_, {}, { ...env, ADMIN_TOKEN: "" } as unknown as Env);
    expect(res.status).toBe(404);
  });

  it("refuses a missing or wrong token", async () => {
    expect((await app.request(URL_, {}, env)).status).toBe(401);
    const res = await app.request(URL_, { headers: { "x-sabi-admin-token": "wrong" } }, env);
    expect(res.status).toBe(401);
  });

  it("runs every check with the right token, and never returns the key", async () => {
    fakeHelius();
    const res = await app.request(
      `${URL_}?raw=1`,
      { headers: { "x-sabi-admin-token": ADMIN } },
      env,
    );
    const text = await res.text();
    expect(text).not.toContain(KEY);
    const body = JSON.parse(text) as {
      ok: boolean;
      checks: { name: string; ok: boolean }[];
      raw: object;
    };
    expect(body.checks.map((c) => c.name)).toEqual([
      "SOL balance",
      "wallet tokens (DAS)",
      "USDC mint authorities",
      "BONK mint authorities",
      "Token-2022 extensions",
      "confirm signature",
      "send (rejects bad tx)",
      "devnet access",
    ]);
    expect(body.checks.filter((c) => !c.ok)).toEqual([]);
    expect(body.ok).toBe(true);
    expect(res.status).toBe(200);
    expect(body.raw).toHaveProperty("das_assets");
  });

  it("rejects a bad wallet parameter", async () => {
    const res = await app.request(
      `${URL_}?wallet=nope`,
      { headers: { "x-sabi-admin-token": ADMIN } },
      env,
    );
    expect(res.status).toBe(400);
  });
});
