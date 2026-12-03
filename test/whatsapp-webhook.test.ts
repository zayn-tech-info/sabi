import { generateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import {
  createExecutionContext,
  createMessageBatch,
  getQueueResult,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { respond } from "../src/brain/respond";
import { WhatsAppClient } from "../src/clients/whatsapp";
import { app } from "../src/index";
import { handleQueueBatch, type Answerer } from "../src/queue/consumer";
import type { InboundJob } from "../src/queue/types";
import { fastPathDeps } from "../src/routes/whatsapp";
import { signBody } from "../src/whatsapp/signature";
import audio from "./fixtures/whatsapp/audio.json";
import status from "./fixtures/whatsapp/status.json";
import text from "./fixtures/whatsapp/text.json";

const URL = "https://sabi.test/webhooks/whatsapp";

/** A text-message payload with a unique message id, so tests don't collide. */
function textPayload(id = `wamid.${crypto.randomUUID()}`, from = "2348000000001") {
  const p = structuredClone(text);
  const m = p.entry[0]!.changes[0]!.value.messages![0]!;
  m.id = id;
  m.from = from;
  p.entry[0]!.changes[0]!.value.contacts![0]!.wa_id = from;
  return p;
}

/** Env with a fake queue we can inspect. */
function testEnv(send = vi.fn(async () => {})) {
  const e = {
    DB: env.DB,
    WHATSAPP_APP_SECRET: env.WHATSAPP_APP_SECRET,
    WHATSAPP_VERIFY_TOKEN: env.WHATSAPP_VERIFY_TOKEN,
    INBOUND_QUEUE: { send },
  } as unknown as Env;
  return { e, send };
}

async function post(payload: unknown, e: Env, signature?: string) {
  const body = JSON.stringify(payload);
  const sig = signature ?? (await signBody(body, "test-app-secret"));
  return app.request(URL, { method: "POST", body, headers: { "X-Hub-Signature-256": sig } }, e);
}

describe("GET /webhooks/whatsapp (Meta verification)", () => {
  it("returns the challenge when the verify token matches", async () => {
    const res = await app.request(
      `${URL}?hub.mode=subscribe&hub.verify_token=test-verify-token&hub.challenge=12345`,
      {},
      env,
    );
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("12345");
  });
  it("refuses a wrong verify token", async () => {
    const res = await app.request(
      `${URL}?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=1`,
      {},
      env,
    );
    expect(res.status).toBe(403);
  });
});

describe("POST /webhooks/whatsapp", () => {
  it("saves the user and message, then queues one job", async () => {
    const { e, send } = testEnv();
    const id = `wamid.${crypto.randomUUID()}`;
    const res = await post(textPayload(id, "2348000000099"), e);
    expect(res.status).toBe(200);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "whatsapp_inbound",
        waId: "2348000000099",
        waMessageId: id,
        kind: "text",
        text: "hi",
      }),
    );
    const user = await env.DB.prepare("SELECT id, display_name FROM users WHERE wa_id = ?")
      .bind("2348000000099")
      .first<{ id: string; display_name: string }>();
    expect(user?.display_name).toBe("Tunde");
    const msg = await env.DB.prepare(
      "SELECT user_id, direction FROM messages WHERE wa_message_id = ?",
    )
      .bind(id)
      .first<{ user_id: string; direction: string }>();
    expect(msg).toEqual({ user_id: user?.id, direction: "in" });
  });

  it("does not queue the same message twice (WhatsApp duplicate delivery)", async () => {
    const { e, send } = testEnv();
    const payload = textPayload();
    expect((await post(payload, e)).status).toBe(200);
    expect((await post(payload, e)).status).toBe(200);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("reuses the same user for a second message", async () => {
    const { e } = testEnv();
    await post(textPayload(undefined, "2348000000077"), e);
    await post(textPayload(undefined, "2348000000077"), e);
    const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM users WHERE wa_id = ?")
      .bind("2348000000077")
      .first<{ n: number }>();
    expect(row?.n).toBe(1);
  });

  it("rejects a bad signature with 401 and saves nothing", async () => {
    const { e, send } = testEnv();
    const id = `wamid.${crypto.randomUUID()}`;
    const res = await post(textPayload(id), e, "sha256=" + "0".repeat(64));
    expect(res.status).toBe(401);
    expect(send).not.toHaveBeenCalled();
    const msg = await env.DB.prepare("SELECT 1 FROM messages WHERE wa_message_id = ?")
      .bind(id)
      .first();
    expect(msg).toBeNull();
  });

  it("rejects a missing signature with 401", async () => {
    const { e } = testEnv();
    const res = await app.request(URL, { method: "POST", body: JSON.stringify(textPayload()) }, e);
    expect(res.status).toBe(401);
  });

  it("accepts delivery statuses without queuing anything", async () => {
    const { e, send } = testEnv();
    expect((await post(status, e)).status).toBe(200);
    expect(send).not.toHaveBeenCalled();
  });

  it("returns 500 and forgets the message if queuing fails, so Meta resends it", async () => {
    const { e } = testEnv(
      vi.fn(async () => {
        throw new Error("queue down");
      }),
    );
    const payload = textPayload();
    expect((await post(payload, e)).status).toBe(500);
    // Meta retries; this time the queue works and the message is processed.
    const ok = testEnv();
    expect((await post(payload, ok.e)).status).toBe(200);
    expect(ok.send).toHaveBeenCalledTimes(1);
  });
});

describe("POST /webhooks/whatsapp: voice notes", () => {
  it("saves the media id and queues the voice note with its details", async () => {
    const { e, send } = testEnv();
    const p = structuredClone(audio);
    const id = `wamid.${crypto.randomUUID()}`;
    p.entry[0]!.changes[0]!.value.messages![0]!.id = id;
    expect((await post(p, e)).status).toBe(200);
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "audio",
        mediaId: "900000000000001",
        mimeType: "audio/ogg; codecs=opus",
        voice: true,
      }),
    );
    const row = await env.DB.prepare("SELECT kind, media_id FROM messages WHERE wa_message_id = ?")
      .bind(id)
      .first();
    expect(row).toEqual({ kind: "audio", media_id: "900000000000001" });
  });
});

describe("POST /webhooks/whatsapp: seed phrases and private keys", () => {
  it("never stores or queues a seed phrase; flags the job for a warning", async () => {
    const { e, send } = testEnv();
    const id = `wamid.${crypto.randomUUID()}`;
    const phrase = generateMnemonic(wordlist); // random, made at test time
    const p = textPayload(id);
    p.entry[0]!.changes[0]!.value.messages![0]!.text!.body = `my words: ${phrase}`;
    expect((await post(p, e)).status).toBe(200);

    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ text: "my words: [hidden by Sabi]", secretWarning: true }),
    );
    expect(JSON.stringify(send.mock.calls)).not.toContain(phrase.split(" ").slice(0, 3).join(" "));
    const msg = await env.DB.prepare("SELECT text FROM messages WHERE wa_message_id = ?")
      .bind(id)
      .first<{ text: string }>();
    expect(msg?.text).toBe("my words: [hidden by Sabi]");
  });

  it("normal messages have no warning flag", async () => {
    const { e, send } = testEnv();
    await post(textPayload(), e);
    expect((send.mock.calls as unknown[][])[0]![0]).not.toHaveProperty("secretWarning");
  });
});

describe("POST /webhooks/whatsapp: fast path (answer now, queue as safety net)", () => {
  it("answers right after the 200; the later queue copy is acked without a second reply", async () => {
    const sent: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as { status?: string; text?: { body: string } };
      if (body.status !== "read") sent.push(body.text!.body);
      return new Response(
        JSON.stringify(
          body.status === "read"
            ? { success: true }
            : { messages: [{ id: `wamid.${crypto.randomUUID()}` }] },
        ),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });
    const wa = new WhatsAppClient({ token: "t", phoneNumberId: "111", graphVersion: "v27.0" });
    const answer: Answerer = async () => ({ text: "fast reply" });
    fastPathDeps.answer = answer;
    fastPathDeps.client = () => wa;
    try {
      const { e, send } = testEnv();
      const ctx = createExecutionContext();
      const body = JSON.stringify(textPayload(undefined, "2348000000077"));
      const res = await app.request(
        URL,
        {
          method: "POST",
          body,
          headers: { "X-Hub-Signature-256": await signBody(body, "test-app-secret") },
        },
        e,
        ctx,
      );
      expect(res.status).toBe(200);
      await waitOnExecutionContext(ctx);
      expect(sent).toEqual(["fast reply"]);

      // The queue delivers the same message later: already answered, so ack and stay quiet.
      const job = (send.mock.calls[0] as unknown as [InboundJob])[0];
      const batch = createMessageBatch("sabi-inbound", [
        { id: "late", timestamp: new Date(), attempts: 1, body: job },
      ]);
      const qctx = createExecutionContext();
      await handleQueueBatch(batch, e, wa, answer);
      expect((await getQueueResult(batch, qctx)).explicitAcks).toEqual(["late"]);
      expect(sent).toHaveLength(1);

      const ev = await env.DB.prepare(
        "SELECT props_json FROM events WHERE user_id = ? AND name = 'reply_sent'",
      )
        .bind(job.userId)
        .first<{ props_json: string }>();
      const props = JSON.parse(ev!.props_json) as { via: string; waitMs: number };
      expect(props.via).toBe("fast");
      expect(props.waitMs).toBeGreaterThanOrEqual(0);
    } finally {
      fastPathDeps.answer = respond;
      delete fastPathDeps.client;
      vi.restoreAllMocks();
    }
  });
});
