import { WhatsAppClient, WhatsAppError, whatsAppConfigFromEnv } from "../clients/whatsapp";
import type { InboundJob } from "./types";

// ISSUE-03 echo reply. ISSUE-07 replaces this with the Claude brain.
export const ECHO_REPLY = "Sabi dey here 👋";

/** Processes queued WhatsApp messages: mark read, reply, store the reply. */
export async function handleQueueBatch(
  batch: MessageBatch<unknown>,
  env: Env,
  client: WhatsAppClient = new WhatsAppClient(whatsAppConfigFromEnv(env)),
): Promise<void> {
  for (const message of batch.messages) {
    const job = message.body as InboundJob;
    if (job?.type !== "whatsapp_inbound") {
      message.ack(); // Unknown job: drop it rather than retry forever.
      continue;
    }
    try {
      await processInbound(job, env, client);
      message.ack();
    } catch (err) {
      const retryable = err instanceof WhatsAppError ? err.retryable : true;
      console.error(
        JSON.stringify({
          event: "wa_reply_failed",
          retryable,
          attempts: message.attempts,
          status: err instanceof WhatsAppError ? err.status : undefined,
          code: err instanceof WhatsAppError ? err.code : undefined,
        }),
      );
      if (retryable) message.retry({ delaySeconds: Math.min(2 ** message.attempts, 30) });
      else message.ack();
    }
  }
}

async function processInbound(job: InboundJob, env: Env, client: WhatsAppClient): Promise<void> {
  // Blue ticks + "typing…" run at the same time as the reply, so they don't slow it down.
  // Not critical: if marking read fails, the reply still goes out.
  const markRead = client.markRead(job.waMessageId).catch((err: unknown) => {
    console.warn(
      JSON.stringify({
        event: "wa_mark_read_failed",
        status: err instanceof WhatsAppError ? err.status : undefined,
      }),
    );
  });

  const [outId] = await Promise.all([client.sendText(job.waId, ECHO_REPLY), markRead]);
  await env.DB.prepare(
    `INSERT INTO messages (id, wa_message_id, user_id, direction, kind, text, created_at)
     VALUES (?, ?, ?, 'out', 'text', ?, ?)`,
  )
    .bind(crypto.randomUUID(), outId || null, job.userId, ECHO_REPLY, Date.now())
    .run();
}
