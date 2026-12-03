import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createConnectLink } from "../src/actions/connect";
import {
  consumeAction,
  createAction,
  getAction,
  hashToken,
  phantomBrowseLink,
} from "../src/actions/store";
import { runTool } from "../src/brain/tools";
import { CoinGeckoClient } from "../src/clients/coingecko";
import { app } from "../src/index";
import { base58Decode, base58Encode, verifyEd25519 } from "../src/lib/solana";

const BASE = "https://sabi.gift-card-balance-checker.workers.dev";
const ORIGIN = new URL(BASE).origin;

// ---------- Helpers ----------

async function makeUser(language: string | null = "pcm"): Promise<{ id: string; waId: string }> {
  const id = crypto.randomUUID();
  const waId = `234${Math.floor(1e9 + Math.random() * 9e9)}`;
  await env.DB.prepare("INSERT INTO users (id, wa_id, language, created_at) VALUES (?, ?, ?, ?)")
    .bind(id, waId, language, Date.now())
    .run();
  return { id, waId };
}

/** A throwaway Solana keypair (Ed25519), like a Phantom wallet. */
async function makeWallet() {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const raw = new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer);
  return {
    address: base58Encode(raw),
    sign: async (text: string) =>
      new Uint8Array(
        await crypto.subtle.sign(
          { name: "Ed25519" },
          pair.privateKey,
          new TextEncoder().encode(text),
        ),
      ),
  };
}

const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const tokenOf = (link: string) => link.split("/a/")[1]!;

function call(path: string, init: RequestInit = {}) {
  return app.request(`${BASE}${path}`, init, env);
}
function post(path: string, body: unknown, origin: string | null = ORIGIN) {
  return call(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(origin ? { Origin: origin } : {}) },
    body: JSON.stringify(body),
  });
}

/** WhatsApp Graph API answered by a fake; records the messages sent. */
function fakeWhatsApp() {
  const sent: { to: string; text: string }[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.host === "graph.facebook.com") {
      const body = JSON.parse(String(init?.body)) as { to: string; text: { body: string } };
      sent.push({ to: body.to, text: body.text.body });
      return Response.json({ messages: [{ id: `wamid.OUT${sent.length}` }] });
    }
    return Response.json({ error: "unexpected" }, { status: 500 });
  });
  return sent;
}

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

// ---------- Store ----------

describe("action store", () => {
  it("stores only a hash of the token, and a link works once", async () => {
    const u = await makeUser();
    const now = Date.now();
    const { token, id } = await createAction(env.DB, {
      userId: u.id,
      kind: "connect",
      payload: { message: "hi" },
      now,
    });
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const row = await env.DB.prepare("SELECT token_hash, status FROM actions WHERE id = ?")
      .bind(id)
      .first<{ token_hash: string; status: string }>();
    expect(row).toEqual({ token_hash: await hashToken(token), status: "pending" });
    expect(JSON.stringify(row)).not.toContain(token);

    expect(await getAction(env.DB, token, now)).toMatchObject({ ok: true, action: { id } });
    expect(await consumeAction(env.DB, id, "signed", now)).toBe(true);
    expect(await consumeAction(env.DB, id, "signed", now)).toBe(false);
    expect(await getAction(env.DB, token, now)).toEqual({ ok: false, error: "used" });
  });

  it("expires after its time and rejects unknown tokens", async () => {
    const u = await makeUser();
    const now = Date.now();
    const { token, id } = await createAction(env.DB, {
      userId: u.id,
      kind: "connect",
      payload: {},
      now,
      ttlMs: 1000,
    });
    expect(await getAction(env.DB, token, now + 1000)).toEqual({ ok: false, error: "expired" });
    expect(await consumeAction(env.DB, id, "signed", now + 1000)).toBe(false);
    expect(await getAction(env.DB, "x".repeat(43), now)).toEqual({
      ok: false,
      error: "not_found",
    });
    expect(await getAction(env.DB, "../etc", now)).toEqual({ ok: false, error: "not_found" });
  });

  it("builds Phantom's browse link", () => {
    expect(phantomBrowseLink(`${BASE}/a/abc`, ORIGIN)).toBe(
      `https://phantom.com/ul/browse/${encodeURIComponent(`${BASE}/a/abc`)}?ref=${encodeURIComponent(ORIGIN)}`,
    );
  });
});

describe("solana helpers", () => {
  it("base58 encodes and decodes back", () => {
    for (const hex of ["", "00", "0000ff", "deadbeef", "00".repeat(32)]) {
      const bytes = Uint8Array.from(hex.match(/../g) ?? [], (h) => parseInt(h, 16));
      expect(base58Decode(base58Encode(bytes)) ?? new Uint8Array()).toEqual(bytes);
    }
    expect(base58Encode(base58Decode("So11111111111111111111111111111111111111112")!)).toBe(
      "So11111111111111111111111111111111111111112",
    );
  });

  it("verifies Ed25519 signatures", async () => {
    const w = await makeWallet();
    const sig = await w.sign("hello");
    expect(await verifyEd25519(w.address, "hello", sig)).toBe(true);
    expect(await verifyEd25519(w.address, "hellO", sig)).toBe(false);
    expect(await verifyEd25519((await makeWallet()).address, "hello", sig)).toBe(false);
    expect(await verifyEd25519("not-a-key", "hello", sig)).toBe(false);
    expect(await verifyEd25519(w.address, "hello", sig.slice(0, 10))).toBe(false);
  });
});

// ---------- Connect flow over HTTP ----------

describe("connect wallet", () => {
  it("creates a link with the user's last 4 digits in the message", async () => {
    const u = await makeUser();
    const link = await createConnectLink(env, u.id, Date.now());
    expect(link.computerLink).toBe(`${BASE}/a/${link.token}`);
    expect(link.phoneLink).toBe(phantomBrowseLink(link.computerLink, ORIGIN));
    expect(link.expiresInMinutes).toBe(10);

    const res = await call(`/api/actions/${link.token}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { kind: string; message: string };
    expect(body.kind).toBe("connect");
    expect(body.message).toContain(`…${u.waId.slice(-4)}`);
    expect(body.message).toContain("does not move any money");
    expect(body.message).toContain("Site: sabi.gift-card-balance-checker.workers.dev");
    expect(body.message).not.toContain(u.waId);
  });

  it("serves the page with no-store, no-referrer and a strict CSP", async () => {
    const res = await call("/a/whatever");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(await res.text()).toContain("Connect Phantom");
  });

  it("a good signature links the wallet as verified and tells the user on WhatsApp", async () => {
    const u = await makeUser("en");
    const w = await makeWallet();
    // A pasted (unverified) copy of the same wallet gets upgraded.
    await env.DB.prepare(
      "INSERT INTO wallets (id, user_id, address, verified, created_at) VALUES (?, ?, ?, 0, 1)",
    )
      .bind(crypto.randomUUID(), u.id, w.address)
      .run();
    const link = await createConnectLink(env, u.id, Date.now());
    const sent = fakeWhatsApp();

    const { message } = (await (await call(`/api/actions/${link.token}`)).json()) as {
      message: string;
    };
    expect((await post(`/api/actions/${link.token}/open`, {})).status).toBe(200);
    const res = await post(`/api/actions/${link.token}/verify-signature`, {
      publicKey: w.address,
      signature: b64(await w.sign(message)),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      wallet: `${w.address.slice(0, 4)}…${w.address.slice(-4)}`,
    });

    const wallets = await env.DB.prepare("SELECT address, verified FROM wallets WHERE user_id = ?")
      .bind(u.id)
      .all();
    expect(wallets.results).toEqual([{ address: w.address, verified: 1 }]);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: u.waId });
    expect(sent[0]!.text).toContain("Wallet connected ✅");
    const out = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM messages WHERE user_id = ? AND direction = 'out'",
    )
      .bind(u.id)
      .first<{ n: number }>();
    expect(out!.n).toBe(1);

    // The same link can't be used again.
    const again = await post(`/api/actions/${link.token}/verify-signature`, {
      publicKey: w.address,
      signature: b64(await w.sign(message)),
    });
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ error: "used" });
    expect((await call(`/api/actions/${link.token}`)).status).toBe(409);
  });

  it("rejects a wrong signature, a signature over other text, and junk", async () => {
    const u = await makeUser();
    const w = await makeWallet();
    const link = await createConnectLink(env, u.id, Date.now());
    const path = `/api/actions/${link.token}/verify-signature`;

    const other = await makeWallet();
    const { message } = (await (await call(`/api/actions/${link.token}`)).json()) as {
      message: string;
    };
    const cases: [unknown, number, string][] = [
      [{ publicKey: w.address, signature: b64(await other.sign(message)) }, 400, "bad_signature"],
      [
        { publicKey: w.address, signature: b64(await w.sign("Sabi wallet link")) },
        400,
        "bad_signature",
      ],
      [{ publicKey: "nope", signature: b64(await w.sign(message)) }, 400, "bad_request"],
      [{ publicKey: w.address, signature: "!!!" }, 400, "bad_request"],
    ];
    for (const [body, status, error] of cases) {
      const res = await post(path, body);
      expect(res.status).toBe(status);
      expect(await res.json()).toEqual({ error });
    }
    // Still usable after failed tries; nothing saved.
    expect((await call(`/api/actions/${link.token}`)).status).toBe(200);
    const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM wallets WHERE user_id = ?")
      .bind(u.id)
      .first<{ n: number }>();
    expect(n!.n).toBe(0);
  });

  it("rejects expired links, other sites, wrong wallets and big bodies", async () => {
    const u = await makeUser();
    const w = await makeWallet();
    const old = await createConnectLink(env, u.id, Date.now() - 11 * 60_000);
    expect((await call(`/api/actions/${old.token}`)).status).toBe(410);
    const expired = await post(`/api/actions/${old.token}/verify-signature`, {
      publicKey: w.address,
      signature: b64(await w.sign("x")),
    });
    expect(expired.status).toBe(410);

    const link = await createConnectLink(env, u.id, Date.now());
    const evil = await post(
      `/api/actions/${link.token}/verify-signature`,
      { publicKey: w.address, signature: "" },
      "https://evil.example",
    );
    expect(evil.status).toBe(403);
    expect(evil.headers.get("access-control-allow-origin")).toBeNull();

    const big = await post(`/api/actions/${link.token}/verify-signature`, {
      pad: "x".repeat(3000),
    });
    expect(big.status).toBe(413);

    // A swap-style action bound to one wallet refuses another signer.
    const message = "Sabi test";
    const bound = await createAction(env.DB, {
      userId: u.id,
      kind: "connect",
      payload: { message, expectedWallet: (await makeWallet()).address, silent: true },
      now: Date.now(),
    });
    const wrong = await post(`/api/actions/${bound.token}/verify-signature`, {
      publicKey: w.address,
      signature: b64(await w.sign(message)),
    });
    expect(wrong.status).toBe(403);
    expect(await wrong.json()).toEqual({ error: "wrong_wallet" });
  });
});

describe("create_connect_link tool", () => {
  it("returns the links, or says it's unavailable", async () => {
    const cg = new CoinGeckoClient({ apiKey: "k", cache: null, memory: new Map() });
    const off = await runTool("create_connect_link", {}, { cg });
    expect(off).toMatchObject({ ok: false, error: "unavailable" });

    const u = await makeUser();
    const r = await runTool(
      "create_connect_link",
      {},
      {
        cg,
        createConnectLink: async () => {
          const { phoneLink, computerLink, expiresInMinutes } = await createConnectLink(
            env,
            u.id,
            Date.now(),
          );
          return { phoneLink, computerLink, expiresInMinutes };
        },
      },
    );
    expect(r.ok).toBe(true);
    const data = r.data as { phoneLink: string; computerLink: string };
    expect(data.phoneLink).toMatch(/^https:\/\/phantom\.com\/ul\/browse\//);
    expect((await call(`/api/actions/${tokenOf(data.computerLink)}`)).status).toBe(200);
  });
});
