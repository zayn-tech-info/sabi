// Telegram webhook (issue #47). Telegram POSTs each update here with our secret in the
// X-Telegram-Bot-Api-Secret-Token header. Like the WhatsApp webhook it saves the message, puts it
// on the queue (the safety net) and starts answering straight away (the fast path); the shared
// consumer makes sure it is answered once. Chat ids and text are never logged.
import { Hono } from "hono";
import { respond } from "../brain/respond";
import { TelegramClient, telegramConfigFromEnv } from "../clients/telegram";
import { trackEvent } from "../lib/events";
import { log } from "../lib/logger";
import { safeEqual } from "../lib/safeEqual";
import { containsSecret, redactSecrets } from "../lib/secrets";
import { handleInbound, type Answerer } from "../queue/consumer";
import type { InboundJob } from "../queue/types";
import { parseTelegramUpdate, type TelegramInbound } from "../telegram/parse";

export const telegram = new Hono<{ Bindings: Env }>();

/** Biggest update Sabi accepts (a text message is a few KB at most). */
const MAX_BODY = 64_000;

telegram.post("/", async (c) => {
  const expected = c.env.TELEGRAM_WEBHOOK_SECRET;
  if (!expected) return c.notFound(); // Telegram isn't set up on this Worker.
  const given = c.req.header("x-telegram-bot-api-secret-token") ?? "";
  if (!(await safeEqual(given, expected))) {
    log.warn("tg_bad_secret");
    return c.text("Unauthorized", 401);
  }
  const raw = await c.req.text();
  if (raw.length > MAX_BODY) return c.text("OK"); // Not something Sabi answers; don't make it retry.
  let update: unknown;
  try {
    update = JSON.parse(raw);
  } catch {
    return c.text("OK");
  }
  const parsed = parseTelegramUpdate(update);
  if (!parsed) return c.text("OK"); // A group, an edit, a bot…: ignored.

  const secretWarning = parsed.text !== undefined && containsSecret(parsed.text);
  const msg = secretWarning ? { ...parsed, text: redactSecrets(parsed.text!) } : parsed;
  const now = Date.now();
  const userId = await upsertUser(c.env.DB, msg, now);
  const inserted = await saveInbound(c.env.DB, msg, userId, now);
  if (!inserted) {
    log.info("tg_webhook", { queued: 0, duplicates: 1 });
    return c.text("OK"); // Telegram sent this update before: don't answer it twice.
  }
  const job = toJob(msg, userId, secretWarning);
  try {
    await c.env.INBOUND_QUEUE.send(job);
  } catch {
    // Not queued: forget the message so Telegram's retry is treated as new.
    await c.env.DB.prepare("DELETE FROM messages WHERE wa_message_id = ?")
      .bind(msg.messageId)
      .run();
    log.error("tg_enqueue_failed");
    return c.text("Try again", 500);
  }
  await trackEvent(c.env.DB, "message_in", {
    userId,
    props: { kind: msg.kind, secretWarning, channel: "telegram" },
  });
  log.info("tg_webhook", { queued: 1, duplicates: 0 });
  startFastPath(c.env, job, executionCtxOf(c));
  return c.text("OK");
});

async function upsertUser(db: D1Database, msg: TelegramInbound, now: number): Promise<string> {
  const row = await db
    .prepare(
      `INSERT INTO users (id, tg_id, display_name, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(tg_id) DO UPDATE SET
         last_seen_at = excluded.last_seen_at,
         display_name = COALESCE(excluded.display_name, users.display_name)
       RETURNING id`,
    )
    .bind(crypto.randomUUID(), msg.chatId, msg.name ?? null, now, now)
    .first<{ id: string }>();
  if (!row) throw new Error("user upsert returned no row");
  return row.id;
}

async function saveInbound(
  db: D1Database,
  msg: TelegramInbound,
  userId: string,
  now: number,
): Promise<boolean> {
  const res = await db
    .prepare(
      `INSERT INTO messages (id, wa_message_id, user_id, direction, kind, text, media_id, created_at)
       VALUES (?, ?, ?, 'in', ?, ?, ?, ?)
       ON CONFLICT(wa_message_id) DO NOTHING`,
    )
    .bind(
      crypto.randomUUID(),
      msg.messageId,
      userId,
      msg.kind,
      msg.text ?? null,
      msg.mediaId ?? null,
      now,
    )
    .run();
  return res.meta.changes > 0;
}

function toJob(msg: TelegramInbound, userId: string, secretWarning: boolean): InboundJob {
  return {
    type: "telegram_inbound",
    channel: "telegram",
    ...(secretWarning ? { secretWarning: true } : {}),
    userId,
    waId: msg.chatId,
    waMessageId: msg.messageId,
    kind: msg.kind,
    ...(msg.text !== undefined ? { text: msg.text } : {}),
    ...(msg.mediaId ? { mediaId: msg.mediaId } : {}),
    ...(msg.mimeType ? { mimeType: msg.mimeType } : {}),
    ...(msg.voice ? { voice: true } : {}),
    ...(msg.forwarded ? { forwarded: true } : {}),
  };
}

/** Answers now instead of waiting for the queue. Tests can swap the answerer and the client. */
export const telegramFastPathDeps: { answer: Answerer; client?: () => TelegramClient } = {
  answer: respond,
};

function startFastPath(env: Env, job: InboundJob, ctx: ExecutionContext | null): void {
  if (!ctx) return; // Some unit tests: the queue answers instead.
  let client: TelegramClient;
  try {
    client = telegramFastPathDeps.client?.() ?? new TelegramClient(telegramConfigFromEnv(env));
  } catch {
    return; // e.g. TELEGRAM_BOT_TOKEN missing: the queue handles (and reports) it.
  }
  ctx.waitUntil(
    handleInbound(job, env, client, telegramFastPathDeps.answer, "fast").then(
      () => {},
      (err: unknown) => {
        // The claim was released, so the queue copy answers it when it arrives.
        log.warn("tg_fast_path_failed", { error: err instanceof Error ? err.name : "unknown" });
      },
    ),
  );
}

function executionCtxOf(c: { readonly executionCtx: unknown }): ExecutionContext | null {
  try {
    return c.executionCtx as ExecutionContext;
  } catch {
    return null;
  }
}
