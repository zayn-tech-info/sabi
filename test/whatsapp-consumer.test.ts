import { createExecutionContext, createMessageBatch, getQueueResult } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WhatsAppClient } from "../src/clients/whatsapp";
import { ECHO_REPLY, handleQueueBatch } from "../src/queue/consumer";
import type { InboundJob } from "../src/queue/types";

const client = new WhatsAppClient({
  token: "test-token",
  phoneNumberId: "111",
  graphVersion: "v27.0",
});
const GRAPH = "https://graph.facebook.com/v27.0/111/messages";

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

describe("queue consumer (echo reply)", () => {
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
    await handleQueueBatch(batch, env, client);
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
    await handleQueueBatch(batch, env, client);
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
    await handleQueueBatch(batch, env, client);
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
    await handleQueueBatch(batch, env, client);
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
    await handleQueueBatch(batch, env, client);
    expect((await getQueueResult(batch, ctx)).explicitAcks).toEqual(["q5"]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
