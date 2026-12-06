// Public pages: the landing page (/) and the privacy note (/privacy), SABI_PLAN.md ISSUE-17.
// Plain HTML with no scripts. A few {{PLACEHOLDERS}} are filled here so the WhatsApp number and
// the CoinGecko attribution each live in one place.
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

function fill(html: string, values: Record<string, string>): string {
  return html.replace(/\{\{([A-Z_]+)\}\}/g, (m, key: string) => values[key] ?? m);
}

export function serveLanding(c: Ctx): Response {
  const html = fill(landingPage, {
    WHATSAPP_LINK: whatsappLink(c.env),
    ATTRIBUTION: attributionHtml(),
  });
  return c.html(html, 200, PAGE_HEADERS);
}

export function servePrivacy(c: Ctx): Response {
  return c.html(fill(privacyPage, { ATTRIBUTION: attributionHtml() }), 200, PAGE_HEADERS);
}
