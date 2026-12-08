// Sends a message to a user outside a reply (after a link was used), in their language, on the
// app they use (WhatsApp or Telegram), and stores it like any other outgoing message. A web chat
// user only gets it stored: the /try page shows it. If WhatsApp refuses it (e.g. the user's last message is over
// 24 hours old), it is still stored, so Sabi's next reply knows about it. Never throws: the page
// has already answered.
import type { Language } from "../brain/prompt";
import type { ChatClient } from "../channels/types";
import { channelErrorInfo } from "../channels/types";
import { TelegramClient, telegramConfigFromEnv } from "../clients/telegram";
import { WhatsAppClient, whatsAppConfigFromEnv } from "../clients/whatsapp";
import { log } from "../lib/logger";
import { redactSecrets } from "../lib/secrets";

export async function notifyUser(
  env: Env,
  userId: string,
  text: (lang: Language) => string,
  client?: WhatsAppClient,
  telegramClient?: ChatClient,
): Promise<void> {
  try {
    const user = await env.DB.prepare("SELECT wa_id, tg_id, language FROM users WHERE id = ?")
      .bind(userId)
      .first<{ wa_id: string | null; tg_id: string | null; language: string | null }>();
    if (!user) return;
    const lang = asLang(user.language) ?? asLang(String(env.DEFAULT_LANGUAGE)) ?? "pcm";
    const body = redactSecrets(text(lang));
    let outId: string | null = null;
    const to = user.wa_id ?? user.tg_id;
    if (to) {
      try {
        const chat: ChatClient = user.wa_id
          ? (client ?? new WhatsAppClient(whatsAppConfigFromEnv(env)))
          : (telegramClient ?? new TelegramClient(telegramConfigFromEnv(env)));
        outId = await chat.sendText(to, body);
      } catch (err) {
        const info = channelErrorInfo(err);
        if (info.outsideWindow) log.warn("wa_outside_window");
        else
          log.warn("notify_send_failed", {
            channel: user.wa_id ? "whatsapp" : "telegram",
            error: err instanceof Error ? err.name : "unknown",
            status: info.status,
          });
      }
    }
    await env.DB.prepare(
      `INSERT INTO messages (id, wa_message_id, user_id, direction, kind, text, created_at)
       VALUES (?, ?, ?, 'out', 'text', ?, ?)`,
    )
      .bind(crypto.randomUUID(), outId || null, userId, body, Date.now())
      .run();
  } catch (err) {
    log.warn("notify_failed", { error: err instanceof Error ? err.name : "unknown" });
  }
}

function asLang(v: string | null): Language | null {
  return v === "pcm" || v === "en" || v === "yo" ? v : null;
}
