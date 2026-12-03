import { WhatsAppClient, WhatsAppError, whatsAppConfigFromEnv } from "../clients/whatsapp";
import { ConfigError, getConfig } from "../lib/config";
import { trackEvent } from "../lib/events";
import { log } from "../lib/logger";
import { checkRateLimit } from "../lib/rateLimit";
import type { InboundJob } from "./types";

// ISSUE-03 echo reply. ISSUE-07 replaces this with the Claude brain.
export const ECHO_REPLY = "Sabi dey here 👋";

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
      await processInbound(job, env, wa);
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

async function processInbound(job: InboundJob, env: Env, client: WhatsAppClient): Promise<void> {
  const { decision, retryAfterMs } = await rateDecision(job, env);
  // Over the limit: tell the user once per window ("notice"), then stay quiet ("blocked").
  if (decision === "blocked") return;
  if (decision === "notice") {
    await reply(job, env, client, slowDownReply(retryAfterMs), "rate_limit_notice");
    return;
  }

  const text = job.secretWarning ? SECRET_WARNING : ECHO_REPLY;
  await reply(job, env, client, text, job.secretWarning ? "secret_warning_sent" : "reply_sent");
}

async function reply(
  job: InboundJob,
  env: Env,
  client: WhatsAppClient,
  text: string,
  eventName: string,
): Promise<void> {
  // Blue ticks + "typing…" run at the same time as the reply, so they don't slow it down.
  // Not critical: if marking read fails, the reply still goes out.
  const markRead = client.markRead(job.waMessageId).catch((err: unknown) => {
    log.warn("wa_mark_read_failed", {
      status: err instanceof WhatsAppError ? err.status : undefined,
    });
  });

  const [outId] = await Promise.all([client.sendText(job.waId, text), markRead]);
  await env.DB.prepare(
    `INSERT INTO messages (id, wa_message_id, user_id, direction, kind, text, created_at)
     VALUES (?, ?, ?, 'out', 'text', ?, ?)`,
  )
    .bind(crypto.randomUUID(), outId || null, job.userId, text, Date.now())
    .run();
  await trackEvent(env.DB, eventName, { userId: job.userId });
}
