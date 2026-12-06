// ISSUE-14 chaos tests: when things break (the brain throws, Claude is down or slow, the database
// fails after a send, WhatsApp refuses a message, bad input), users get a friendly reply, never
// silence, a crash or a duplicate.
import Anthropic from "@anthropic-ai/sdk";
import { createExecutionContext, createMessageBatch, getQueueResult } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { notifyUser } from "../src/actions/notify";
import { BRAIN_MODEL, FAST_MODEL } from "../src/brain/claude";
import { FALLBACK_REPLY } from "../src/brain/prompt";
import { respond } from "../src/brain/respond";
import { CoinGeckoClient } from "../src/clients/coingecko";
import { WhatsAppClient, WhatsAppError } from "../src/clients/whatsapp";
import { app } from "../src/index";
import { busyReply, capReply, secretWarning, unsupportedReply } from "../src/lib/replies";
import { handleQueueBatch, type Answerer } from "../src/queue/consumer";
import type { InboundJob } from "../src/queue/types";
import { WEB_CHAT, chatApi } from "../src/routes/chat";
import { signBody } from "../src/whatsapp/signature";
import status from "./fixtures/whatsapp/status.json";

const BASE = "https://sabi.gift-card-balance-checker.workers.dev";
// A made-up 12-word phrase from the BIP-39 list (the seed-phrase check must catch it).
const SEED = "abandon ability able about above absent absorb abstract absurd abuse access accident";

const client = new WhatsAppClient({
  token: "test-token",
  phoneNumberId: "111",
  graphVersion: "v27.0",
});

function graph(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** Fake WhatsApp: records sent texts; `send` decides each answer. */
function fakeWhatsApp(
  send: () => Response = () => graph(200, { messages: [{ id: `wamid.${crypto.randomUUID()}` }] }),
) {
  const sent: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
    const body = JSON.parse(String(init?.body)) as { status?: string; text?: { body: string } };
    if (body.status === "read") return graph(200, { success: true });
    sent.push(body.text!.body);
    return send();
  });
  return sent;
}

async function makeUser(language: string | null = null): Promise<string> {
  const id = crypto.randomUUID();
  await env.DB.prepare("INSERT INTO users (id, wa_id, language, created_at) VALUES (?, ?, ?, ?)")
    .bind(id, `234${Math.floor(Math.random() * 1e10)}`, language, Date.now())
    .run();
  return id;
}

/** A queued text message, saved first like the webhook does. */
async function inbound(userId: string, extra: Partial<InboundJob> = {}): Promise<InboundJob> {
  const j: InboundJob = {
    type: "whatsapp_inbound",
    userId,
    waId: "2348000000001",
    waMessageId: `wamid.${crypto.randomUUID()}`,
    kind: "text",
    text: "how far",
    ...extra,
  };
  await env.DB.prepare(
    `INSERT INTO messages (id, wa_message_id, user_id, direction, kind, text, created_at)
     VALUES (?, ?, ?, 'in', ?, ?, ?)`,
  )
    .bind(crypto.randomUUID(), j.waMessageId, userId, j.kind, j.text ?? null, Date.now())
    .run();
  return j;
}

async function deliver(j: InboundJob, answer: Answerer, attempts = 1) {
  const batch = createMessageBatch("sabi-inbound", [
    { id: "q1", timestamp: new Date(), attempts, body: j },
  ]);
  const ctx = createExecutionContext();
  await handleQueueBatch(batch, env, client, answer);
  return getQueueResult(batch, ctx);
}

const doneAt = async (waMessageId: string) =>
  (
    await env.DB.prepare("SELECT done_at FROM messages WHERE wa_message_id = ?")
      .bind(waMessageId)
      .first<{ done_at: number | null }>()
  )?.done_at ?? null;

const events = async (name: string, userId: string) =>
  (
    await env.DB.prepare("SELECT props_json FROM events WHERE name = ? AND user_id = ?")
      .bind(name, userId)
      .all<{ props_json: string }>()
  ).results.map((r) => JSON.parse(r.props_json) as Record<string, unknown>);

let logs: string[] = [];
beforeEach(() => {
  logs = [];
  const keep = (...a: unknown[]) => void logs.push(a.map(String).join(" "));
  vi.spyOn(console, "log").mockImplementation(keep);
  vi.spyOn(console, "warn").mockImplementation(keep);
  vi.spyOn(console, "error").mockImplementation(keep);
});
afterEach(() => vi.restoreAllMocks());

describe("WhatsApp queue under failure", () => {
  it("the brain throws: a fallback in the user's language, marked done, no retry", async () => {
    const sent = fakeWhatsApp();
    const userId = await makeUser("en");
    const j = await inbound(userId);
    const boom: Answerer = async () => {
      throw new Error("ANTHROPIC_API_KEY missing");
    };
    const result = await deliver(j, boom);
    expect(result.explicitAcks).toEqual(["q1"]);
    expect(result.retryMessages).toEqual([]);
    expect(sent).toEqual([FALLBACK_REPLY.en]);
    expect(await doneAt(j.waMessageId)).not.toBeNull();
    expect(await events("answer_failed", userId)).toHaveLength(1);
    expect(logs.join("\n")).toContain("answer_failed");
  });

  it("the database fails after the send: no second send, even when the message comes again", async () => {
    const sent = fakeWhatsApp();
    const j = await inbound(await makeUser());
    const brain: Answerer = async () => ({ text: "Sabi dey here 👋" });
    vi.spyOn(env.DB, "batch").mockRejectedValueOnce(new Error("D1_ERROR: storage down"));

    expect((await deliver(j, brain)).explicitAcks).toEqual(["q1"]);
    expect(logs.join("\n")).toContain("reply_store_failed");
    expect(await doneAt(j.waMessageId)).not.toBeNull();

    // A late duplicate delivery of the same message: already done, nothing sent.
    expect((await deliver(j, brain, 2)).explicitAcks).toEqual(["q1"]);
    expect(sent).toEqual(["Sabi dey here 👋"]);
  });

  it("WhatsApp says the 24-hour window is over (131047): acked and logged, not retried", async () => {
    fakeWhatsApp(() => graph(400, { error: { message: "Re-engagement message", code: 131047 } }));
    const j = await inbound(await makeUser());
    const result = await deliver(j, async () => ({ text: "hi" }));
    expect(result.explicitAcks).toEqual(["q1"]);
    expect(result.retryMessages).toEqual([]);
    expect(logs.join("\n")).toContain("wa_outside_window");
    expect(new WhatsAppError("x", 400, 131047).outsideWindow).toBe(true);
    expect(new WhatsAppError("x", 400, 100).outsideWindow).toBe(false);
  });

  it("a reply that contains a seed phrase is hidden before sending and storing", async () => {
    const sent = fakeWhatsApp();
    const userId = await makeUser();
    const j = await inbound(userId);
    await deliver(j, async () => ({ text: `Your words: ${SEED}` }));
    expect(sent).toEqual(["Your words: [hidden by Sabi]"]);
    const stored = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM messages WHERE user_id = ? AND text LIKE '%abandon%'",
    )
      .bind(userId)
      .first<{ n: number }>();
    expect(stored!.n).toBe(0);
  });

  it("fixed replies use the user's saved language", async () => {
    const sent = fakeWhatsApp();
    const yo = await makeUser("yo");
    await deliver(await inbound(yo, { kind: "unsupported", text: undefined }), async () => ({
      text: "",
    }));
    const en = await makeUser("en");
    await deliver(await inbound(en, { secretWarning: true, text: "[hidden]" }), async () => ({
      text: "",
    }));
    expect(sent).toEqual([unsupportedReply("yo"), secretWarning("en")]);
  });
});

describe("notifyUser under failure", () => {
  it("WhatsApp refuses (131047): the message is still stored, and nothing throws", async () => {
    fakeWhatsApp(() => graph(400, { error: { message: "Re-engagement message", code: 131047 } }));
    const userId = await makeUser("en");
    await notifyUser(env, userId, () => "Practice swap done ✅", client);
    const row = await env.DB.prepare(
      "SELECT text, wa_message_id FROM messages WHERE user_id = ? AND direction = 'out'",
    )
      .bind(userId)
      .first();
    expect(row).toEqual({ text: "Practice swap done ✅", wa_message_id: null });
    expect(logs.join("\n")).toContain("wa_outside_window");
  });
});

describe("web chat under failure", () => {
  function send(a: Hono<{ Bindings: Env }>, body: unknown, e: Env = env) {
    return a.request(
      `${BASE}/api/chat`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "CF-Connecting-IP": `198.51.100.${Math.floor(Math.random() * 200)}`,
        },
        body: JSON.stringify(body),
      },
      e,
    );
  }

  beforeEach(async () => {
    await env.DB.prepare("DELETE FROM rate_limits").run();
  });

  it("the brain throws: 200 with a friendly reply in the page's language, and it is saved", async () => {
    const a = new Hono<{ Bindings: Env }>();
    a.route(
      "/api/chat",
      chatApi(async () => {
        throw new Error("boom");
      }),
    );
    const res = await send(a, { text: "How much is SOL?", lang: "en" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { reply: string; sessionId: string };
    expect(body.reply).toBe(FALLBACK_REPLY.en);
    const hist = await a.request(
      `${BASE}/api/chat/history`,
      { method: "POST", body: JSON.stringify({ sessionId: body.sessionId }) },
      env,
    );
    const { messages } = (await hist.json()) as { messages: { from: string; text: string }[] };
    expect(messages.map((m) => m.from)).toEqual(["you", "sabi"]);
  });

  it("the daily cap reply follows the page's language", async () => {
    const a = new Hono<{ Bindings: Env }>();
    a.route(
      "/api/chat",
      chatApi(async () => ({ text: "ok", language: "en" }), { ...WEB_CHAT, dailyLimit: 0 }),
    );
    const res = await send(a, { text: "hello", lang: "yo" });
    expect(res.status).toBe(429);
    expect(((await res.json()) as { reply: string }).reply).toBe(busyReply("yo"));
  });

  it("a broken database gives a JSON 500 from the API, never a stack trace", async () => {
    const broken = {
      ...env,
      DB: {
        prepare: () => {
          throw new Error("D1_ERROR: secret internals");
        },
        batch: () => Promise.reject(new Error("D1_ERROR")),
      },
    } as unknown as Env;
    const res = await send(app, { text: "hi" }, broken);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "server_error" });
    expect(logs.join("\n")).toContain("unhandled_error");
  });
});

// ---------- respond(): the real brain path with a fake Claude ----------

function claudeAnswering(answer: (body: { model: string }) => Response) {
  const requests: { model: string }[] = [];
  const claude = new Anthropic({
    apiKey: "test-anthropic-key",
    maxRetries: 0,
    fetch: (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { model: string };
      requests.push(body);
      return answer(body);
    }) as unknown as typeof fetch,
  });
  return { claude, requests };
}

const say = (text: string, usage = { input_tokens: 100, output_tokens: 20 }) =>
  graph(200, {
    id: `msg_${crypto.randomUUID()}`,
    type: "message",
    role: "assistant",
    model: BRAIN_MODEL,
    content: [{ type: "text", text }],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage,
  });

const cg = () =>
  new CoinGeckoClient({ apiKey: "k", cache: null, memory: new Map(), sleep: async () => {} });

describe("respond() under failure", () => {
  it("Claude answers 429 (overloaded): the fallback reply, no throw", async () => {
    const userId = await makeUser("pcm");
    const { claude } = claudeAnswering(() =>
      graph(429, { type: "error", error: { type: "rate_limit_error", message: "slow down" } }),
    );
    const res = await respond(
      env,
      { userId, text: "wetin be SOL price", waMessageId: null },
      { claude, cg: cg(), helius: null, swap: null },
    );
    expect(res).toMatchObject({ outcome: "fallback", text: FALLBACK_REPLY.pcm });
  });

  it("Claude can't be reached (network error or timeout): the fallback reply", async () => {
    const userId = await makeUser("en");
    const claude = new Anthropic({
      apiKey: "test-anthropic-key",
      maxRetries: 0,
      fetch: (async () => {
        throw new TypeError("network timeout");
      }) as unknown as typeof fetch,
    });
    const res = await respond(
      env,
      { userId, text: "price of sol please", waMessageId: null },
      { claude, cg: cg(), helius: null, swap: null },
    );
    expect(res).toMatchObject({ outcome: "fallback", text: FALLBACK_REPLY.en });
  });

  it("adds up the day's tokens (language check + brain) and records a brain_turn", async () => {
    const userId = await makeUser("en");
    const { claude } = claudeAnswering((b) =>
      b.model === FAST_MODEL
        ? say('{"language":"en"}', { input_tokens: 50, output_tokens: 5 })
        : say("SOL is about ₦240,000."),
    );
    await respond(
      env,
      { userId, text: "what is the SOL price", waMessageId: null, channel: "web" },
      { claude, cg: cg(), helius: null, swap: null },
    );
    const row = await env.DB.prepare(
      "SELECT input_tokens, output_tokens, calls FROM usage_daily WHERE user_id = ?",
    )
      .bind(userId)
      .first();
    expect(row).toEqual({ input_tokens: 150, output_tokens: 25, calls: 2 });
    const [turn] = await events("brain_turn", userId);
    expect(turn).toMatchObject({
      channel: "web",
      outcome: "answered",
      tools: [],
      usageIn: 150,
      usageOut: 25,
    });
  });

  it("over the daily token cap: the cap reply, and Claude is never called", async () => {
    const userId = await makeUser("en");
    const day = new Date().toISOString().slice(0, 10);
    await env.DB.prepare(
      "INSERT INTO usage_daily (user_id, day, input_tokens, output_tokens, calls) VALUES (?, ?, ?, ?, 1)",
    )
      .bind(userId, day, 1500, 600)
      .run();
    const { claude, requests } = claudeAnswering(() => say("should not happen"));
    const capped = { ...env, DAILY_TOKEN_CAP: "2000" } as unknown as Env;
    const res = await respond(
      capped,
      { userId, text: "what is the SOL price", waMessageId: null },
      { claude, cg: cg(), helius: null, swap: null },
    );
    expect(res).toMatchObject({ outcome: "capped", text: capReply("en") });
    expect(requests).toHaveLength(0);
    expect(await events("brain_turn", userId)).toEqual([
      expect.objectContaining({ outcome: "capped" }),
    ]);
  });
});

// ---------- Bad input on every POST route ----------

describe("bad input on every POST route gets a 4xx, never a crash", () => {
  const garbage = ["", "{not json", "[]", "null", JSON.stringify({ text: 42 }), "x".repeat(5000)];
  const routes = [
    "/api/chat",
    "/api/chat/history",
    "/api/actions/not-a-token/open",
    "/api/actions/not-a-token/verify-signature",
    "/api/actions/not-a-token/build",
    "/api/actions/not-a-token/submit",
    "/api/actions/not-a-token/client-log",
    "/webhooks/whatsapp",
    "/admin/brain",
  ];

  for (const path of routes) {
    it(`POST ${path}`, async () => {
      await env.DB.prepare("DELETE FROM rate_limits").run();
      for (const body of garbage) {
        const res = await app.request(
          `${BASE}${path}`,
          { method: "POST", headers: { "Content-Type": "application/json" }, body },
          env,
        );
        // /history answers an unknown session with an empty list; client-log just ignores it.
        expect(res.status, `${path} with ${body.slice(0, 20)}`).toBeGreaterThanOrEqual(200);
        expect(res.status, `${path} with ${body.slice(0, 20)}`).toBeLessThan(500);
      }
    });
  }

  it("a failed delivery status from WhatsApp is logged with its code only", async () => {
    const p = structuredClone(status) as unknown as {
      entry: { changes: { value: { statuses: Record<string, unknown>[] } }[] }[];
    };
    Object.assign(p.entry[0]!.changes[0]!.value.statuses[0]!, {
      status: "failed",
      errors: [{ code: 131047, title: "Re-engagement message" }],
    });
    const body = JSON.stringify(p);
    const res = await app.request(
      `${BASE}/webhooks/whatsapp`,
      {
        method: "POST",
        body,
        headers: { "X-Hub-Signature-256": await signBody(body, "test-app-secret") },
      },
      env,
    );
    expect(res.status).toBe(200);
    const joined = logs.join("\n");
    expect(joined).toContain("wa_outside_window");
    expect(joined).not.toContain("2348000000001");
  });
});
