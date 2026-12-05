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

/** Parses a number setting. Missing, blank ("  ") or non-numeric values use the fallback. */
function num(value: string | undefined, fallback: number): number {
  const v = value?.trim();
  if (!v) return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/** Like num(), but values below `min` also use the fallback (e.g. a limit of 0 would block everyone). */
function atLeast(value: string | undefined, min: number, fallback: number): number {
  const n = num(value, fallback);
  return n >= min ? n : fallback;
}

export interface SabiConfig {
  publicBaseUrl: string;
  solanaCluster: string;
  defaultLanguage: string;
  voiceReplies: boolean;
  priceGuard: { warnPct: number; blockPct: number };
  rateLimit: { messages: number; windowMs: number };
  /** Claude tokens (input + output) per user per UTC day. */
  dailyTokenCap: number;
  whatsapp: { phoneNumberId: string; businessAccountId: string; graphVersion: string };
}

export function getConfig(env: Env): SabiConfig {
  return {
    publicBaseUrl: env.PUBLIC_BASE_URL,
    solanaCluster: env.SOLANA_CLUSTER,
    defaultLanguage: env.DEFAULT_LANGUAGE,
    voiceReplies: String(env.VOICE_REPLIES).toLowerCase() === "true",
    priceGuard: {
      warnPct: atLeast(env.PRICE_GUARD_WARN_PCT, Number.MIN_VALUE, 1.5),
      blockPct: atLeast(env.PRICE_GUARD_BLOCK_PCT, Number.MIN_VALUE, 5),
    },
    rateLimit: {
      messages: atLeast(env.RATE_LIMIT_MESSAGES, 1, 20),
      windowMs: atLeast(env.RATE_LIMIT_WINDOW_SEC, 1, 300) * 1000,
    },
    dailyTokenCap: atLeast(env.DAILY_TOKEN_CAP, 1000, 200_000),
    whatsapp: {
      phoneNumberId: env.WHATSAPP_PHONE_NUMBER_ID,
      businessAccountId: env.WHATSAPP_BUSINESS_ACCOUNT_ID,
      graphVersion: env.WHATSAPP_GRAPH_VERSION,
    },
  };
}
