import type { Channel } from "../channels/types";
import type { QuotedMessage } from "../telegram/parse";
import type { InboundKind } from "../whatsapp/parse";

/** One incoming chat message (WhatsApp or Telegram), waiting in the queue to be answered. */
export interface InboundJob {
  type: "whatsapp_inbound" | "telegram_inbound";
  /** Where the message came from. Left out on older jobs, which are all WhatsApp. */
  channel?: Channel;
  userId: string;
  /**
   * The id to reply to on that channel: the WhatsApp number, or the Telegram chat id. Never log
   * this. (The name predates Telegram.)
   */
  waId: string;
  /** The message's unique id (Telegram ids are "tg:<chat>:<message>"). Stored in messages. */
  waMessageId: string;
  kind: InboundKind;
  text?: string;
  mediaId?: string;
  mimeType?: string;
  /** A voice note recorded in the app (not a shared audio file). */
  voice?: boolean;
  replyId?: string;
  /** Forwarded from another chat: someone else wrote it. */
  forwarded?: boolean;
  /** The message contained a seed phrase or private key (already hidden in `text`). */
  secretWarning?: boolean;
  /** Telegram: the message came from a group (the job's user is the group). */
  group?: boolean;
  /** Telegram groups: the sender's first name, and their id for per-person limits (never log it). */
  senderName?: string;
  senderId?: string;
  /** Telegram forum groups: the topic to answer in. */
  threadId?: string;
  /** Telegram: the message this one replies to. */
  quoted?: QuotedMessage;
}

/** The job's channel: older jobs have none and are WhatsApp. */
export function jobChannel(job: InboundJob): Channel {
  return job.channel ?? (job.type === "telegram_inbound" ? "telegram" : "whatsapp");
}

export function isInboundJob(body: unknown): body is InboundJob {
  const t = (body as { type?: unknown } | null)?.type;
  return t === "whatsapp_inbound" || t === "telegram_inbound";
}
