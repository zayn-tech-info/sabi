import { createExecutionContext, createMessageBatch, getQueueResult } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WhatsAppClient } from "../src/clients/whatsapp";
import {
  SECRET_WARNING,
  UNSUPPORTED_REPLY,
  VOICE_SOON_REPLY,
  handleQueueBatch,
  type Answerer,
} from "../src/queue/consumer";
import type { InboundJob } from "../src/queue/types";

const client = new WhatsAppClient({
  token: "test-token",
  phoneNumberId: "111",
  graphVersion: "v27.0",
});
const GRAPH = "https://graph.facebook.com/v27.0/111/messages";

/** Stands in for the Claude brain (tested in brain.test.ts). */
const ECHO_REPLY = "Sabi dey here 👋";
const brain: Answerer = async () => ({ text: ECHO_REPLY });

async function makeUser(): Promise<string> {
  const id = crypto.randomUUID();
  await env.DB.prepare("INSERT INTO users (id, wa_id, created_at) VALUES (?, ?, ?)")
    .bind(id, `234${Math.floor(Math.random() * 1e10)}`, Date.now())
    .run();
  return id;
}

function job(userId: string, waMessageId = `wamid.${crypto.randomUUID()}`): InboundJob {
  return {
    type: "whatsapp_inbound",
    userId,
    waId: "2348000000001",
    waMessageId,
    kind: "text",
    text: "hi",
  };
}

function graphResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

afterEach(() => vi.restoreAllMocks());

describe("queue consumer (reply)", () => {
  it("marks the message read, replies, stores the reply and acks", async () => {
    const calls: { url: string; body: Record<string, unknown>; auth: string | null }[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      calls.push({
        url: String(input),
        body,
        auth: new Headers(init?.headers).get("Authorization"),
      });
      return body.status === "read"
        ? graphResponse(200, { success: true })
        : graphResponse(200, { messages: [{ id: "wamid.OUT-REPLY-1" }] });
    });

    const userId = await makeUser();
    const j = job(userId, "wamid.IN-1");
    const batch = createMessageBatch("sabi-inbound", [
      { id: "q1", timestamp: new Date(), attempts: 1, body: j },
    ]);
    const ctx = createExecutionContext();
    await handleQueueBatch(batch, env, client, brain);
    const result = await getQueueResult(batch, ctx);

    expect(result.explicitAcks).toEqual(["q1"]);
    // Both calls happen (at the same time), so check them without relying on order.
    expect(calls).toHaveLength(2);
    for (const c of calls) expect(c).toMatchObject({ url: GRAPH, auth: "Bearer test-token" });
    const read = calls.find((c) => c.body.status === "read");
    const send = calls.find((c) => c.body.type === "text");
    expect(read!.body).toMatchObject({
      messaging_product: "whatsapp",
      status: "read",
      message_id: "wamid.IN-1",
    });
    expect(send!.body).toMatchObject({
      messaging_product: "whatsapp",
      to: "2348000000001",
      type: "text",
      text: { body: ECHO_REPLY },
    });
    const out = await env.DB.prepare(
      "SELECT text, direction FROM messages WHERE wa_message_id = 'wamid.OUT-REPLY-1'",
    ).first();
    expect(out).toEqual({ text: ECHO_REPLY, direction: "out" });
  });

  it("still replies if marking as read fails", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return body.status === "read"
        ? graphResponse(400, { error: { message: "old message", code: 100 } })
        : graphResponse(200, { messages: [{ id: `wamid.${crypto.randomUUID()}` }] });
    });
    const batch = createMessageBatch("sabi-inbound", [
      { id: "q2", timestamp: new Date(), attempts: 1, body: job(await makeUser()) },
    ]);
    const ctx = createExecutionContext();
    await handleQueueBatch(batch, env, client, brain);
    expect((await getQueueResult(batch, ctx)).explicitAcks).toEqual(["q2"]);
  });

  it("retries when WhatsApp is busy or down (429 / 5xx / timeout)", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return body.status === "read"
        ? graphResponse(200, { success: true })
        : graphResponse(503, {});
    });
    const batch = createMessageBatch("sabi-inbound", [
      { id: "q3", timestamp: new Date(), attempts: 1, body: job(await makeUser()) },
    ]);
    const ctx = createExecutionContext();
    await handleQueueBatch(batch, env, client, brain);
    const result = await getQueueResult(batch, ctx);
    expect(result.retryMessages.map((m) => m.msgId)).toEqual(["q3"]);
    expect(result.explicitAcks).toEqual([]);
  });

  it("gives up (acks) on errors that won't fix themselves, e.g. a bad request", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return body.status === "read"
        ? graphResponse(200, { success: true })
        : graphResponse(400, { error: { message: "Invalid parameter", code: 100 } });
    });
    const batch = createMessageBatch("sabi-inbound", [
      { id: "q4", timestamp: new Date(), attempts: 1, body: job(await makeUser()) },
    ]);
    const ctx = createExecutionContext();
    await handleQueueBatch(batch, env, client, brain);
    const result = await getQueueResult(batch, ctx);
    expect(result.explicitAcks).toEqual(["q4"]);
    expect(result.retryMessages).toEqual([]);
  });

  it("drops unknown jobs instead of retrying forever", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const batch = createMessageBatch("sabi-inbound", [
      { id: "q5", timestamp: new Date(), attempts: 1, body: { hello: 1 } },
    ]);
    const ctx = createExecutionContext();
    await handleQueueBatch(batch, env, client, brain);
    expect((await getQueueResult(batch, ctx)).explicitAcks).toEqual(["q5"]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

/** Records every text Sabi sends; marking read always succeeds. */
function captureSends() {
  const sent: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
    const body = JSON.parse(String(init?.body)) as { status?: string; text?: { body: string } };
    if (body.status === "read") return graphResponse(200, { success: true });
    sent.push(body.text!.body);
    return graphResponse(200, { messages: [{ id: `wamid.${crypto.randomUUID()}` }] });
  });
  return sent;
}

/** Saves an incoming message row (as the webhook does) and returns its job. */
async function inbound(userId: string): Promise<InboundJob> {
  const j = job(userId);
  await env.DB.prepare(
    "INSERT INTO messages (id, wa_message_id, user_id, direction, kind, text, created_at) VALUES (?, ?, ?, 'in', 'text', 'hi', ?)",
  )
    .bind(crypto.randomUUID(), j.waMessageId, userId, Date.now())
    .run();
  return j;
}

async function decisionOf(j: InboundJob): Promise<string | null> {
  const row = await env.DB.prepare("SELECT rate_decision FROM messages WHERE wa_message_id = ?")
    .bind(j.waMessageId)
    .first<{ rate_decision: string | null }>();
  return row?.rate_decision ?? null;
}

async function run(e: Env, jobs: InboundJob[], attempts = 1) {
  const batch = createMessageBatch(
    "sabi-inbound",
    jobs.map((body, i) => ({ id: `m${i}`, timestamp: new Date(), attempts, body })),
  );
  const ctx = createExecutionContext();
  await handleQueueBatch(batch, e, client, brain);
  return getQueueResult(batch, ctx);
}

describe("queue consumer: safety", () => {
  it("sends a strong warning when the user pasted their secret words", async () => {
    const sent = captureSends();
    const userId = await makeUser();
    const result = await run(env, [
      { ...job(userId), text: "my words: [hidden by Sabi]", secretWarning: true },
    ]);
    expect(result.explicitAcks).toEqual(["m0"]);
    expect(sent).toEqual([SECRET_WARNING]);
    const ev = await env.DB.prepare("SELECT name FROM events WHERE user_id = ?")
      .bind(userId)
      .first<{ name: string }>();
    expect(ev?.name).toBe("secret_warning_sent");
  });

  it("rate limit: says 'slow down' once, then stays quiet", async () => {
    const sent = captureSends();
    const e = { ...env, RATE_LIMIT_MESSAGES: "2" } as unknown as Env;
    const userId = await makeUser();
    const result = await run(e, [job(userId), job(userId), job(userId), job(userId), job(userId)]);
    expect(result.explicitAcks).toHaveLength(5);
    expect(sent).toHaveLength(3);
    expect(sent.slice(0, 2)).toEqual([ECHO_REPLY, ECHO_REPLY]);
    expect(sent[2]).toMatch(/^Abeg, slow down small 🙏.*Try again in 5 min\.$/);
  });

  it("counts a retried message only once", async () => {
    const sent = captureSends();
    const e = { ...env, RATE_LIMIT_MESSAGES: "1" } as unknown as Env;
    const userId = await makeUser();
    const first = await inbound(userId);
    await run(e, [first]);
    await run(e, [first], 2); // WhatsApp failed after the limiter ran: same message again
    expect(sent).toEqual([ECHO_REPLY, ECHO_REPLY]);
    expect(await decisionOf(first)).toBe("allowed");
    // The limit is 1, so the next new message is over it: the retry didn't use up a slot twice.
    await run(e, [await inbound(userId)]);
    expect(sent[2]).toMatch(/^Abeg, slow down small/);
  });

  it("a retried 'slow down' notice is sent again, not the echo", async () => {
    const sent = captureSends();
    const e = { ...env, RATE_LIMIT_MESSAGES: "1" } as unknown as Env;
    const userId = await makeUser();
    await run(e, [await inbound(userId)]);
    const second = await inbound(userId);
    await run(e, [second]);
    await run(e, [second], 2);
    expect(await decisionOf(second)).toBe("notice");
    expect(sent.slice(1).every((t) => t.startsWith("Abeg, slow down small"))).toBe(true);
    expect(sent).toHaveLength(3);
  });

  it("a blocked message stays silent on retry", async () => {
    const sent = captureSends();
    const e = { ...env, RATE_LIMIT_MESSAGES: "1" } as unknown as Env;
    const userId = await makeUser();
    await run(e, [await inbound(userId), await inbound(userId)]);
    const third = await inbound(userId);
    await run(e, [third]);
    await run(e, [third], 2);
    expect(await decisionOf(third)).toBe("blocked");
    expect(sent).toHaveLength(2); // echo + one notice, nothing for the blocked message
  });

  it("keeps messages for later when the WhatsApp token is missing", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const e = { ...env, WHATSAPP_TOKEN: "" } as unknown as Env;
    const batch = createMessageBatch("sabi-inbound", [
      { id: "t1", timestamp: new Date(), attempts: 1, body: job(await makeUser()) },
    ]);
    const ctx = createExecutionContext();
    await handleQueueBatch(batch, e, undefined, brain);
    const result = await getQueueResult(batch, ctx);
    expect(result.retryBatch.retry).toBe(true);
    expect(String(error.mock.calls[0]![0])).toContain("WHATSAPP_TOKEN");
  });
});

describe("queue consumer: what gets answered how", () => {
  it("passes text messages to the brain and logs how it answered", async () => {
    const sent = captureSends();
    const userId = await makeUser();
    const j = await inbound(userId);
    const seen: unknown[] = [];
    const fake: Answerer = async (_e, args) => {
      seen.push(args);
      return {
        text: "₦1,530 for $1",
        outcome: "answered",
        toolCalls: [{ name: "get_ngn_rate" }],
        rounds: 2,
      };
    };
    const batch = createMessageBatch("sabi-inbound", [
      { id: "b1", timestamp: new Date(), attempts: 1, body: { ...j, text: "  dollar rate?  " } },
    ]);
    const ctx = createExecutionContext();
    await handleQueueBatch(batch, env, client, fake);
    expect((await getQueueResult(batch, ctx)).explicitAcks).toEqual(["b1"]);
    expect(seen).toEqual([{ userId, text: "dollar rate?", waMessageId: j.waMessageId }]);
    expect(sent).toEqual(["₦1,530 for $1"]);
    const ev = await env.DB.prepare(
      "SELECT props_json FROM events WHERE user_id = ? AND name = 'reply_sent'",
    )
      .bind(userId)
      .first<{ props_json: string }>();
    expect(JSON.parse(ev!.props_json)).toMatchObject({
      outcome: "answered",
      tools: ["get_ngn_rate"],
      rounds: 2,
    });
  });

  it("voice notes and stickers get a short note, without calling the brain", async () => {
    const sent = captureSends();
    const userId = await makeUser();
    const fake = vi.fn<Answerer>();
    const batch = createMessageBatch("sabi-inbound", [
      {
        id: "v1",
        timestamp: new Date(),
        attempts: 1,
        body: { ...job(userId), kind: "audio", text: undefined },
      },
      {
        id: "u1",
        timestamp: new Date(),
        attempts: 1,
        body: { ...job(userId), kind: "unsupported", text: undefined },
      },
    ]);
    const ctx = createExecutionContext();
    await handleQueueBatch(batch, env, client, fake);
    expect((await getQueueResult(batch, ctx)).explicitAcks).toEqual(["v1", "u1"]);
    expect(sent).toEqual([VOICE_SOON_REPLY, UNSUPPORTED_REPLY]);
    expect(fake).not.toHaveBeenCalled();
  });

  it("never sends a seed-phrase message to the brain", async () => {
    captureSends();
    const fake = vi.fn<Answerer>();
    await (async () => {
      const batch = createMessageBatch("sabi-inbound", [
        {
          id: "s1",
          timestamp: new Date(),
          attempts: 1,
          body: { ...job(await makeUser()), text: "[hidden by Sabi]", secretWarning: true },
        },
      ]);
      await handleQueueBatch(batch, env, client, fake);
    })();
    expect(fake).not.toHaveBeenCalled();
  });
});
