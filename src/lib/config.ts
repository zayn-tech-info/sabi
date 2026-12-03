// Typed access to Sabi's settings. Non-secret settings come from wrangler.jsonc "vars";
// secrets come from Cloudflare (dashboard → sabi → Settings → Variables and Secrets, Type: Secret).

export class ConfigError extends Error {
  constructor(readonly missing: string[]) {
    super(
      `Missing secret(s): ${missing.join(", ")}. Add them in Cloudflare → Workers & Pages → sabi → ` +
        `Settings → Variables and Secrets (Type: Secret).`,
    );
    this.name = "ConfigError";
  }
}

export type SecretName = keyof SabiSecrets;

/** Throws a ConfigError naming every missing secret (never their values). */
export function requireSecrets<K extends SecretName>(env: Env, names: K[]): Pick<SabiSecrets, K> {
  const missing = names.filter((n) => !env[n]);
  if (missing.length) throw new ConfigError(missing);
  return Object.fromEntries(names.map((n) => [n, env[n]])) as Pick<SabiSecrets, K>;
}

function num(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && value !== "" && value !== undefined ? n : fallback;
}

export interface SabiConfig {
  publicBaseUrl: string;
  solanaCluster: string;
  defaultLanguage: string;
  voiceReplies: boolean;
  priceGuard: { warnPct: number; blockPct: number };
  rateLimit: { messages: number; windowMs: number };
  whatsapp: { phoneNumberId: string; businessAccountId: string; graphVersion: string };
}

export function getConfig(env: Env): SabiConfig {
  return {
    publicBaseUrl: env.PUBLIC_BASE_URL,
    solanaCluster: env.SOLANA_CLUSTER,
    defaultLanguage: env.DEFAULT_LANGUAGE,
    voiceReplies: String(env.VOICE_REPLIES).toLowerCase() === "true",
    priceGuard: {
      warnPct: num(env.PRICE_GUARD_WARN_PCT, 1.5),
      blockPct: num(env.PRICE_GUARD_BLOCK_PCT, 5),
    },
    rateLimit: {
      messages: num(env.RATE_LIMIT_MESSAGES, 20),
      windowMs: num(env.RATE_LIMIT_WINDOW_SEC, 300) * 1000,
    },
    whatsapp: {
      phoneNumberId: env.WHATSAPP_PHONE_NUMBER_ID,
      businessAccountId: env.WHATSAPP_BUSINESS_ACCOUNT_ID,
      graphVersion: env.WHATSAPP_GRAPH_VERSION,
    },
  };
}
