import { asLanguage, respond, type RespondArgs } from "../brain/respond";
import { FALLBACK_REPLY, type Language } from "../brain/prompt";
import {
  channelErrorInfo,
  type Channel,
  type ChatClient,
  type SendOptions,
} from "../channels/types";
import { TelegramClient, telegramConfigFromEnv } from "../clients/telegram";
import { WhatsAppClient, whatsAppConfigFromEnv } from "../clients/whatsapp";
import { ConfigError, getConfig } from "../lib/config";
import { trackEvent } from "../lib/events";
import { log } from "../lib/logger";
import { checkRateLimit } from "../lib/rateLimit";
import {
  DELETE_REQUESTED_EVENT,
  handleDeleteCommand,
  isDeleteConfirm,
  isDeleteRequest,
} from "../privacy/deleteData";
import { secretWarning, slowDownReply, unsupportedReply } from "../lib/replies";
import { containsSecret, redactSecrets } from "../lib/secrets";
import { NOT_HEARD_REPLY, VoiceError, transcribeVoiceNote } from "../voice/transcribe";
import { isInboundJob, jobChannel, type InboundJob } from "./types";

/** Answers a text message (the Claude brain). Tests pass a fake one. */
export type Answerer = (
  env: Env,
  args: RespondArgs,
) => Promise<{ text: string; outcome?: string; toolCalls?: { name: string }[]; rounds?: number }>;

/** Pidgin versions of the fixed replies (the default language). */
export const UNSUPPORTED_REPLY = unsupportedReply("pcm");
export const SECRET_WARNING = secretWarning("pcm");
export { slowDownReply };

/** Builds the client for a channel. Throws (e.g. ConfigError) when its keys are missing. */
export type ClientFactory = (channel: Channel, env: Env) => ChatClient;

/** How the consumer gets a client for each channel. Tests swap the factory. */
export const chatClientDeps: { factory: ClientFactory } = {
  factory: (channel, env) =>
    channel === "telegram"
      ? new TelegramClient(telegramConfigFromEnv(env))
      : new WhatsAppClient(whatsAppConfigFromEnv(env)),
};

/**
 * Processes queued chat messages: rate limit, mark read, reply, store the reply. `client` (tests)
 * is used for WhatsApp jobs; other channels get theirs from `chatClientDeps`.
 */
export async function handleQueueBatch(
  batch: MessageBatch<unknown>,
  env: Env,
  client?: ChatClient,
  answer: Answerer = respond,
): Promise<void> {
  // One client per channel, built only when a message for it arrives, so a missing Telegram key
  // never holds up WhatsApp messages (and the other way round).
  const clients = new Map<Channel, ChatClient | null>();
  if (client) clients.set("whatsapp", client);
  const clientFor = (channel: Channel): ChatClient | null => {
    if (!clients.has(channel)) {
      try {
        clients.set(channel, chatClientDeps.factory(channel, env));
      } catch (err) {
        // e.g. WHATSAPP_TOKEN missing: keep the messages and try again later. After the last retry
        // they move to the dead-letter queue (sabi-inbound-dlq) instead of being lost.
        log.error(channel === "whatsapp" ? "wa_config_error" : "channel_config_error", {
          channel,
          missing: err instanceof ConfigError ? err.missing : undefined,
        });
        clients.set(channel, null);
      }
    }
    return clients.get(channel) ?? null;
  };

  for (const message of batch.messages) {
    const job = message.body;
    if (!isInboundJob(job)) {
      message.ack(); // Unknown job: drop it rather than retry forever.
      continue;
    }
    const channel = jobChannel(job);
    const chat = clientFor(channel);
    if (!chat) {
      message.retry({ delaySeconds: 300 });
      continue;
    }
    try {
      const result = await handleInbound(job, env, chat, answer, "queue");
      // The fast path is still answering it: check again later, in case that one dies.
      if (result === "busy") message.retry({ delaySeconds: BUSY_RETRY_SECONDS });
      else message.ack();
    } catch (err) {
      const info = channelErrorInfo(err);
      if (info.outsideWindow) {
        // The user's last message is over 24 hours old: WhatsApp only allows templates now.
        log.warn("wa_outside_window", { attempts: message.attempts });
        message.ack();
        continue;
      }
      log.error(channel === "whatsapp" ? "wa_reply_failed" : "reply_failed", {
        channel,
        retryable: info.retryable,
        attempts: message.attempts,
        status: info.status,
        code: info.code,
      });
      if (info.retryable) message.retry({ delaySeconds: Math.min(2 ** message.attempts, 30) });
      else message.ack();
    }
  }
}

/**
 * A claim older than this is treated as dead (the fast path was stopped), so the queue answers.
 * Longer than the slowest turn (55 s brain deadline + voice transcription + sending).
 */
export const CLAIM_STALE_MS = 120_000;
export const BUSY_RETRY_SECONDS = 30;

export type HandleResult = "done" | "busy" | "already_done";

/**
 * Answers one inbound message exactly once. Two paths can get here: the fast path (started by the
 * webhook right after it replies to Meta) and the queue (a safety net, often 5-60 s later). The
 * first to claim the message row answers it; the other sees "busy" or "already_done".
 */
export async function handleInbound(
  job: InboundJob,
  env: Env,
  client: ChatClient,
  answer: Answerer,
  via: "fast" | "queue",
): Promise<HandleResult> {
  const now = Date.now();
  const claimed = await env.DB.prepare(
    `UPDATE messages SET claimed_at = ?
     WHERE wa_message_id = ? AND done_at IS NULL AND (claimed_at IS NULL OR claimed_at < ?)
     RETURNING created_at`,
  )
    .bind(now, job.waMessageId, now - CLAIM_STALE_MS)
    .first<{ created_at: number }>();
  let waitMs = claimed ? Math.max(0, now - claimed.created_at) : 0;
  if (!claimed) {
    const row = await env.DB.prepare("SELECT done_at FROM messages WHERE wa_message_id = ?")
      .bind(job.waMessageId)
      .first<{ done_at: number | null }>();
    if (row) return row.done_at ? "already_done" : "busy";
    // No row and no user: the user deleted their data with this very message ("YES DELETE"), and
    // this is the second delivery. Nothing left to answer.
    const user = await env.DB.prepare("SELECT 1 AS ok FROM users WHERE id = ?")
      .bind(job.userId)
      .first();
    if (!user) return "already_done";
    // No saved row (shouldn't happen: the webhook saves before queuing). Answer rather than drop.
    waitMs = 0;
  }
  try {
    await processInbound(job, env, client, answer, { via, waitMs });
  } catch (err) {
    // Let the next try (a queue retry) answer it straight away instead of waiting out the claim.
    await env.DB.prepare(
      "UPDATE messages SET claimed_at = NULL WHERE wa_message_id = ? AND done_at IS NULL",
    )
      .bind(job.waMessageId)
      .run()
      .catch(() => {});
    throw err;
  }
  // Already set with the stored reply; this covers paths that end without one (e.g. "blocked").
  // A failure here is only logged: throwing would make the queue answer (and send) again.
  await markDone(env, job.waMessageId).catch(() => log.error("mark_done_failed"));
  return "done";
}

type RateDecision = "allowed" | "notice" | "blocked";

/**
 * Spam limit. Each message is counted once: the decision is saved on the message row, and a
 * retry (e.g. WhatsApp was down) reuses it instead of counting the message again.
 */
async function rateDecision(
  job: InboundJob,
  env: Env,
): Promise<{ decision: RateDecision; retryAfterMs: number }> {
  const { rateLimit } = getConfig(env);
  const saved = await env.DB.prepare("SELECT rate_decision FROM messages WHERE wa_message_id = ?")
    .bind(job.waMessageId)
    .first<{ rate_decision: RateDecision | null }>();
  if (saved?.rate_decision) {
    return { decision: saved.rate_decision, retryAfterMs: rateLimit.windowMs };
  }

  const rl = await checkRateLimit(
    env.DB,
    `user:${job.userId}`,
    rateLimit.messages,
    rateLimit.windowMs,
  );
  // In a group the limit above is shared by everyone; one person also gets their own, smaller one.
  const person =
    job.group && job.senderId
      ? await checkRateLimit(env.DB, `tg:p:${job.senderId}`, GROUP_PERSON_LIMIT, rateLimit.windowMs)
      : null;
  const decision: RateDecision =
    rl.allowed && (person?.allowed ?? true)
      ? "allowed"
      : rl.justExceeded || person?.justExceeded
        ? "notice"
        : "blocked";
  await env.DB.prepare(
    "UPDATE messages SET rate_decision = ? WHERE wa_message_id = ? AND rate_decision IS NULL",
  )
    .bind(decision, job.waMessageId)
    .run();
  if (decision !== "allowed") log.warn("rate_limited", { count: rl.count, group: !!job.group });
  return {
    decision,
    retryAfterMs: Math.max(
      rl.allowed ? 0 : rl.retryAfterMs,
      person && !person.allowed ? person.retryAfterMs : 0,
    ),
  };
}

interface HandleMeta {
  via: "fast" | "queue";
  /** From the message arriving to Sabi starting on it. */
  waitMs: number;
}

async function processInbound(
  job: InboundJob,
  env: Env,
  client: ChatClient,
  answer: Answerer,
  meta: HandleMeta,
): Promise<void> {
  const { decision, retryAfterMs } = await rateDecision(job, env);
  // Over the limit: tell the user once per window ("notice"), then stay quiet ("blocked").
  if (decision === "blocked") return;

  // Blue ticks + "typing…" while Sabi thinks. Not critical: if it fails, the reply still goes out.
  const markRead = client.markRead(job.waMessageId, sendOptions(job)).catch((err: unknown) => {
    log.warn("wa_mark_read_failed", {
      channel: jobChannel(job),
      status: channelErrorInfo(err).status,
    });
  });

  // The user's language for fixed replies (Pidgin until Sabi has seen them write).
  const lang = (await savedLanguage(env, job.userId)) ?? asLanguage(env.DEFAULT_LANGUAGE) ?? "pcm";
  if (decision === "notice") {
    await reply(job, env, client, markRead, slowDownReply(retryAfterMs, lang), "rate_limit_notice");
    return;
  }
  if (job.secretWarning) {
    await reply(job, env, client, markRead, secretWarning(lang), "secret_warning_sent");
    return;
  }
  let text = job.text?.trim();
  let voice: { sttMs: number; stt: string } | undefined;
  if (job.kind === "audio") {
    try {
      const t = await transcribeVoiceNote(env, client, job);
      text = t.text;
      voice = { sttMs: t.ms, stt: t.provider };
    } catch (err) {
      const reason = err instanceof VoiceError ? err.reason : "error";
      log.warn("voice_stt_failed", {
        reason,
        detail: err instanceof VoiceError ? err.detail : undefined,
      });
      await reply(job, env, client, markRead, NOT_HEARD_REPLY[lang], "voice_stt_failed", {
        reason,
      });
      return;
    }
    // Someone may read out their secret words: never store them or send them to the brain.
    if (containsSecret(text)) {
      await saveTranscript(env, job, redactSecrets(text));
      await reply(job, env, client, markRead, secretWarning(lang), "secret_warning_sent", {
        voice: true,
      });
      return;
    }
    // Stored as the message text, so the voice note is part of the conversation history.
    await saveTranscript(env, job, job.group ? `${job.senderName ?? "Someone"}: ${text}` : text);
  }

  // Telegram: the message this one replies to. A voice note there is transcribed too, so tagging
  // Sabi on someone's voice note works.
  let quoted = job.quoted;
  if (quoted?.kind === "audio" && quoted.mediaId) {
    try {
      const t = await transcribeVoiceNote(env, client, {
        ...job,
        kind: "audio",
        mediaId: quoted.mediaId,
        ...(quoted.mimeType ? { mimeType: quoted.mimeType } : {}),
      });
      if (containsSecret(t.text)) {
        await reply(job, env, client, markRead, secretWarning(lang), "secret_warning_sent", {
          quotedVoice: true,
        });
        return;
      }
      quoted = { ...quoted, text: t.text };
    } catch (err) {
      const reason = err instanceof VoiceError ? err.reason : "error";
      log.warn("voice_stt_failed", { reason, quoted: true });
      await reply(job, env, client, markRead, NOT_HEARD_REPLY[lang], "voice_stt_failed", {
        reason,
        quoted: true,
      });
      return;
    }
  }
  // In a group, "@sabi" on someone's message is a full request even with no words of its own.
  if (!text && quoted && quoted.kind !== "other") text = "";
  else if (!text) {
    await reply(job, env, client, markRead, unsupportedReply(lang), "unsupported_message");
    return;
  }

  // "delete my data" / "YES DELETE": handled here, never by Claude (works for voice notes too).
  // In a group it would delete the group's conversation for everyone: point to the private chat.
  const channel = jobChannel(job);
  if (job.group && (isDeleteRequest(text) || isDeleteConfirm(text))) {
    await reply(job, env, client, markRead, GROUP_DELETE_REPLY[lang], "group_delete_redirect");
    return;
  }
  const del = await handleDeleteCommand(env.DB, job.userId, text, lang, channel);
  if (del?.step === "deleted") {
    // The user and this message row are gone: send the goodbye, store nothing.
    await sendOnly(job, client, markRead, del.reply);
    return;
  }
  if (del) {
    const event = del.step === "ask" ? DELETE_REQUESTED_EVENT : "delete_nothing_pending";
    await reply(job, env, client, markRead, del.reply, event);
    return;
  }

  const started = Date.now();
  let res: Awaited<ReturnType<Answerer>>;
  try {
    res = await answer(env, {
      userId: job.userId,
      text,
      waMessageId: job.waMessageId,
      ...(voice ? { voice: true } : {}),
      ...(job.forwarded ? { forwarded: true } : {}),
      ...(channel !== "whatsapp" ? { channel } : {}),
      ...(job.group ? { group: { senderName: job.senderName ?? null } } : {}),
      ...(quoted ? { quoted } : {}),
    });
  } catch (err) {
    // The brain itself broke (missing key, D1 error…). Never leave the user without a reply, and
    // don't retry: a retry would likely fail the same way and could cost Claude tokens twice.
    log.error("answer_failed", { error: err instanceof Error ? err.name : "unknown" });
    await reply(job, env, client, markRead, FALLBACK_REPLY[lang], "answer_failed", {
      channel,
      ms: Date.now() - started,
    });
    return;
  }
  await reply(job, env, client, markRead, res.text, "reply_sent", {
    outcome: res.outcome,
    tools: res.toolCalls?.map((t) => t.name),
    rounds: res.rounds,
    ms: Date.now() - started,
    via: meta.via,
    waitMs: meta.waitMs,
    ...(voice ? { voice: true, sttMs: voice.sttMs, stt: voice.stt } : {}),
    ...(job.forwarded ? { forwarded: true } : {}),
    ...(channel !== "whatsapp" ? { channel } : {}),
    ...(job.group ? { group: true } : {}),
    ...(quoted ? { quoted: quoted.kind } : {}),
  });
}

/** Telegram: answer as a reply to the asker's message, in the same forum topic. */
function sendOptions(job: InboundJob): SendOptions {
  if (jobChannel(job) !== "telegram") return {};
  return { replyTo: job.waMessageId, ...(job.threadId ? { threadId: job.threadId } : {}) };
}

/** How many messages one person may send Sabi in a group per rate-limit window. */
const GROUP_PERSON_LIMIT = 6;

const GROUP_DELETE_REPLY: Record<Language, string> = {
  pcm: "To delete your data, abeg send *delete my data* to me for private chat, no be here 🙏",
  en: "To delete your data, please send *delete my data* to me in a private chat, not here 🙏",
  yo: "Láti pa data yín rẹ́, ẹ jọ̀ọ́ ẹ fi *delete my data* ránṣẹ́ sí mi ní ìkọ̀kọ̀, kì í ṣe ibí 🙏",
};

async function savedLanguage(env: Env, userId: string): Promise<Language | null> {
  const row = await env.DB.prepare("SELECT language FROM users WHERE id = ?")
    .bind(userId)
    .first<{ language: string | null }>();
  return asLanguage(row?.language);
}

async function saveTranscript(env: Env, job: InboundJob, text: string): Promise<void> {
  await env.DB.prepare("UPDATE messages SET text = ? WHERE wa_message_id = ? AND direction = 'in'")
    .bind(text, job.waMessageId)
    .run();
}

async function reply(
  job: InboundJob,
  env: Env,
  client: ChatClient,
  markRead: Promise<void>,
  text: string,
  eventName: string,
  props?: Record<string, unknown>,
): Promise<void> {
  // In case Claude ever echoes a seed phrase or private key: it is never sent or stored.
  const safe = redactSecrets(text);
  const [outId] = await Promise.all([client.sendText(job.waId, safe, sendOptions(job)), markRead]);
  // Marked done together with storing the reply, so a later delivery never answers it again.
  try {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO messages (id, wa_message_id, user_id, direction, kind, text, created_at)
         VALUES (?, ?, ?, 'out', 'text', ?, ?)`,
      ).bind(crypto.randomUUID(), outId || null, job.userId, safe, Date.now()),
      env.DB.prepare(
        "UPDATE messages SET done_at = ? WHERE wa_message_id = ? AND done_at IS NULL",
      ).bind(Date.now(), job.waMessageId),
    ]);
  } catch (err) {
    // The reply is already on the user's phone: never send it again. Losing it from the history
    // is the smaller problem. Try once more to mark the message done.
    log.error("reply_store_failed", { error: err instanceof Error ? err.name : "unknown" });
    await markDone(env, job.waMessageId).catch(() => {});
  }
  await trackEvent(env.DB, eventName, { userId: job.userId, ...(props ? { props } : {}) });
}

/** Sends without storing anything (after the user deleted their data). Never throws. */
async function sendOnly(
  job: InboundJob,
  client: ChatClient,
  markRead: Promise<void>,
  text: string,
): Promise<void> {
  try {
    await Promise.all([client.sendText(job.waId, text, sendOptions(job)), markRead]);
  } catch (err) {
    // The data is already deleted; a retry would find nothing to answer.
    log.warn("delete_goodbye_failed", { status: channelErrorInfo(err).status });
  }
}

async function markDone(env: Env, waMessageId: string): Promise<void> {
  await env.DB.prepare(
    "UPDATE messages SET done_at = ? WHERE wa_message_id = ? AND done_at IS NULL",
  )
    .bind(Date.now(), waMessageId)
    .run();
}
