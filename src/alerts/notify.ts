// Delivers a fired price alert. Inside the user's 24-hour WhatsApp window it is a normal message
// in their language; outside it (or if WhatsApp says the window is closed) it is the approved
// template. Telegram users always get a normal message (Telegram has no such window). Web chat
// users only get it stored, and the /try page shows it. What was sent is
// stored as an outgoing message, so the next reply knows about it.
import type { Language } from "../brain/prompt";
import type { ChatClient } from "../channels/types";
import type { WhatsAppClient } from "../clients/whatsapp";
import { WhatsAppError } from "../clients/whatsapp";
import { withAttribution } from "../lib/attribution";
import { formatNaira } from "../lib/format";
import { log } from "../lib/logger";
import type { AlertDirection } from "./crossing";
import { ALERT_TEMPLATE_LANGUAGE, ALERT_TEMPLATE_NAME, alertTemplateText } from "./template";

/** A little under 24 hours, so a message is never sent just as the window closes. */
export const WINDOW_MS = 23.5 * 3_600_000;

export type SentVia = "text" | "template" | "stored" | "failed";

export interface FiredAlert {
  userId: string;
  symbol: string;
  direction: AlertDirection;
  targetNgn: number;
  priceNgn: number;
}

export function alertText(lang: Language, a: FiredAlert): string {
  const price = formatNaira(a.priceNgn);
  const target = formatNaira(a.targetNgn);
  const up = a.direction === "above";
  const text =
    lang === "en"
      ? `🔔 *Price alert:* ${a.symbol} is now ${price} (your alert: ${up ? "above" : "below"} ${target}).\nReply if you want me to check it for you.`
      : lang === "yo"
        ? `🔔 *Ìkìlọ̀ iye owó:* ${a.symbol} ti dé ${price} báyìí (ìkìlọ̀ yín: ${up ? "ju" : "kéré sí"} ${target}).\nẸ dá mi lóhùn tí ẹ bá fẹ́ kí n yẹ̀ ẹ́ wò.`
        : `🔔 *Price alert:* ${a.symbol} don reach ${price} (your alert: ${up ? "above" : "below"} ${target}).\nReply me if you wan make I check am for you.`;
  // The price came from CoinGecko.
  return withAttribution(text);
}

export async function sendAlert(
  env: Env,
  a: FiredAlert,
  getClient: () => WhatsAppClient,
  now: number,
  getTelegram?: () => ChatClient,
): Promise<SentVia> {
  const user = await env.DB.prepare(
    `SELECT u.wa_id, u.tg_id, u.language,
       (SELECT MAX(created_at) FROM messages m WHERE m.user_id = u.id AND m.direction = 'in') AS last_in
     FROM users u WHERE u.id = ?`,
  )
    .bind(a.userId)
    .first<{
      wa_id: string | null;
      tg_id: string | null;
      language: string | null;
      last_in: number | null;
    }>();
  if (!user) return "failed";
  const lang = asLang(user.language) ?? asLang(env.DEFAULT_LANGUAGE) ?? "pcm";
  const text = alertText(lang, a);

  if (!user.wa_id && user.tg_id && getTelegram) {
    try {
      const outId = await getTelegram().sendText(user.tg_id, text);
      await store(env, a.userId, text, outId);
      return "text";
    } catch (err) {
      log.warn("alert_send_failed", { channel: "telegram", status: statusOf(err) });
      return "failed";
    }
  }
  if (!user.wa_id) {
    await store(env, a.userId, text, null);
    return "stored";
  }

  const client = getClient();
  const inWindow = user.last_in !== null && now - user.last_in < WINDOW_MS;
  if (inWindow) {
    try {
      const outId = await client.sendText(user.wa_id, text);
      await store(env, a.userId, text, outId);
      return "text";
    } catch (err) {
      if (!(err instanceof WhatsAppError && err.outsideWindow)) {
        log.warn("alert_send_failed", { code: codeOf(err), status: statusOf(err) });
        return "failed";
      }
      // The window closed after all: fall through to the template.
    }
  }

  const priceText = formatNaira(a.priceNgn);
  try {
    const outId = await client.sendTemplate(
      user.wa_id,
      ALERT_TEMPLATE_NAME,
      ALERT_TEMPLATE_LANGUAGE,
      [a.symbol, priceText],
    );
    await store(env, a.userId, alertTemplateText(a.symbol, priceText), outId);
    return "template";
  } catch (err) {
    // 132001: the template isn't approved (yet). The alert has fired; it is not retried.
    log.warn("alert_template_failed", {
      code: codeOf(err),
      status: statusOf(err),
      notReady: err instanceof WhatsAppError && err.templateNotReady,
    });
    return "failed";
  }
}

async function store(env: Env, userId: string, text: string, outId: string | null): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO messages (id, wa_message_id, user_id, direction, kind, text, created_at)
     VALUES (?, ?, ?, 'out', 'text', ?, ?)`,
  )
    .bind(crypto.randomUUID(), outId || null, userId, text, Date.now())
    .run()
    .catch(() => log.warn("alert_store_failed"));
}

const codeOf = (err: unknown) => (err instanceof WhatsAppError ? err.code : undefined);
const statusOf = (err: unknown) => (err as { status?: number } | null)?.status;

function asLang(v: string | null | undefined): Language | null {
  return v === "pcm" || v === "en" || v === "yo" ? v : null;
}
