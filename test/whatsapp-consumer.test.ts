import { createExecutionContext, createMessageBatch, getQueueResult } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WhatsAppClient } from "../src/clients/whatsapp";
import {
  BUSY_RETRY_SECONDS,
  CLAIM_STALE_MS,
  SECRET_WARNING,
  UNSUPPORTED_REPLY,
  handleQueueBatch,
  type Answerer,
} from "../src/queue/consumer";
import type { InboundJob } from "../src/queue/types";
import { NOT_HEARD_REPLY, STT_KEYWORDS } from "../src/voice/transcribe";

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
/** Records what Sabi sends. The first `failSends` sends fail (WhatsApp down), as before a retry. */
function captureSends(failSends = 0) {
  const sent: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
    const body = JSON.parse(String(init?.body)) as { status?: string; text?: { body: string } };
    if (body.status === "read") return graphResponse(200, { success: true });
    if (failSends > 0) {
      failSends--;
      return graphResponse(503, {});
    }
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
    const sent = captureSends(1); // WhatsApp fails after the limiter ran: same message again
    const e = { ...env, RATE_LIMIT_MESSAGES: "1" } as unknown as Env;
    const userId = await makeUser();
    const first = await inbound(userId);
    const r1 = await run(e, [first]);
    expect(r1.retryMessages.map((m) => m.msgId)).toEqual(["m0"]);
    // The failed try released its claim, so the retry answers at once (not "busy").
    const r2 = await run(e, [first], 2);
    expect(r2.explicitAcks).toEqual(["m0"]);
    expect(sent).toEqual([ECHO_REPLY]);
    expect(await decisionOf(first)).toBe("allowed");
    // The limit is 1, so the next new message is over it: the retry didn't use up a slot twice.
    await run(e, [await inbound(userId)]);
    expect(sent[1]).toMatch(/^Abeg, slow down small/);
  });

  it("a retried 'slow down' notice is sent again, not the echo", async () => {
    const sent = captureSends();
    const e = { ...env, RATE_LIMIT_MESSAGES: "1" } as unknown as Env;
    const userId = await makeUser();
    await run(e, [await inbound(userId)]);
    const second = await inbound(userId);
    vi.restoreAllMocks();
    const retried = captureSends(1);
    await run(e, [second]); // the notice fails to send
    await run(e, [second], 2);
    expect(await decisionOf(second)).toBe("notice");
    expect(sent).toEqual([ECHO_REPLY]);
    expect(retried).toHaveLength(1);
    expect(retried[0]).toMatch(/^Abeg, slow down small/);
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
    // Kept for later (retried), not lost and not acked.
    expect(result.retryMessages.map((m) => m.msgId)).toEqual(["t1"]);
    expect(result.explicitAcks).toEqual([]);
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

  it("stickers get a short note, without calling the brain", async () => {
    const sent = captureSends();
    const userId = await makeUser();
    const fake = vi.fn<Answerer>();
    const batch = createMessageBatch("sabi-inbound", [
      {
        id: "u1",
        timestamp: new Date(),
        attempts: 1,
        body: { ...job(userId), kind: "unsupported", text: undefined },
      },
    ]);
    const ctx = createExecutionContext();
    await handleQueueBatch(batch, env, client, fake);
    expect((await getQueueResult(batch, ctx)).explicitAcks).toEqual(["u1"]);
    expect(sent).toEqual([UNSUPPORTED_REPLY]);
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

describe("queue consumer: each message answered exactly once", () => {
  async function setClaim(j: InboundJob, claimedAt: number) {
    await env.DB.prepare("UPDATE messages SET claimed_at = ? WHERE wa_message_id = ?")
      .bind(claimedAt, j.waMessageId)
      .run();
  }

  it("two deliveries of the same message give one reply", async () => {
    const sent = captureSends();
    const j = await inbound(await makeUser());
    expect((await run(env, [j])).explicitAcks).toEqual(["m0"]);
    expect((await run(env, [j], 2)).explicitAcks).toEqual(["m0"]);
    expect(sent).toEqual([ECHO_REPLY]);
  });

  it("while the fast path is still answering, the queue checks again in 30 s", async () => {
    const sent = captureSends();
    const j = await inbound(await makeUser());
    await setClaim(j, Date.now());
    const batch = createMessageBatch("sabi-inbound", [
      { id: "busy", timestamp: new Date(), attempts: 1, body: j },
    ]);
    const retry = vi.spyOn(batch.messages[0]!, "retry");
    const ctx = createExecutionContext();
    await handleQueueBatch(batch, env, client, brain);
    expect((await getQueueResult(batch, ctx)).retryMessages.map((m) => m.msgId)).toEqual(["busy"]);
    expect(retry).toHaveBeenCalledWith({ delaySeconds: BUSY_RETRY_SECONDS });
    expect(sent).toEqual([]);
  });

  it("if the fast path died (old claim), the queue answers", async () => {
    const sent = captureSends();
    const j = await inbound(await makeUser());
    await setClaim(j, Date.now() - CLAIM_STALE_MS - 1000);
    expect((await run(env, [j])).explicitAcks).toEqual(["m0"]);
    expect(sent).toEqual([ECHO_REPLY]);
    const ev = await env.DB.prepare(
      "SELECT props_json FROM events WHERE user_id = ? AND name = 'reply_sent'",
    )
      .bind(j.userId)
      .first<{ props_json: string }>();
    expect(JSON.parse(ev!.props_json)).toMatchObject({ via: "queue" });
  });
});

describe("queue consumer: voice notes (Speko speech to text)", () => {
  const MEDIA_ID = "900000000000001";
  const DOWNLOAD = "https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=1";
  const SPEKO = "https://api.speko.dev/v1/transcribe";

  /**
   * Fakes WhatsApp (media + sends) and Speko. Each Speko call takes the next answer from `stt`: a
   * transcript, or an HTTP error status (the last one repeats).
   */
  function voiceFetch(...answers: (string | number)[]) {
    const sent: string[] = [];
    const speko: { headers: Headers; bytes: number }[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === `https://graph.facebook.com/v27.0/${MEDIA_ID}`) {
        return graphResponse(200, {
          url: DOWNLOAD,
          mime_type: "audio/ogg; codecs=opus",
          file_size: 4,
          id: MEDIA_ID,
        });
      }
      if (url === DOWNLOAD) return new Response(new Uint8Array([79, 103, 103, 83]));
      if (url === SPEKO) {
        speko.push({
          headers: new Headers(init?.headers),
          bytes: (init?.body as ArrayBuffer).byteLength,
        });
        const stt = answers[Math.min(speko.length - 1, answers.length - 1)]!;
        if (typeof stt === "number") return graphResponse(stt, { error: "down", code: "X" });
        const done = { text: stt, provider: "elevenlabs", model: "m", confidence: 0.9 };
        return new Response(`event: done\ndata: ${JSON.stringify(done)}\n\n`, {
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      const body = JSON.parse(String(init?.body)) as { status?: string; text?: { body: string } };
      if (body.status === "read") return graphResponse(200, { success: true });
      sent.push(body.text!.body);
      return graphResponse(200, { messages: [{ id: `wamid.${crypto.randomUUID()}` }] });
    });
    return { sent, speko };
  }

  async function voiceJob(userId: string): Promise<InboundJob> {
    const j: InboundJob = {
      ...(await inbound(userId)),
      kind: "audio",
      text: undefined,
      mediaId: MEDIA_ID,
      mimeType: "audio/ogg; codecs=opus",
      voice: true,
    };
    await env.DB.prepare("UPDATE messages SET kind = 'audio', text = NULL WHERE wa_message_id = ?")
      .bind(j.waMessageId)
      .run();
    return j;
  }

  async function storedText(j: InboundJob): Promise<string | null> {
    const row = await env.DB.prepare("SELECT text FROM messages WHERE wa_message_id = ?")
      .bind(j.waMessageId)
      .first<{ text: string | null }>();
    return row?.text ?? null;
  }

  it("transcribes the voice note, answers in text and keeps the transcript", async () => {
    const { sent, speko } = voiceFetch("Abeg wetin be SOL price today");
    const userId = await makeUser();
    const j = await voiceJob(userId);
    const seen: unknown[] = [];
    const fake: Answerer = async (_e, args) => {
      seen.push(args);
      return { text: "SOL na ₦300,000", outcome: "answered" };
    };
    const batch = createMessageBatch("sabi-inbound", [
      { id: "a1", timestamp: new Date(), attempts: 1, body: j },
    ]);
    const ctx = createExecutionContext();
    await handleQueueBatch(batch, env, client, fake);
    expect((await getQueueResult(batch, ctx)).explicitAcks).toEqual(["a1"]);

    expect(seen).toEqual([
      { userId, text: "Abeg wetin be SOL price today", waMessageId: j.waMessageId, voice: true },
    ]);
    expect(sent).toEqual(["SOL na ₦300,000"]);
    expect(await storedText(j)).toBe("Abeg wetin be SOL price today");

    // Speko got the audio, the route to its multilingual model (auto language) and the word list.
    expect(speko).toHaveLength(1);
    expect(speko[0]!.bytes).toBe(4);
    expect(speko[0]!.headers.get("authorization")).toBe("Bearer test-speko-key");
    expect(speko[0]!.headers.get("content-type")).toBe("audio/ogg; codecs=opus");
    expect(JSON.parse(speko[0]!.headers.get("x-speko-intent")!)).toEqual({ language: "yo" });
    expect(JSON.parse(speko[0]!.headers.get("x-speko-stt-options")!)).toEqual({
      language: "auto",
      keywords: STT_KEYWORDS,
    });

    const ev = await env.DB.prepare(
      "SELECT props_json FROM events WHERE user_id = ? AND name = 'reply_sent'",
    )
      .bind(userId)
      .first<{ props_json: string }>();
    expect(JSON.parse(ev!.props_json)).toMatchObject({ voice: true, stt: "elevenlabs/m" });
  });

  it("a Yoruba voice note is passed on as Yoruba text, whatever the saved language", async () => {
    voiceFetch("Báwo ni Sabi? Èló ni dollar báyìí nínú naira?");
    const seen: { text: string }[] = [];
    const fake: Answerer = async (_e, args) => {
      seen.push(args);
      return { text: "ok" };
    };
    const batch = createMessageBatch("sabi-inbound", [
      { id: "y1", timestamp: new Date(), attempts: 1, body: await voiceJob(await makeUser()) },
    ]);
    await handleQueueBatch(batch, env, client, fake);
    expect(seen[0]!.text).toBe("Báwo ni Sabi? Èló ni dollar báyìí nínú naira?");
  });

  it("falls back to the English route when the first fails or writes another alphabet", async () => {
    for (const first of [503, "أفا أيدينا"]) {
      vi.restoreAllMocks();
      const { sent, speko } = voiceFetch(first, "How you dey?");
      await run(env, [await voiceJob(await makeUser())]);
      expect(speko).toHaveLength(2);
      expect(JSON.parse(speko[1]!.headers.get("x-speko-intent")!)).toEqual({ language: "en" });
      expect(sent).toEqual([ECHO_REPLY]);
    }
  });

  it("asks the user to try again when Speko fails, in their language", async () => {
    const { sent } = voiceFetch(503);
    const fake = vi.fn<Answerer>();
    const userId = await makeUser();
    await env.DB.prepare("UPDATE users SET language = 'en' WHERE id = ?").bind(userId).run();
    const batch = createMessageBatch("sabi-inbound", [
      { id: "a2", timestamp: new Date(), attempts: 1, body: await voiceJob(userId) },
    ]);
    const ctx = createExecutionContext();
    await handleQueueBatch(batch, env, client, fake);
    expect((await getQueueResult(batch, ctx)).explicitAcks).toEqual(["a2"]);
    expect(sent).toEqual([NOT_HEARD_REPLY.en]);
    expect(fake).not.toHaveBeenCalled();
  });

  it("a silent voice note (only 'hmm') also gets 'send again'", async () => {
    const { sent } = voiceFetch("Hmm.");
    const fake = vi.fn<Answerer>();
    const batch = createMessageBatch("sabi-inbound", [
      { id: "a3", timestamp: new Date(), attempts: 1, body: await voiceJob(await makeUser()) },
    ]);
    await handleQueueBatch(batch, env, client, fake);
    expect(sent).toEqual([NOT_HEARD_REPLY.pcm]);
    expect(fake).not.toHaveBeenCalled();
  });

  it("secret words read out loud: warns, stores them hidden, never calls the brain", async () => {
    const phrase =
      "abandon ability able about above absent absorb abstract absurd abuse access accident";
    const { sent } = voiceFetch(`my words are ${phrase}`);
    const fake = vi.fn<Answerer>();
    const j = await voiceJob(await makeUser());
    const batch = createMessageBatch("sabi-inbound", [
      { id: "a4", timestamp: new Date(), attempts: 1, body: j },
    ]);
    await handleQueueBatch(batch, env, client, fake);
    expect(sent).toEqual([SECRET_WARNING]);
    expect(fake).not.toHaveBeenCalled();
    const stored = await storedText(j);
    expect(stored).toContain("[hidden by Sabi]");
    expect(stored).not.toContain("abandon ability");
  });
});
