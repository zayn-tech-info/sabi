// Turns a Telegram webhook update into one incoming message for Sabi.
//
// Private chats: every message from a person is for Sabi.
// Groups (#52): Sabi answers only messages addressed to it: an @mention of the bot, a reply to one
// of Sabi's own messages, or a command such as /check@bot. Everything else returns null at once, so
// the webhook neither stores nor reads it. A message that replies to another one carries that
// message as `quoted`, so "@sabi" on someone's post is enough for Sabi to know what to look at.
import { telegramMessageId } from "../clients/telegram";
import type { InboundKind } from "../whatsapp/parse";

/** The message the user replied to (or the part of it they quoted). Someone else may have written it. */
export interface QuotedMessage {
  kind: "text" | "audio" | "other";
  /** Its text or caption (or the part the user selected), at most QUOTE_MAX characters. */
  text?: string;
  /** Telegram file_id of a voice note or audio file. */
  mediaId?: string;
  mimeType?: string;
  /** A voice note recorded with the mic button (not a shared audio file). */
  voice?: boolean;
  /** First name (or channel title) of whoever wrote it. */
  authorName?: string;
  /** Sabi wrote it. */
  fromSabi?: boolean;
  /** It was itself forwarded from another chat. */
  forwarded?: boolean;
}

export interface TelegramInbound {
  /** "tg:<chat>:<message>": unique, stored in messages.wa_message_id. */
  messageId: string;
  /** The chat's id: the person's id in a private chat, the group's id in a group. Never log this. */
  chatId: string;
  chatType: "private" | "group";
  /** The group's name (groups only). */
  chatTitle?: string;
  /** The sender's Telegram id (for per-person limits in groups). Never log this. */
  senderId?: string;
  /** The sender's first name. */
  name?: string;
  /** Forum groups: the topic the message is in, so the reply lands in the same topic. */
  threadId?: string;
  kind: InboundKind;
  /** What the user wrote, with Sabi's @username taken out. May be "" in a group ("just tagged"). */
  text?: string;
  /** Telegram file_id of a voice note or audio file. */
  mediaId?: string;
  mimeType?: string;
  /** Recorded with Telegram's mic button. */
  voice?: boolean;
  /** Forwarded from another chat: someone else wrote it. */
  forwarded?: boolean;
  /** The message this one replies to. */
  quoted?: QuotedMessage;
}

/** Who the bot is, to tell which group messages are for it. */
export interface BotIdentity {
  /** Without "@". */
  username?: string;
  /** The number before ":" in the bot token. */
  id?: string;
}

/** Sabi added to or removed from a group. */
export interface MembershipChange {
  chatId: string;
  title?: string;
  joined: boolean;
}

export const QUOTE_MAX = 1500;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const id = (v: unknown): string | undefined =>
  typeof v === "number" && Number.isSafeInteger(v) ? String(v) : undefined;

/** "/start", "/start@sabi_bot hi", "/help": the user is opening the bot, so greet them. */
const GREETING_COMMAND = /^\/(start|help)(@\w+)?(\s|$)/i;
/** "/check", "/check@sabi_bot", "/sabi": "look at the message I replied to". */
const CHECK_COMMAND = /^\/(check|sabi)(@(\w+))?(?=\s|$)/i;

/** The bot's id, taken from its token ("123456:ABC…" → "123456"). */
export function botIdFromToken(token: string | undefined): string | undefined {
  const m = /^(\d+):/.exec(token ?? "");
  return m?.[1];
}

export function parseTelegramUpdate(
  update: unknown,
  bot: BotIdentity = {},
): TelegramInbound | null {
  if (!isObj(update) || !isObj(update.message)) return null;
  const m = update.message;
  const chat = isObj(m.chat) ? m.chat : null;
  const chatId = id(chat?.id);
  const messageNo = id(m.message_id);
  if (!chat || !chatId || !messageNo) return null;
  const group = chat.type === "group" || chat.type === "supergroup";
  if (chat.type !== "private" && !group) return null; // Channels: not answered.
  const from = isObj(m.from) ? m.from : null;
  if (!from || from.is_bot === true) return null; // Bots, and posts sent "as a channel".

  const reply = isObj(m.reply_to_message) ? m.reply_to_message : null;
  // In forum groups every message "replies" to its topic's first message: that's not a real reply.
  const realReply = reply && !isObj(reply.forum_topic_created) ? reply : null;
  const repliesToSabi = !!realReply && isSabi(realReply.from, bot);

  const rawText = str(m.text) ?? str(m.caption);
  const entities = Array.isArray(m.entities)
    ? m.entities
    : Array.isArray(m.caption_entities)
      ? m.caption_entities
      : [];
  let text = rawText;
  if (group) {
    const command = rawText !== undefined ? CHECK_COMMAND.exec(rawText.trim()) : null;
    const commandForSabi = !!command && (!command[3] || sameName(command[3], bot.username));
    const greetingForSabi =
      rawText !== undefined &&
      GREETING_COMMAND.test(rawText.trim()) &&
      new RegExp(`^/\\w+@${escapeRe(bot.username ?? "\u0000")}\\b`, "i").test(rawText.trim());
    const mentioned = rawText !== undefined && mentionsSabi(rawText, entities, bot);
    if (!mentioned && !repliesToSabi && !commandForSabi && !greetingForSabi) return null;
    if (rawText !== undefined) {
      text = greetingForSabi ? "Hi" : stripSabi(rawText, bot, commandForSabi);
    }
  } else if (rawText !== undefined && GREETING_COMMAND.test(rawText.trim())) {
    text = "Hi";
  }

  const threadId = m.is_topic_message === true ? id(m.message_thread_id) : undefined;
  const quoted = realReply ? quoteOf(realReply, m.quote, bot) : undefined;
  const base: TelegramInbound = {
    messageId: telegramMessageId(chatId, messageNo),
    chatId,
    chatType: group ? "group" : "private",
    kind: "unsupported",
    ...(group && str(chat.title) ? { chatTitle: str(chat.title)!.slice(0, 120) } : {}),
    ...(id(from.id) ? { senderId: id(from.id) } : {}),
    ...(str(from.first_name) ? { name: str(from.first_name)!.slice(0, 80) } : {}),
    ...(threadId ? { threadId } : {}),
    ...(isObj(m.forward_origin) ? { forwarded: true } : {}),
    ...(quoted ? { quoted } : {}),
  };

  const media = isObj(m.voice) ? m.voice : isObj(m.audio) ? m.audio : null;
  const fileId = str(media?.file_id);
  if (media && fileId) {
    return {
      ...base,
      kind: "audio",
      mediaId: fileId,
      mimeType: str(media.mime_type) ?? "audio/ogg",
      ...(isObj(m.voice) ? { voice: true } : {}),
      // A caption on a voice note is usually just the @mention; keep any words beyond it.
      ...(text ? { text } : {}),
    };
  }
  if (text !== undefined) {
    // In a group, a bare "@sabi" with nothing to look at is a hello.
    if (group && !text.trim() && !quoted) return { ...base, kind: "text", text: "Hi" };
    return { ...base, kind: "text", text };
  }
  // A photo or sticker: in private Sabi says it reads text and voice notes; in a group, stay quiet.
  return group ? null : base;
}

/** Sabi was added to or removed from a group (the my_chat_member update). */
export function parseMembershipUpdate(update: unknown, bot: BotIdentity): MembershipChange | null {
  if (!isObj(update) || !isObj(update.my_chat_member)) return null;
  const u = update.my_chat_member;
  const chat = isObj(u.chat) ? u.chat : null;
  const chatId = id(chat?.id);
  if (!chat || !chatId || (chat.type !== "group" && chat.type !== "supergroup")) return null;
  const now = isObj(u.new_chat_member) ? u.new_chat_member : null;
  const before = isObj(u.old_chat_member) ? u.old_chat_member : null;
  if (!now) return null;
  if (bot.id && isObj(now.user) && id(now.user.id) !== bot.id) return null;
  const inside = (s: unknown) => s === "member" || s === "administrator" || s === "restricted";
  const title = str(chat.title)?.slice(0, 120);
  if (inside(now.status) && !inside(before?.status)) {
    return { chatId, joined: true, ...(title ? { title } : {}) };
  }
  if ((now.status === "left" || now.status === "kicked") && inside(before?.status)) {
    return { chatId, joined: false, ...(title ? { title } : {}) };
  }
  return null;
}

function quoteOf(reply: Obj, quote: unknown, bot: BotIdentity): QuotedMessage {
  const from = isObj(reply.from) ? reply.from : null;
  const senderChat = isObj(reply.sender_chat) ? reply.sender_chat : null;
  const origin = isObj(reply.forward_origin) ? reply.forward_origin : null;
  const authorName =
    str(from?.first_name) ?? str(senderChat?.title) ?? str(origin?.sender_user_name);
  const selected = isObj(quote) ? str(quote.text) : undefined;
  const body = selected ?? str(reply.text) ?? str(reply.caption);
  const common = {
    ...(authorName ? { authorName: authorName.slice(0, 80) } : {}),
    ...(isSabi(from, bot) ? { fromSabi: true } : {}),
    ...(origin ? { forwarded: true } : {}),
  };
  const media = isObj(reply.voice) ? reply.voice : isObj(reply.audio) ? reply.audio : null;
  const fileId = str(media?.file_id);
  if (media && fileId) {
    return {
      ...common,
      kind: "audio",
      mediaId: fileId,
      mimeType: str(media.mime_type) ?? "audio/ogg",
      ...(isObj(reply.voice) ? { voice: true } : {}),
      ...(body ? { text: clip(body) } : {}),
    };
  }
  if (body) return { ...common, kind: "text", text: clip(body) };
  return { ...common, kind: "other" };
}

function isSabi(from: unknown, bot: BotIdentity): boolean {
  if (!isObj(from) || from.is_bot !== true) return false;
  if (bot.id && id(from.id) === bot.id) return true;
  return sameName(str(from.username), bot.username);
}

function mentionsSabi(text: string, entities: unknown[], bot: BotIdentity): boolean {
  for (const e of entities) {
    if (!isObj(e)) continue;
    const offset = typeof e.offset === "number" ? e.offset : -1;
    const length = typeof e.length === "number" ? e.length : 0;
    if (e.type === "mention" && offset >= 0) {
      // Offsets count UTF-16 units, which is how JavaScript strings are indexed too.
      if (sameName(text.slice(offset + 1, offset + length), bot.username)) return true;
    }
    if (e.type === "text_mention" && isObj(e.user) && bot.id && id(e.user.id) === bot.id) {
      return true;
    }
  }
  return false;
}

/** Takes "@sabi_bot" and a leading "/check@sabi_bot" out of what the user wrote. */
function stripSabi(text: string, bot: BotIdentity, command: boolean): string {
  let t = command ? text.trim().replace(CHECK_COMMAND, "") : text;
  if (bot.username) t = t.replace(new RegExp(`@${escapeRe(bot.username)}\\b`, "gi"), " ");
  return t
    .replace(/[ \t]+/g, " ")
    .replace(/^[\s,:;-]+/, "")
    .trim();
}

function sameName(a: string | undefined, b: string | undefined): boolean {
  return !!a && !!b && a.toLowerCase() === b.replace(/^@/, "").toLowerCase();
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function clip(s: string): string {
  return s.length > QUOTE_MAX ? `${s.slice(0, QUOTE_MAX)}…` : s;
}
