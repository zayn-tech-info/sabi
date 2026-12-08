// Public pages: the landing page (/) and the privacy note (/privacy), SABI_PLAN.md ISSUE-17.
// Plain HTML with no scripts. A few {{PLACEHOLDERS}} are filled here so the WhatsApp number and
// the CoinGecko attribution each live in one place. The Telegram buttons show only when
// TELEGRAM_BOT_USERNAME is set.
import type { Context } from "hono";
import landingPage from "../../web/index.html";
import privacyPage from "../../web/privacy.html";
import { attributionHtml } from "../lib/attribution";
import { PAGE_HEADERS } from "./actions";

type Ctx = Context<{ Bindings: Env }>;

/** https://wa.me/<digits>?text=Hi%20Sabi, or the web chat when no number is configured. */
export function whatsappLink(env: { WHATSAPP_DISPLAY_NUMBER?: string }): string {
  const digits = String(env.WHATSAPP_DISPLAY_NUMBER ?? "").replace(/\D/g, "");
  return digits ? `https://wa.me/${digits}?text=Hi%20Sabi` : "/try";
}

/** https://t.me/<bot>?start=hi, or null when no bot username is configured. */
export function telegramLink(env: { TELEGRAM_BOT_USERNAME?: string }): string | null {
  const name = String(env.TELEGRAM_BOT_USERNAME ?? "")
    .trim()
    .replace(/^@/, "");
  return /^[A-Za-z0-9_]{5,32}$/.test(name) ? `https://t.me/${name}?start=hi` : null;
}

/** https://t.me/<bot>?startgroup=true (Telegram asks which group to add Sabi to), or null. */
export function telegramGroupLink(env: { TELEGRAM_BOT_USERNAME?: string }): string | null {
  const link = telegramLink(env);
  return link ? link.replace("?start=hi", "?startgroup=true") : null;
}

/** Keeps or removes the <!--tg-->…<!--/tg--> blocks (the Telegram buttons). */
export function telegramBlocks(html: string, show: boolean): string {
  return html.replace(/<!--tg-->([\s\S]*?)<!--\/tg-->\n?/g, (_m, inner: string) =>
    show ? inner : "",
  );
}

function fill(html: string, values: Record<string, string>): string {
  return html.replace(/\{\{([A-Z_]+)\}\}/g, (m, key: string) => values[key] ?? m);
}

export function serveLanding(c: Ctx): Response {
  const tg = telegramLink(c.env);
  const html = fill(telegramBlocks(landingPage, tg !== null), {
    WHATSAPP_LINK: whatsappLink(c.env),
    TELEGRAM_LINK: tg ?? "",
    TELEGRAM_GROUP_LINK: telegramGroupLink(c.env) ?? "",
    CHANNELS: tg ? "WhatsApp or Telegram" : "WhatsApp",
    ATTRIBUTION: attributionHtml(),
  });
  return c.html(html, 200, PAGE_HEADERS);
}

/** Shows the Telegram blocks and fills {{TELEGRAM_LINK}} when a bot username is set. */
export function withTelegram(html: string, env: { TELEGRAM_BOT_USERNAME?: string }): string {
  const tg = telegramLink(env);
  return fill(telegramBlocks(html, tg !== null), { TELEGRAM_LINK: tg ?? "" });
}

export function servePrivacy(c: Ctx): Response {
  return c.html(fill(privacyPage, { ATTRIBUTION: attributionHtml() }), 200, PAGE_HEADERS);
}
