import { Hono } from "hono";
import { trackEvent } from "../lib/events";
import { log } from "../lib/logger";
import { containsSecret, redactSecrets } from "../lib/secrets";
import type { InboundJob } from "../queue/types";
import { parseWebhook, type InboundMessage } from "../whatsapp/parse";
import { verifySignature } from "../whatsapp/signature";

// WhatsApp webhook. Meta wants a fast 200, so we only verify, save (dedupe) and enqueue here.
// The slow work (AI, prices, voice) happens in the queue consumer.
export const whatsapp = new Hono<{ Bindings: Env }>();

// Meta calls this once when you click "Verify and save" in the app dashboard.
whatsapp.get("/", (c) => {
  const mode = c.req.query("hub.mode");
  const token = c.req.query("hub.verify_token");
  const challenge = c.req.query("hub.challenge");
  const expected = c.env.WHATSAPP_VERIFY_TOKEN;
  if (mode === "subscribe" && expected && token === expected && challenge) {
    return c.text(challenge);
  }
  return c.text("Forbidden", 403);
});

// Meta calls this for every incoming message (and for delivery statuses, which we ignore).
whatsapp.post("/", async (c) => {
  const raw = await c.req.text();
  const ok = await verifySignature(
    raw,
    c.req.header("x-hub-signature-256"),
    c.env.WHATSAPP_APP_SECRET,
  );
  if (!ok) {
    log.warn("wa_bad_signature");
    return c.text("Invalid signature", 401);
  }

  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return c.text("Bad JSON", 400);
  }

  const now = Date.now();
  let queued = 0;
  let duplicates = 0;
  for (const parsed of parseWebhook(payload)) {
    // Never store a seed phrase or private key: hide it before saving or queuing.
    const secretWarning = parsed.text !== undefined && containsSecret(parsed.text);
    const msg = secretWarning ? { ...parsed, text: redactSecrets(parsed.text!) } : parsed;
    const userId = await upsertUser(c.env.DB, msg, now);
    const inserted = await saveInbound(c.env.DB, msg, userId, now);
    if (!inserted) {
      duplicates++; // WhatsApp sent this message before: don't answer it twice.
      continue;
    }
    try {
      await c.env.INBOUND_QUEUE.send(toJob(msg, userId, secretWarning));
      queued++;
      await trackEvent(c.env.DB, "message_in", {
        userId,
        props: { kind: msg.kind, secretWarning },
      });
    } catch {
      // Couldn't queue it: forget it and ask Meta to resend later, so the message isn't lost.
      await c.env.DB.prepare("DELETE FROM messages WHERE wa_message_id = ?")
        .bind(msg.waMessageId)
        .run();
      log.error("wa_enqueue_failed");
      return c.text("Try again", 500);
    }
  }
  if (queued || duplicates) log.info("wa_webhook", { queued, duplicates });
  return c.text("OK");
});

/** Creates the user on first contact (or refreshes name/last seen) and returns their id. */
async function upsertUser(db: D1Database, msg: InboundMessage, now: number): Promise<string> {
  const row = await db
    .prepare(
      `INSERT INTO users (id, wa_id, display_name, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(wa_id) DO UPDATE SET
         last_seen_at = excluded.last_seen_at,
         display_name = COALESCE(excluded.display_name, users.display_name)
       RETURNING id`,
    )
    .bind(crypto.randomUUID(), msg.from, msg.name ?? null, now, now)
    .first<{ id: string }>();
  if (!row) throw new Error("user upsert returned no row");
  return row.id;
}

/** Saves the incoming message. Returns false if we already had it (duplicate delivery). */
async function saveInbound(
  db: D1Database,
  msg: InboundMessage,
  userId: string,
  now: number,
): Promise<boolean> {
  const res = await db
    .prepare(
      `INSERT INTO messages (id, wa_message_id, user_id, direction, kind, text, created_at)
       VALUES (?, ?, ?, 'in', ?, ?, ?)
       ON CONFLICT(wa_message_id) DO NOTHING`,
    )
    .bind(crypto.randomUUID(), msg.waMessageId, userId, msg.kind, msg.text ?? null, now)
    .run();
  return res.meta.changes > 0;
}

function toJob(msg: InboundMessage, userId: string, secretWarning: boolean): InboundJob {
  return {
    type: "whatsapp_inbound",
    ...(secretWarning ? { secretWarning: true } : {}),
    userId,
    waId: msg.from,
    waMessageId: msg.waMessageId,
    kind: msg.kind,
    ...(msg.text !== undefined ? { text: msg.text } : {}),
    ...(msg.mediaId ? { mediaId: msg.mediaId } : {}),
    ...(msg.mimeType ? { mimeType: msg.mimeType } : {}),
    ...(msg.replyId ? { replyId: msg.replyId } : {}),
  };
}
