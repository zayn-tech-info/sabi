import { respond, type RespondArgs } from "../brain/respond";
import { WhatsAppClient, WhatsAppError, whatsAppConfigFromEnv } from "../clients/whatsapp";
import { ConfigError, getConfig } from "../lib/config";
import { trackEvent } from "../lib/events";
import { log } from "../lib/logger";
import { checkRateLimit } from "../lib/rateLimit";
import type { InboundJob } from "./types";

/** Answers a text message (the Claude brain). Tests pass a fake one. */
export type Answerer = (
  env: Env,
  args: RespondArgs,
) => Promise<{ text: string; outcome?: string; toolCalls?: { name: string }[]; rounds?: number }>;

/** Voice notes are answered from ISSUE-10 (Speko). Until then: ask for text. */
export const VOICE_SOON_REPLY =
  "I hear say you send voice note 🎤 Small time I go fit listen am. For now, abeg type your question.";

/** Stickers, images, locations and other things Sabi can't read. */
export const UNSUPPORTED_REPLY =
  "I fit only read text messages for now 🙏 Ask me about your wallet, coin prices, or if a coin na scam.";

/** Sent when someone pastes a seed phrase or private key. Sabi never stores it. */
export const SECRET_WARNING =
  "⚠️ Abeg STOP! Never send your 12 secret words or private key to anybody, not even Sabi. " +
  "I no save am, I don hide am.\n\n" +
  "Anybody wey get those words fit take all your money. To be safe, open Phantom, " +
  "create a NEW wallet and move your money there now.\n\n" +
  "Sabi will never ask you for them.";

export function slowDownReply(retryAfterMs: number): string {
  const minutes = Math.max(1, Math.ceil(retryAfterMs / 60_000));
  return `Abeg, slow down small 🙏 You don send plenty messages. Try again in ${minutes} min.`;
}

/** Processes queued WhatsApp messages: rate limit, mark read, reply, store the reply. */
export async function handleQueueBatch(
  batch: MessageBatch<unknown>,
  env: Env,
  client?: WhatsAppClient,
  answer: Answerer = respond,
): Promise<void> {
  let wa: WhatsAppClient;
  try {
    wa = client ?? new WhatsAppClient(whatsAppConfigFromEnv(env));
  } catch (err) {
    // e.g. WHATSAPP_TOKEN missing: keep the messages and try again later. After the last retry
    // they move to the dead-letter queue (sabi-inbound-dlq) instead of being lost.
    log.error("wa_config_error", { missing: err instanceof ConfigError ? err.missing : undefined });
    batch.retryAll({ delaySeconds: 300 });
    return;
  }

  for (const message of batch.messages) {
    const job = message.body as InboundJob;
    if (job?.type !== "whatsapp_inbound") {
      message.ack(); // Unknown job: drop it rather than retry forever.
      continue;
    }
    try {
      await processInbound(job, env, wa, answer);
      message.ack();
    } catch (err) {
      const retryable = err instanceof WhatsAppError ? err.retryable : true;
      log.error("wa_reply_failed", {
        retryable,
        attempts: message.attempts,
        status: err instanceof WhatsAppError ? err.status : undefined,
        code: err instanceof WhatsAppError ? err.code : undefined,
      });
      if (retryable) message.retry({ delaySeconds: Math.min(2 ** message.attempts, 30) });
      else message.ack();
    }
  }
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
  const decision: RateDecision = rl.allowed ? "allowed" : rl.justExceeded ? "notice" : "blocked";
  await env.DB.prepare(
    "UPDATE messages SET rate_decision = ? WHERE wa_message_id = ? AND rate_decision IS NULL",
  )
    .bind(decision, job.waMessageId)
    .run();
  if (!rl.allowed) log.warn("rate_limited", { count: rl.count });
  return { decision, retryAfterMs: rl.retryAfterMs };
}

async function processInbound(
  job: InboundJob,
  env: Env,
  client: WhatsAppClient,
  answer: Answerer,
): Promise<void> {
  const { decision, retryAfterMs } = await rateDecision(job, env);
  // Over the limit: tell the user once per window ("notice"), then stay quiet ("blocked").
  if (decision === "blocked") return;

  // Blue ticks + "typing…" while Sabi thinks. Not critical: if it fails, the reply still goes out.
  const markRead = client.markRead(job.waMessageId).catch((err: unknown) => {
    log.warn("wa_mark_read_failed", {
      status: err instanceof WhatsAppError ? err.status : undefined,
    });
  });

  if (decision === "notice") {
    await reply(job, env, client, markRead, slowDownReply(retryAfterMs), "rate_limit_notice");
    return;
  }
  if (job.secretWarning) {
    await reply(job, env, client, markRead, SECRET_WARNING, "secret_warning_sent");
    return;
  }
  if (job.kind === "audio") {
    await reply(job, env, client, markRead, VOICE_SOON_REPLY, "voice_not_ready");
    return;
  }
  const text = job.text?.trim();
  if (!text) {
    await reply(job, env, client, markRead, UNSUPPORTED_REPLY, "unsupported_message");
    return;
  }

  const started = Date.now();
  const res = await answer(env, { userId: job.userId, text, waMessageId: job.waMessageId });
  await reply(job, env, client, markRead, res.text, "reply_sent", {
    outcome: res.outcome,
    tools: res.toolCalls?.map((t) => t.name),
    rounds: res.rounds,
    ms: Date.now() - started,
  });
}

async function reply(
  job: InboundJob,
  env: Env,
  client: WhatsAppClient,
  markRead: Promise<void>,
  text: string,
  eventName: string,
  props?: Record<string, unknown>,
): Promise<void> {
  const [outId] = await Promise.all([client.sendText(job.waId, text), markRead]);
  await env.DB.prepare(
    `INSERT INTO messages (id, wa_message_id, user_id, direction, kind, text, created_at)
     VALUES (?, ?, ?, 'out', 'text', ?, ?)`,
  )
    .bind(crypto.randomUUID(), outId || null, job.userId, text, Date.now())
    .run();
  await trackEvent(env.DB, eventName, { userId: job.userId, ...(props ? { props } : {}) });
}
