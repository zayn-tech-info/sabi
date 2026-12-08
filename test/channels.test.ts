import { createExecutionContext, createMessageBatch, getQueueResult } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { channelErrorInfo, type ChatClient } from "../src/channels/types";
import { WhatsAppClient, WhatsAppError } from "../src/clients/whatsapp";
import { chatClientDeps, handleQueueBatch, type Answerer } from "../src/queue/consumer";
import { jobChannel, type InboundJob } from "../src/queue/types";

const defaultFactory = chatClientDeps.factory;
afterEach(() => {
  chatClientDeps.factory = defaultFactory;
  vi.restoreAllMocks();
});

/** A chat client that only records what Sabi sends. */
function fakeClient() {
  const sent: { to: string; body: string }[] = [];
  const typing: string[] = [];
  const client: ChatClient = {
    sendText: async (to, body) => {
      sent.push({ to, body });
      return `tg:555:${sent.length + 100}`;
    },
    markRead: async (id) => {
      typing.push(id);
    },
    downloadMedia: async () => ({ data: new ArrayBuffer(0), mimeType: "audio/ogg" }),
  };
  return { client, sent, typing };
}

async function userWithMessage(
  col: "wa_id" | "tg_id",
  handle: string,
  messageId: string,
): Promise<string> {
  const id = crypto.randomUUID();
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO users (id, ${col}, created_at) VALUES (?, ?, ?)`).bind(
      id,
      handle,
      now,
    ),
    env.DB.prepare(
      `INSERT INTO messages (id, wa_message_id, user_id, direction, kind, text, created_at)
       VALUES (?, ?, ?, 'in', 'text', 'hi', ?)`,
    ).bind(crypto.randomUUID(), messageId, id, now),
  ]);
  return id;
}

function telegramJob(userId: string, chatId: string, messageId: string): InboundJob {
  return {
    type: "telegram_inbound",
    channel: "telegram",
    userId,
    waId: chatId,
    waMessageId: messageId,
    kind: "text",
    text: "hi",
  };
}

describe("channel helpers", () => {
  it("reads retry info from any channel's errors", () => {
    expect(channelErrorInfo(new WhatsAppError("x", 429))).toMatchObject({
      status: 429,
      retryable: true,
      outsideWindow: false,
    });
    expect(channelErrorInfo(new WhatsAppError("x", 400, 131047))).toMatchObject({
      retryable: false,
      outsideWindow: true,
      code: 131047,
    });
    // A bug in Sabi's own code (not a channel error): retry, status unknown.
    expect(channelErrorInfo(new TypeError("boom"))).toEqual({
      status: undefined,
      code: undefined,
      retryable: true,
      outsideWindow: false,
    });
  });

  it("treats older jobs without a channel as WhatsApp", () => {
    const base = { userId: "u", waId: "1", waMessageId: "m", kind: "text" as const };
    expect(jobChannel({ type: "whatsapp_inbound", ...base })).toBe("whatsapp");
    expect(jobChannel({ type: "telegram_inbound", ...base })).toBe("telegram");
  });

  it("keeps one Sabi user per Telegram chat", async () => {
    const now = Date.now();
    await env.DB.prepare("INSERT INTO users (id, tg_id, created_at) VALUES (?, '777', ?)")
      .bind(crypto.randomUUID(), now)
      .run();
    await expect(
      env.DB.prepare("INSERT INTO users (id, tg_id, created_at) VALUES (?, '777', ?)")
        .bind(crypto.randomUUID(), now)
        .run(),
    ).rejects.toThrow(/UNIQUE/);
  });
});

describe("queue consumer: channels", () => {
  it("answers a Telegram job with the Telegram client and tells the brain the channel", async () => {
    const { client, sent, typing } = fakeClient();
    chatClientDeps.factory = (channel) => {
      if (channel !== "telegram") throw new Error("unexpected channel");
      return client;
    };
    const seen: unknown[] = [];
    const brain: Answerer = async (_e, args) => {
      seen.push(args);
      return { text: "Sabi dey here 👋" };
    };
    const msgId = `tg:555:${Math.floor(Math.random() * 1e9)}`;
    const userId = await userWithMessage("tg_id", `555${Math.random()}`, msgId);
    const batch = createMessageBatch("sabi-inbound", [
      { id: "q1", timestamp: new Date(), attempts: 1, body: telegramJob(userId, "555", msgId) },
    ]);
    const ctx = createExecutionContext();
    await handleQueueBatch(batch, env, undefined, brain);
    const result = await getQueueResult(batch, ctx);

    expect(result.explicitAcks).toEqual(["q1"]);
    expect(sent).toEqual([{ to: "555", body: "Sabi dey here 👋" }]);
    expect(typing).toEqual([msgId]);
    expect(seen[0]).toMatchObject({ userId, channel: "telegram", waMessageId: msgId });
    const out = await env.DB.prepare(
      "SELECT text FROM messages WHERE user_id = ? AND direction = 'out'",
    )
      .bind(userId)
      .first<{ text: string }>();
    expect(out?.text).toBe("Sabi dey here 👋");
    const done = await env.DB.prepare("SELECT done_at FROM messages WHERE wa_message_id = ?")
      .bind(msgId)
      .first<{ done_at: number | null }>();
    expect(done?.done_at).toBeTruthy();
  });

  it("a missing Telegram setup never holds up WhatsApp messages", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const waSends: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as { status?: string; to?: string };
      if (body.to) waSends.push(body.to);
      return new Response(
        JSON.stringify(
          body.status === "read" ? { success: true } : { messages: [{ id: "wamid.O" }] },
        ),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });
    const wa = new WhatsAppClient({ token: "t", phoneNumberId: "111", graphVersion: "v27.0" });
    const brain: Answerer = async () => ({ text: "ok" });

    const tgMsg = `tg:556:${Math.floor(Math.random() * 1e9)}`;
    const tgUser = await userWithMessage("tg_id", `556${Math.random()}`, tgMsg);
    const waMsg = `wamid.${crypto.randomUUID()}`;
    const waUser = await userWithMessage("wa_id", `234${Math.floor(Math.random() * 1e10)}`, waMsg);
    const waJob: InboundJob = {
      type: "whatsapp_inbound",
      userId: waUser,
      waId: "2348000000009",
      waMessageId: waMsg,
      kind: "text",
      text: "hi",
    };
    const batch = createMessageBatch("sabi-inbound", [
      { id: "tg", timestamp: new Date(), attempts: 1, body: telegramJob(tgUser, "556", tgMsg) },
      { id: "wa", timestamp: new Date(), attempts: 1, body: waJob },
    ]);
    const ctx = createExecutionContext();
    // The default factory has no Telegram client yet (issue #47): that job waits for a retry.
    await handleQueueBatch(batch, env, wa, brain);
    const result = await getQueueResult(batch, ctx);

    expect(result.retryMessages.map((m) => m.msgId)).toEqual(["tg"]);
    expect(result.explicitAcks).toEqual(["wa"]);
    expect(waSends).toEqual(["2348000000009"]);
  });
});
