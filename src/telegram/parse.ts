// Turns a Telegram webhook update into one incoming message. Only private chats with the bot are
// answered for now; groups, channels, edits and other update types return null (ignored).
import { telegramMessageId } from "../clients/telegram";
import type { InboundKind } from "../whatsapp/parse";

export interface TelegramInbound {
  /** "tg:<chat>:<message>": unique, stored in messages.wa_message_id. */
  messageId: string;
  /** The private chat's id (the same as the user's Telegram id). Never log this. */
  chatId: string;
  name?: string;
  kind: InboundKind;
  text?: string;
  /** Telegram file_id of a voice note or audio file. */
  mediaId?: string;
  mimeType?: string;
  /** Recorded with Telegram's mic button. */
  voice?: boolean;
  /** Forwarded from another chat: someone else wrote it. */
  forwarded?: boolean;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const id = (v: unknown): string | undefined =>
  typeof v === "number" && Number.isSafeInteger(v) ? String(v) : undefined;

/** "/start", "/start@sabi_bot hi", "/help": the user is opening the bot, so greet them. */
const GREETING_COMMAND = /^\/(start|help)(@\w+)?(\s|$)/i;

export function parseTelegramUpdate(update: unknown): TelegramInbound | null {
  if (!isObj(update) || !isObj(update.message)) return null;
  const m = update.message;
  const chat = isObj(m.chat) ? m.chat : null;
  const chatId = id(chat?.id);
  const messageNo = id(m.message_id);
  if (!chat || chat.type !== "private" || !chatId || !messageNo) return null;
  const from = isObj(m.from) ? m.from : null;
  if (from?.is_bot === true) return null;

  const base: TelegramInbound = {
    messageId: telegramMessageId(chatId, messageNo),
    chatId,
    kind: "unsupported",
    ...(str(from?.first_name) ? { name: str(from?.first_name)!.slice(0, 80) } : {}),
    ...(isObj(m.forward_origin) ? { forwarded: true } : {}),
  };

  const text = str(m.text);
  if (text !== undefined) {
    return { ...base, kind: "text", text: GREETING_COMMAND.test(text.trim()) ? "Hi" : text };
  }
  const media = isObj(m.voice) ? m.voice : isObj(m.audio) ? m.audio : null;
  const fileId = str(media?.file_id);
  if (media && fileId) {
    return {
      ...base,
      kind: "audio",
      mediaId: fileId,
      mimeType: str(media.mime_type) ?? "audio/ogg",
      ...(isObj(m.voice) ? { voice: true } : {}),
    };
  }
  return base; // photo, sticker, document…: Sabi says it can only read text and voice notes.
}
