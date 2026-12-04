// F1 Connect wallet (SABI_PLAN.md Section 3.2, option A): a one-time link that opens the approve
// page inside Phantom, where the user signs a message to prove the wallet is theirs.
import type { Language } from "../brain/prompt";
import type { WhatsAppClient } from "../clients/whatsapp";
import { shortAddress } from "../lib/format";
import { notifyUser } from "./notify";
import { ACTION_TTL_MS, connectMessage, createAction, phantomBrowseLink, randomHex } from "./store";

export interface ConnectLink {
  /** Opens the page inside the Phantom app (phone). */
  phoneLink: string;
  /** The plain page, for a computer with the Phantom extension. */
  computerLink: string;
  expiresInMinutes: number;
}

/** Creates a connect action for the user and returns its links. */
export async function createConnectLink(
  env: Env,
  userId: string,
  now: number,
  opts: { silent?: boolean } = {},
): Promise<ConnectLink & { token: string }> {
  const user = await env.DB.prepare("SELECT wa_id FROM users WHERE id = ?")
    .bind(userId)
    .first<{ wa_id: string }>();
  const base = new URL(env.PUBLIC_BASE_URL);
  const expiresAt = now + ACTION_TTL_MS;
  const message = connectMessage({
    host: base.host,
    nonce: randomHex(16),
    phoneLast4: (user?.wa_id ?? "").slice(-4),
    expiresAt,
  });
  const { token } = await createAction(env.DB, {
    userId,
    kind: "connect",
    payload: { message, ...(opts.silent ? { silent: true } : {}) },
    now,
    ttlMs: ACTION_TTL_MS,
  });
  const page = new URL(`/a/${token}`, base).toString();
  return {
    token,
    phoneLink: phantomBrowseLink(page, base.origin),
    computerLink: page,
    expiresInMinutes: ACTION_TTL_MS / 60_000,
  };
}

const CONNECTED: Record<Language, (wallet: string) => string> = {
  pcm: (w) =>
    `Wallet connected ✅ (${w})\n\nNa your own wallet, you don prove am. Sabi fit only see wetin dey inside, e no fit move your money. Ask me "wetin my wallet worth?" anytime.`,
  en: (w) =>
    `Wallet connected ✅ (${w})\n\nYou proved this wallet is yours. Sabi can only see what's inside and can never move your money. Ask me "what is my wallet worth?" anytime.`,
  yo: (w) =>
    `Wallet yín ti so pọ̀ ✅ (${w})\n\nẸ ti fihàn pé tiyín ni. Sabi lè rí ohun tó wà nínú rẹ̀ nìkan, kò lè gbé owó yín. Ẹ bi mí "èló ni wallet mi tó?" nígbàkúgbà.`,
};

/** Tells the user on WhatsApp that the wallet is linked, and stores the message. Never throws. */
export async function notifyConnected(
  env: Env,
  userId: string,
  wallet: string,
  client?: WhatsAppClient,
): Promise<void> {
  await notifyUser(env, userId, (lang) => CONNECTED[lang](shortAddress(wallet)), client);
}
