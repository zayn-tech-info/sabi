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
import {
  botIdFromToken,
  parseMembershipUpdate,
  parseTelegramUpdate,
  type BotIdentity,
  type MembershipChange,
  type TelegramInbound,
} from "../telegram/parse";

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
  const bot = botIdentity(c.env);
  const membership = parseMembershipUpdate(update, bot);
  if (membership) {
    await onMembership(c.env, membership, bot, executionCtxOf(c));
    return c.text("OK");
  }
  // A group message not addressed to Sabi, an edit, a bot…: ignored before anything is stored.
  const parsed = parseTelegramUpdate(update, bot);
  if (!parsed) return c.text("OK");

  const secretWarning =
    (parsed.text !== undefined && containsSecret(parsed.text)) ||
    (parsed.quoted?.text !== undefined && containsSecret(parsed.quoted.text));
  const msg = secretWarning ? withoutSecrets(parsed) : parsed;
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
    props: {
      kind: msg.kind,
      secretWarning,
      channel: "telegram",
      ...(msg.chatType === "group" ? { group: true } : {}),
      ...(msg.quoted ? { quoted: msg.quoted.kind } : {}),
    },
  });
  log.info("tg_webhook", { queued: 1, duplicates: 0 });
  startFastPath(c.env, job, executionCtxOf(c));
  return c.text("OK");
});

/** The person (private chat) or the group, by Telegram chat id. */
async function upsertUser(db: D1Database, msg: TelegramInbound, now: number): Promise<string> {
  const group = msg.chatType === "group";
  return upsertChat(
    db,
    msg.chatId,
    group ? (msg.chatTitle ?? null) : (msg.name ?? null),
    group,
    now,
  );
}

async function upsertChat(
  db: D1Database,
  chatId: string,
  name: string | null,
  group: boolean,
  now: number,
): Promise<string> {
  const row = await db
    .prepare(
      `INSERT INTO users (id, tg_id, display_name, is_group, created_at, last_seen_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(tg_id) DO UPDATE SET
         last_seen_at = excluded.last_seen_at,
         display_name = COALESCE(excluded.display_name, users.display_name),
         is_group = excluded.is_group
       RETURNING id`,
    )
    .bind(crypto.randomUUID(), chatId, name, group ? 1 : 0, now, now)
    .first<{ id: string }>();
  if (!row) throw new Error("user upsert returned no row");
  return row.id;
}

/** What's kept in the conversation history: in a group, who asked and what they pointed at. */
export function historyText(msg: TelegramInbound): string | null {
  const own = msg.text ?? (msg.kind === "audio" ? "" : null);
  if (own === null && !msg.quoted) return null;
  const q = msg.quoted;
  const pointed = q
    ? `[replying to ${q.fromSabi ? "Sabi" : (q.authorName ?? "a message")}: ${
        q.kind === "audio"
          ? "a voice note"
          : q.text
            ? `"${q.text.slice(0, 300)}"`
            : "a photo or file"
      }] `
    : "";
  const body = `${pointed}${own ?? ""}`.trim();
  return msg.chatType === "group" ? `${msg.name ?? "Someone"}: ${body}` : body || null;
}

function withoutSecrets(msg: TelegramInbound): TelegramInbound {
  return {
    ...msg,
    ...(msg.text !== undefined ? { text: redactSecrets(msg.text) } : {}),
    ...(msg.quoted
      ? {
          quoted: {
            ...msg.quoted,
            ...(msg.quoted.text !== undefined ? { text: redactSecrets(msg.quoted.text) } : {}),
          },
        }
      : {}),
  };
}

export function botIdentity(env: Env): BotIdentity {
  const username = String(env.TELEGRAM_BOT_USERNAME ?? "").replace(/^@/, "") || undefined;
  const id = botIdFromToken(env.TELEGRAM_BOT_TOKEN);
  return { ...(username ? { username } : {}), ...(id ? { id } : {}) };
}

/** Said once when Sabi is added to a group. */
export function groupIntro(bot: BotIdentity): string {
  const at = bot.username ? `@${bot.username}` : "my name";
  const dm = bot.username ? `t.me/${bot.username}` : "a private chat with me";
  return [
    "👋 Hello everyone! I'm *Sabi*, the crypto friend wey sabi your language.",
    "",
    `Reply to any message with *${at}* and I go check am: a coin, a "course", an "investment" offer, even a voice note. You fit ask me question too: "${at} wetin be rug pull?"`,
    "",
    `Your wallet, swaps and price alerts stay private: chat me directly at ${dm}.`,
    "",
    "_I only read messages wey tag me or reply me._",
  ].join("\n");
}

/** Added to a group: say hello. Removed: delete everything Sabi kept for that group. */
async function onMembership(
  env: Env,
  change: MembershipChange,
  bot: BotIdentity,
  ctx: ExecutionContext | null,
): Promise<void> {
  if (!change.joined) {
    await env.DB.prepare("DELETE FROM users WHERE tg_id = ? AND is_group = 1")
      .bind(change.chatId)
      .run();
    log.info("tg_group_left");
    return;
  }
  const now = Date.now();
  const userId = await upsertChat(env.DB, change.chatId, change.title ?? null, true, now);
  const intro = groupIntro(bot);
  const send = async () => {
    try {
      const client =
        telegramFastPathDeps.client?.() ?? new TelegramClient(telegramConfigFromEnv(env));
      const outId = await client.sendText(change.chatId, intro);
      await env.DB.prepare(
        `INSERT INTO messages (id, wa_message_id, user_id, direction, kind, text, created_at)
         VALUES (?, ?, ?, 'out', 'text', ?, ?)`,
      )
        .bind(crypto.randomUUID(), outId || null, userId, intro, now)
        .run();
      log.info("tg_group_joined");
    } catch (err) {
      log.warn("tg_group_intro_failed", { error: err instanceof Error ? err.name : "unknown" });
    }
  };
  if (ctx) ctx.waitUntil(send());
  else await send();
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
      historyText(msg),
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
    ...(msg.chatType === "group" ? { group: true } : {}),
    ...(msg.chatType === "group" && msg.name ? { senderName: msg.name } : {}),
    ...(msg.chatType === "group" && msg.senderId ? { senderId: msg.senderId } : {}),
    ...(msg.threadId ? { threadId: msg.threadId } : {}),
    ...(msg.quoted ? { quoted: msg.quoted } : {}),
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
