// What the message pipeline needs from a chat app (WhatsApp now, Telegram next). The queue
// consumer, voice notes and notices talk to this interface, so adding a channel means writing one
// client, not touching the pipeline.

/** The chat apps Sabi answers on. The web chat (/try) has its own route and is not listed. */
export type Channel = "whatsapp" | "telegram";

/** Telegram groups: answer as a reply to the asker's message, in the same forum topic. */
export interface SendOptions {
  /** The message to reply to ("tg:<chat>:<message>"). */
  replyTo?: string;
  /** Forum topic id. */
  threadId?: string;
}

export interface ChatClient {
  /** Sends a text message. `to` is the user's id on that channel. Returns the new message id. */
  sendText(to: string, body: string, opts?: SendOptions): Promise<string>;
  /** Shows the user Sabi is on it (WhatsApp: blue ticks and "typing…"; Telegram: "typing…"). */
  markRead(messageId: string, opts?: SendOptions): Promise<void>;
  /** Downloads an attachment (a voice note) by the id the channel gave it. */
  downloadMedia(mediaId: string): Promise<{ data: ArrayBuffer; mimeType: string }>;
}

/** The fields Sabi reads from a channel client's errors. WhatsAppError and TelegramError have them. */
export interface ChannelErrorInfo {
  status: number | undefined;
  code: number | undefined;
  /** Trying again later might work (rate limit, outage, timeout). Unknown errors count as true. */
  retryable: boolean;
  /** WhatsApp only: the 24-hour window is closed, so only a template can be sent. */
  outsideWindow: boolean;
}

/** Reads the error fields without caring which channel threw it. */
export function channelErrorInfo(err: unknown): ChannelErrorInfo {
  const e = (err ?? {}) as Partial<
    Record<"status" | "code" | "retryable" | "outsideWindow", unknown>
  >;
  const known = err instanceof Error && typeof e.retryable === "boolean";
  return {
    status: known && typeof e.status === "number" ? e.status : undefined,
    code: known && typeof e.code === "number" ? e.code : undefined,
    retryable: known ? Boolean(e.retryable) : true,
    outsideWindow: known && e.outsideWindow === true,
  };
}

/** True for an error thrown by a channel client (not a bug in Sabi's own code). */
export function isChannelError(err: unknown): boolean {
  return err instanceof Error && typeof (err as { retryable?: unknown }).retryable === "boolean";
}
