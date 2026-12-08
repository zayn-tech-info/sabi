import type { ChatClient, SendOptions } from "../channels/types";
import { ConfigError } from "../lib/config";
import { log } from "../lib/logger";
import { splitForTelegram, toTelegramHtml } from "../telegram/format";

// Telegram Bot API client (https://core.telegram.org/bots/api, Bot API 10.5, checked 2026-12-08).
// The bot token is part of every URL, so URLs are never logged, and neither are chat ids or file
// paths. Errors carry only the HTTP status, Telegram's error code and its short description.

export interface TelegramConfig {
  token: string;
  /** Request timeout in ms (default 10 s). */
  timeoutMs?: number;
}

/** Biggest file Sabi downloads. Telegram lets bots download up to 20 MB. */
export const MAX_TELEGRAM_MEDIA_BYTES = 10_000_000;

export class TelegramError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: number,
  ) {
    super(message);
    this.name = "TelegramError";
  }

  /** True when trying again later might work (rate limits, Telegram outages, timeouts). */
  get retryable(): boolean {
    return this.status === 0 || this.status === 429 || this.status >= 500;
  }

  /** Telegram has no 24-hour window: always false (WhatsApp-only concept). */
  get outsideWindow(): boolean {
    return false;
  }
}

export function telegramConfigFromEnv(env: Env): TelegramConfig {
  const token = env.TELEGRAM_BOT_TOKEN;
  if (!token) throw new ConfigError(["TELEGRAM_BOT_TOKEN"]);
  return { token };
}

/** Sabi's id for a Telegram message: unique across chats, and it carries the chat for "typing". */
export function telegramMessageId(chatId: string | number, messageId: string | number): string {
  return `tg:${chatId}:${messageId}`;
}

export function parseTelegramMessageId(id: string): { chatId: string; messageId: string } | null {
  const m = /^tg:(-?\d+):(\d+)$/.exec(id);
  return m ? { chatId: m[1]!, messageId: m[2]! } : null;
}

export interface WebhookInfo {
  url: string;
  pending_update_count: number;
  last_error_date?: number;
  last_error_message?: string;
  allowed_updates?: string[];
}

export class TelegramClient implements ChatClient {
  constructor(private readonly cfg: TelegramConfig) {}

  /** Sends Sabi's reply, split if long. Returns the id of the last message sent. */
  async sendText(to: string, body: string, opts: SendOptions = {}): Promise<string> {
    let lastId = "";
    const replyTo = opts.replyTo ? parseTelegramMessageId(opts.replyTo) : null;
    let first = true;
    for (const chunk of splitForTelegram(body)) {
      // Only the first part replies to the asker's message; every part stays in the same topic.
      const where = {
        chat_id: to,
        ...(opts.threadId ? { message_thread_id: Number(opts.threadId) } : {}),
        ...(first && replyTo && replyTo.chatId === to
          ? {
              reply_parameters: {
                message_id: Number(replyTo.messageId),
                allow_sending_without_reply: true,
              },
            }
          : {}),
      };
      first = false;
      let sent: { message_id: number };
      try {
        sent = await this.call<{ message_id: number }>("sendMessage", {
          ...where,
          text: toTelegramHtml(chunk),
          parse_mode: "HTML",
          link_preview_options: { is_disabled: true },
        });
      } catch (err) {
        // If Telegram can't read the formatting, send the words plain rather than nothing.
        if (!(err instanceof TelegramError) || err.status !== 400 || !/pars/i.test(err.message)) {
          throw err;
        }
        log.warn("tg_html_rejected");
        sent = await this.call<{ message_id: number }>("sendMessage", {
          ...where,
          text: chunk,
          link_preview_options: { is_disabled: true },
        });
      }
      lastId = telegramMessageId(to, sent.message_id);
    }
    return lastId;
  }

  /** Shows "typing…" in the chat (Telegram has no read receipts for bots). */
  async markRead(messageId: string, opts: SendOptions = {}): Promise<void> {
    const ids = parseTelegramMessageId(messageId);
    if (!ids) return;
    await this.call("sendChatAction", {
      chat_id: ids.chatId,
      action: "typing",
      ...(opts.threadId ? { message_thread_id: Number(opts.threadId) } : {}),
    });
  }

  /** Downloads a file (a voice note) by its file_id. */
  async downloadMedia(
    fileId: string,
    maxBytes = MAX_TELEGRAM_MEDIA_BYTES,
  ): Promise<{ data: ArrayBuffer; mimeType: string }> {
    const file = await this.call<{ file_path?: string; file_size?: number }>("getFile", {
      file_id: fileId,
    });
    if (!file.file_path) throw new TelegramError("File has no path", 404);
    if ((file.file_size ?? 0) > maxBytes) throw new TelegramError("File is too large", 413);
    const res = await this.fetchWithTimeout(
      `https://api.telegram.org/file/bot${this.cfg.token}/${file.file_path}`,
      { method: "GET" },
    );
    if (!res.ok) throw new TelegramError("File download failed", res.status);
    const data = await res.arrayBuffer();
    if (data.byteLength > maxBytes) throw new TelegramError("File is too large", 413);
    return { data, mimeType: mimeFromPath(file.file_path) };
  }

  /** The bot's own info (BotFullInfo since Bot API 10.5). */
  getMe(): Promise<{
    id: number;
    username?: string;
    first_name: string;
    can_read_all_group_messages?: boolean;
  }> {
    return this.call("getMe", {});
  }

  /**
   * Group Privacy off, so Sabi gets "@sabi" on a reply to someone else's message (with privacy on,
   * Telegram only sends commands and replies to the bot). Sabi still drops every group message
   * that isn't addressed to it before storing or reading anything.
   */
  readAllGroupMessages(): Promise<boolean> {
    return this.call("setMySettings", { can_read_all_group_messages: true });
  }

  setWebhook(url: string, secretToken: string): Promise<boolean> {
    return this.call("setWebhook", {
      url,
      secret_token: secretToken,
      allowed_updates: ["message", "my_chat_member"],
      max_connections: 40,
    });
  }

  getWebhookInfo(): Promise<WebhookInfo> {
    return this.call("getWebhookInfo", {});
  }

  private async call<T = unknown>(method: string, params: Record<string, unknown>): Promise<T> {
    const started = Date.now();
    const res = await this.fetchWithTimeout(
      `https://api.telegram.org/bot${this.cfg.token}/${method}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(params),
      },
    );
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      result?: T;
      description?: string;
      error_code?: number;
    };
    if (!res.ok || !data.ok) {
      log.warn("tg_call_failed", { method, status: res.status, ms: Date.now() - started });
      throw new TelegramError(
        (data.description ?? "Telegram API error").slice(0, 200),
        res.status,
        data.error_code,
      );
    }
    return data.result as T;
  }

  private async fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
    try {
      return await fetch(url, {
        ...init,
        signal: AbortSignal.timeout(this.cfg.timeoutMs ?? 10_000),
      });
    } catch (err) {
      // Network failure or timeout: status 0 marks it as retryable.
      throw new TelegramError(err instanceof Error ? err.name : "Network error", 0);
    }
  }
}

function mimeFromPath(path: string): string {
  const ext = path.split(".").pop()?.toLowerCase();
  if (ext === "oga" || ext === "ogg" || ext === "opus") return "audio/ogg";
  if (ext === "mp3") return "audio/mpeg";
  if (ext === "m4a" || ext === "mp4") return "audio/mp4";
  if (ext === "wav") return "audio/wav";
  return "application/octet-stream";
}
