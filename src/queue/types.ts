import type { InboundKind } from "../whatsapp/parse";

/** One incoming WhatsApp message, waiting in the queue to be answered. */
export interface InboundJob {
  type: "whatsapp_inbound";
  userId: string;
  /** Sender's WhatsApp id (phone number), needed to reply. Never log this. */
  waId: string;
  waMessageId: string;
  kind: InboundKind;
  text?: string;
  mediaId?: string;
  mimeType?: string;
  replyId?: string;
  /** The message contained a seed phrase or private key (already hidden in `text`). */
  secretWarning?: boolean;
}
