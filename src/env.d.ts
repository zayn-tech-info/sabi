// Secrets set in Cloudflare (dashboard or `wrangler secret put`). `wrangler types` can't see them,
// so we declare them here. Never put their values in code or wrangler.jsonc.
interface SabiSecrets {
  WHATSAPP_TOKEN: string;
  WHATSAPP_APP_SECRET: string;
  WHATSAPP_VERIFY_TOKEN: string;
  COINGECKO_API_KEY: string;
  HELIUS_API_KEY: string;
  /** Claude API key (console.anthropic.com), used only by the Worker. */
  ANTHROPIC_API_KEY: string;
  /** Speko voice API key (sk_...), used only by the Worker for speech to text and text to speech. */
  SPEKO_API_KEY: string;
  /** Jupiter swap API key (portal.jup.ag), optional: quotes also work without one, more slowly. */
  JUPITER_API_KEY?: string;
  /** Telegram bot token from @BotFather (issue #47). Worker-only: it goes in the API URL. */
  TELEGRAM_BOT_TOKEN?: string;
  /** Checked on every Telegram webhook call (X-Telegram-Bot-Api-Secret-Token). Agent-generated. */
  TELEGRAM_WEBHOOK_SECRET?: string;
  /** Locks /admin routes (agent-generated, stored only in Cloudflare). Routes 404 when unset. */
  ADMIN_TOKEN: string;
}

// eslint-disable-next-line @typescript-eslint/no-empty-object-type
interface Env extends SabiSecrets {}

declare namespace Cloudflare {
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type
  interface Env extends SabiSecrets {}
}
