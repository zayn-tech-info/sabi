import { createExecutionContext, createMessageBatch, getQueueResult } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WhatsAppClient } from "../src/clients/whatsapp";
import { app } from "../src/index";
import {
  DATA_DELETED_REPLY,
  DELETE_CONFIRM_PROMPT,
  DELETE_CONFIRM_WINDOW_MS,
  NO_DELETE_PENDING_REPLY,
  isDeleteConfirm,
  isDeleteRequest,
} from "../src/privacy/deleteData";
import { SECRET_WARNING, handleQueueBatch, type Answerer } from "../src/queue/consumer";
import type { InboundJob } from "../src/queue/types";
import { chatApi } from "../src/routes/chat";
import { whatsappLink } from "../src/routes/pages";

const BASE = "https://sabi.gift-card-balance-checker.workers.dev";
const SEED = "abandon ability able about above absent absorb abstract absurd abuse access accident";
const client = new WhatsAppClient({
  token: "test-token",
  phoneNumberId: "111",
  graphVersion: "v27.0",
});

/** The brain must never see delete commands. */
const brainCalls: string[] = [];
const brain: Answerer = async (_e, args) => {
  brainCalls.push(args.text);
  return { text: "brain reply" };
};

/** Fake WhatsApp: records sent texts. */
function fakeWhatsApp() {
  const sent: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
    const body = JSON.parse(String(init?.body)) as { status?: string; text?: { body: string } };
    if (body.text) sent.push(body.text.body);
    const res =
      body.status === "read"
        ? { success: true }
        : { messages: [{ id: `wamid.${crypto.randomUUID()}` }] };
    return new Response(JSON.stringify(res), { headers: { "Content-Type": "application/json" } });
  });
  return sent;
}

const TABLES = [
  "messages",
  "wallets",
  "actions",
  "alerts",
  "events",
  "usage_daily",
  "web_sessions",
];

/** A user with a row in every table that holds personal data. */
async function makeFullUser(waId: string | null = `234${Math.floor(Math.random() * 1e10)}`) {
  const id = crypto.randomUUID();
  const now = Date.now();
  const day = new Date(now).toISOString().slice(0, 10);
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO users (id, wa_id, language, created_at) VALUES (?, ?, 'en', ?)",
    ).bind(id, waId, now),
    env.DB.prepare(
      "INSERT INTO messages (id, user_id, direction, kind, text, created_at) VALUES (?, ?, 'in', 'text', 'hi', ?)",
    ).bind(crypto.randomUUID(), id, now),
    env.DB.prepare(
      "INSERT INTO wallets (id, user_id, address, created_at) VALUES (?, ?, ?, ?)",
    ).bind(crypto.randomUUID(), id, "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM", now),
    env.DB.prepare(
      "INSERT INTO actions (id, token_hash, user_id, kind, expires_at, created_at, updated_at) VALUES (?, ?, ?, 'connect', ?, ?, ?)",
    ).bind(crypto.randomUUID(), crypto.randomUUID(), id, now + 600_000, now, now),
    env.DB.prepare(
      "INSERT INTO alerts (id, user_id, token_ref, direction, target_ngn, created_at) VALUES (?, ?, 'cg:solana', 'above', 300000, ?)",
    ).bind(crypto.randomUUID(), id, now),
    env.DB.prepare(
      "INSERT INTO events (id, user_id, name, created_at) VALUES (?, ?, 'message_in', ?)",
    ).bind(crypto.randomUUID(), id, now),
    env.DB.prepare("INSERT INTO usage_daily (user_id, day, input_tokens) VALUES (?, ?, 100)").bind(
      id,
      day,
    ),
    env.DB.prepare(
      "INSERT INTO web_sessions (id_hash, user_id, created_at, last_seen_at) VALUES (?, ?, ?, ?)",
    ).bind(crypto.randomUUID(), id, now, now),
    env.DB.prepare("INSERT INTO rate_limits (key, window_start, count) VALUES (?, ?, 1)").bind(
      `user:${id}`,
      now,
    ),
  ]);
  return id;
}

async function rowsFor(userId: string): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const t of TABLES) {
    const r = await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE user_id = ?`)
      .bind(userId)
      .first<{ n: number }>();
    out[t] = r!.n;
  }
  const u = await env.DB.prepare("SELECT COUNT(*) AS n FROM users WHERE id = ?")
    .bind(userId)
    .first<{ n: number }>();
  out.users = u!.n;
  const rl = await env.DB.prepare("SELECT COUNT(*) AS n FROM rate_limits WHERE key = ?")
    .bind(`user:${userId}`)
    .first<{ n: number }>();
  out.rate_limits = rl!.n;
  return out;
}

/** Saves the inbound row (as the webhook does) and runs the queue consumer on it. */
async function deliver(userId: string, text: string, extra: Partial<InboundJob> = {}) {
  const waMessageId = `wamid.${crypto.randomUUID()}`;
  await env.DB.prepare(
    "INSERT INTO messages (id, wa_message_id, user_id, direction, kind, text, created_at) VALUES (?, ?, ?, 'in', 'text', ?, ?)",
  )
    .bind(crypto.randomUUID(), waMessageId, userId, text, Date.now())
    .run();
  const j: InboundJob = {
    type: "whatsapp_inbound",
    userId,
    waId: "2348000000001",
    waMessageId,
    kind: "text",
    text,
    ...extra,
  };
  const batch = createMessageBatch("sabi-inbound", [
    { id: "q", timestamp: new Date(), attempts: 1, body: j },
  ]);
  const ctx = createExecutionContext();
  await handleQueueBatch(batch, env, client, brain);
  return { result: await getQueueResult(batch, ctx), job: j };
}

beforeEach(() => {
  brainCalls.length = 0;
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("delete commands", () => {
  it("recognises the request in English, Pidgin and Yorùbá, only as the whole message", () => {
    for (const t of [
      "delete my data",
      "Sabi, delete my data",
      "Please delete all my data.",
      "remove my data",
      "Abeg comot my data",
      "delete my account",
      "Pa data mi rẹ́",
      "pa gbogbo data mi re",
    ]) {
      expect(isDeleteRequest(t), t).toBe(true);
    }
    for (const t of ["how do I delete my data?", "delete my alert", "my data", "", undefined]) {
      expect(isDeleteRequest(t), String(t)).toBe(false);
    }
  });

  it("only accepts YES DELETE as the confirmation", () => {
    expect(isDeleteConfirm("YES DELETE")).toBe(true);
    expect(isDeleteConfirm("yes, delete!")).toBe(true);
    expect(isDeleteConfirm("yes")).toBe(false);
    expect(isDeleteConfirm("yes delete my wallet")).toBe(false);
  });
});

describe("delete my data on WhatsApp", () => {
  it("asks first and deletes nothing", async () => {
    const sent = fakeWhatsApp();
    const userId = await makeFullUser();
    await deliver(userId, "Sabi, delete my data");
    expect(sent).toEqual([DELETE_CONFIRM_PROMPT.en]);
    expect(brainCalls).toEqual([]);
    const rows = await rowsFor(userId);
    expect(rows.users).toBe(1);
    expect(rows.wallets).toBe(1);
  });

  it("YES DELETE in time deletes every row, sends the goodbye and stores nothing", async () => {
    const sent = fakeWhatsApp();
    const userId = await makeFullUser();
    await deliver(userId, "delete my data");
    const { result, job } = await deliver(userId, "YES DELETE");
    expect(result.explicitAcks).toEqual(["q"]);
    expect(sent).toEqual([DELETE_CONFIRM_PROMPT.en, DATA_DELETED_REPLY.en]);
    expect(brainCalls).toEqual([]);
    expect(await rowsFor(userId)).toEqual({
      messages: 0,
      wallets: 0,
      actions: 0,
      alerts: 0,
      events: 0,
      usage_daily: 0,
      web_sessions: 0,
      users: 0,
      rate_limits: 0,
    });
    // Counted without a user id.
    const ev = await env.DB.prepare(
      "SELECT user_id, props_json FROM events WHERE name = 'data_deleted' ORDER BY created_at DESC LIMIT 1",
    ).first<{ user_id: string | null; props_json: string }>();
    expect(ev).toEqual({ user_id: null, props_json: JSON.stringify({ channel: "whatsapp" }) });

    // The queue's second delivery of the same message finds nothing to answer.
    sent.length = 0;
    const batch = createMessageBatch("sabi-inbound", [
      { id: "q2", timestamp: new Date(), attempts: 1, body: job },
    ]);
    const ctx = createExecutionContext();
    await handleQueueBatch(batch, env, client, brain);
    expect((await getQueueResult(batch, ctx)).explicitAcks).toEqual(["q2"]);
    expect(sent).toEqual([]);
    expect(await rowsFor(userId)).toMatchObject({ users: 0, messages: 0 });
  });

  it("YES DELETE without a request, or after 10 minutes, deletes nothing", async () => {
    const sent = fakeWhatsApp();
    const userId = await makeFullUser();
    await deliver(userId, "YES DELETE");
    expect(sent).toEqual([NO_DELETE_PENDING_REPLY.en]);

    await env.DB.prepare(
      "INSERT INTO events (id, user_id, name, created_at) VALUES (?, ?, 'delete_requested', ?)",
    )
      .bind(crypto.randomUUID(), userId, Date.now() - DELETE_CONFIRM_WINDOW_MS - 1000)
      .run();
    await deliver(userId, "YES DELETE");
    expect(sent).toEqual([NO_DELETE_PENDING_REPLY.en, NO_DELETE_PENDING_REPLY.en]);
    expect((await rowsFor(userId)).users).toBe(1);
    expect(brainCalls).toEqual([]);
  });

  it("a seed phrase still gets the secret warning first", async () => {
    const sent = fakeWhatsApp();
    const userId = await makeFullUser();
    await env.DB.prepare("UPDATE users SET language = NULL WHERE id = ?").bind(userId).run();
    await deliver(userId, `delete my data ${SEED}`, { secretWarning: true });
    expect(sent).toEqual([SECRET_WARNING]);
  });

  it("other messages still go to the brain", async () => {
    const sent = fakeWhatsApp();
    const userId = await makeFullUser();
    await deliver(userId, "How do I delete my data?");
    expect(brainCalls).toEqual(["How do I delete my data?"]);
    expect(sent).toEqual(["brain reply"]);
  });
});

describe("delete my data in the web chat", () => {
  function chatApp() {
    const a = new Hono<{ Bindings: Env }>();
    a.route(
      "/api/chat",
      chatApi(async () => ({ text: "brain reply", language: "en" })),
    );
    return a;
  }
  const post = (a: Hono<{ Bindings: Env }>, body: unknown) =>
    a.request(
      `${BASE}/api/chat`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: BASE,
          "CF-Connecting-IP": "203.0.113.9",
        },
        body: JSON.stringify(body),
      },
      env,
    );

  it("asks, then deletes the web user and its session", async () => {
    await env.DB.prepare("DELETE FROM rate_limits").run();
    const a = chatApp();
    const first = (await (await post(a, { text: "hello", lang: "en" })).json()) as {
      sessionId: string;
    };
    const ask = (await (
      await post(a, { sessionId: first.sessionId, text: "delete my data", lang: "en" })
    ).json()) as {
      sessionId: string;
      reply: string;
    };
    expect(ask.reply).toBe(DELETE_CONFIRM_PROMPT.en);
    expect(ask.sessionId).toBe(first.sessionId);
    const userRow = await env.DB.prepare(
      "SELECT user_id FROM events WHERE name = 'delete_requested' ORDER BY created_at DESC LIMIT 1",
    ).first<{ user_id: string }>();
    const userId = userRow!.user_id;
    expect((await rowsFor(userId)).messages).toBeGreaterThan(0);

    const done = (await (
      await post(a, { sessionId: first.sessionId, text: "YES DELETE", lang: "en" })
    ).json()) as {
      sessionId?: string;
      reply: string;
      deleted?: boolean;
    };
    expect(done.deleted).toBe(true);
    expect(done.sessionId).toBeUndefined();
    expect(Object.values(await rowsFor(userId)).every((n) => n === 0)).toBe(true);

    // The old session id now starts a brand-new user.
    const again = (await (
      await post(a, { sessionId: first.sessionId, text: "hi", lang: "en" })
    ).json()) as {
      sessionId: string;
    };
    expect(again.sessionId).not.toBe(first.sessionId);
  });
});

describe("public pages", () => {
  it("landing page: WhatsApp link from the config, web chat, privacy and attribution", async () => {
    const res = await app.request(`${BASE}/`, {}, env);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Security-Policy")).toContain("default-src 'none'");
    const html = await res.text();
    expect(html).toContain(`href="https://wa.me/${env.WHATSAPP_DISPLAY_NUMBER}?text=Hi%20Sabi"`);
    expect(html).toContain('href="/try"');
    expect(html).toContain('href="/privacy"');
    expect(html).not.toContain("{{");
  });

  it("falls back to the web chat when no number is set", () => {
    expect(whatsappLink({ WHATSAPP_DISPLAY_NUMBER: "" })).toBe("/try");
    expect(whatsappLink({ WHATSAPP_DISPLAY_NUMBER: "+234 705 993 8471" })).toBe(
      "https://wa.me/2347059938471?text=Hi%20Sabi",
    );
  });

  it("privacy note explains delete my data and names who processes data", async () => {
    const res = await app.request(`${BASE}/privacy`, {}, env);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("delete my data");
    expect(html).toContain("YES DELETE");
    for (const p of ["Meta", "Anthropic", "CoinGecko", "Helius", "Speko", "Cloudflare"])
      expect(html).toContain(p);
    expect(html).not.toContain("{{");
  });

  it("every page that shows data has the CoinGecko attribution", async () => {
    for (const path of ["/", "/try", "/privacy", "/a/not-a-real-token"]) {
      const html = await (await app.request(`${BASE}${path}`, {}, env)).text();
      expect(html, path).toMatch(/data by\s*<a href="https:\/\/www\.coingecko\.com\/en\/api"/i);
    }
  });
});
