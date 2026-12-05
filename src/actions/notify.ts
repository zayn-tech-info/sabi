// Sends a WhatsApp message to a user outside a reply (after a link was used), in their language,
// and stores it like any other outgoing message. A web chat user (no WhatsApp number) only gets
// it stored: the /try page shows it. Never throws: the page has already answered.
import type { Language } from "../brain/prompt";
import { WhatsAppClient, whatsAppConfigFromEnv } from "../clients/whatsapp";
import { log } from "../lib/logger";

export async function notifyUser(
  env: Env,
  userId: string,
  text: (lang: Language) => string,
  client?: WhatsAppClient,
): Promise<void> {
  try {
    const user = await env.DB.prepare("SELECT wa_id, language FROM users WHERE id = ?")
      .bind(userId)
      .first<{ wa_id: string | null; language: string | null }>();
    if (!user) return;
    const lang = asLang(user.language) ?? asLang(String(env.DEFAULT_LANGUAGE)) ?? "pcm";
    const body = text(lang);
    let outId: string | null = null;
    if (user.wa_id) {
      const wa = client ?? new WhatsAppClient(whatsAppConfigFromEnv(env));
      outId = await wa.sendText(user.wa_id, body);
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
