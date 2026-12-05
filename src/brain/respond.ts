// Answers one user message with the brain: loads the user's context (language, linked wallet,
// first contact) and history from D1, checks any Solana address in the message, runs language
// detection, then the main reply, and saves the detected language.
import type Anthropic from "@anthropic-ai/sdk";
import { createConnectLink } from "../actions/connect";
import { coinGeckoFromEnv, type CoinGeckoClient } from "../clients/coingecko";
import { heliusFromEnv, type AccountKind, type HeliusClient } from "../clients/helius";
import { trackEvent } from "../lib/events";
import { log } from "../lib/logger";
import { findSolanaAddresses } from "../lib/solana";
import { swapDepsFromEnv } from "../swap/env";
import type { SwapDeps } from "../swap/prepare";
import { runBrain, type BrainResult } from "./agent";
import { claudeFromEnv } from "./claude";
import { detectLanguage } from "./language";
import { loadHistory } from "./memory";
import type { Language } from "./prompt";

export interface RespondArgs {
  userId: string;
  text: string;
  /** The inbound message row being answered, left out of the history. */
  waMessageId: string | null;
  /** The text is a transcribed voice note. */
  voice?: boolean;
  /** The message was forwarded from another chat. */
  forwarded?: boolean;
  /** The web chat at /try (WhatsApp when left out). */
  channel?: "whatsapp" | "web";
}

export async function respond(
  env: Env,
  args: RespondArgs,
  deps: {
    claude?: Anthropic;
    cg?: CoinGeckoClient;
    helius?: HeliusClient | null;
    /** Swap deps; null turns swaps off (tests). */
    swap?: SwapDeps | null;
    now?: () => number;
  } = {},
): Promise<BrainResult & { language: Language | null }> {
  const claude = deps.claude ?? claudeFromEnv(env);
  const cg = deps.cg ?? coinGeckoFromEnv(env);
  const helius = deps.helius !== undefined ? deps.helius : heliusOrNull(env);
  const now = deps.now ?? Date.now;

  const [user, wallet, replied, history, addresses] = await Promise.all([
    env.DB.prepare("SELECT language FROM users WHERE id = ?")
      .bind(args.userId)
      .first<{ language: string | null }>(),
    // A wallet proven with a signature wins over a pasted one; then the newest.
    env.DB.prepare(
      "SELECT address FROM wallets WHERE user_id = ? ORDER BY verified DESC, created_at DESC LIMIT 1",
    )
      .bind(args.userId)
      .first<{ address: string }>(),
    env.DB.prepare("SELECT 1 AS yes FROM messages WHERE user_id = ? AND direction = 'out' LIMIT 1")
      .bind(args.userId)
      .first<{ yes: number }>(),
    loadHistory(env.DB, args.userId, args.waMessageId),
    classifyAddresses(helius, args.text),
  ]);
  const saved = asLanguage(user?.language) ?? asLanguage(env.DEFAULT_LANGUAGE);
  const detected = await detectLanguage(claude, args.text, userTexts(history));

  const result = await runBrain(
    {
      text: args.text,
      history,
      language: saved,
      messageLanguage: detected,
      walletLinked: !!wallet,
      linkedWallet: wallet?.address ?? null,
      addresses,
      firstContact: !replied && history.length === 0,
      ...(args.voice ? { voice: true } : {}),
      ...(args.forwarded ? { forwarded: true } : {}),
      ...(args.channel === "web" ? { channel: "web" as const } : {}),
      now: now(),
    },
    {
      claude,
      cg,
      helius,
      now,
      saveWallet: (address) => saveWallet(env.DB, args.userId, address, now()),
      createConnectLink: async () => {
        const { phoneLink, computerLink, expiresInMinutes } = await createConnectLink(
          env,
          args.userId,
          now(),
        );
        return { phoneLink, computerLink, expiresInMinutes };
      },
      swap:
        deps.swap === undefined ? swapDepsFromEnv(env, args.userId, now) : (deps.swap ?? undefined),
    },
  );

  if (detected && detected !== user?.language) {
    await env.DB.prepare("UPDATE users SET language = ? WHERE id = ?")
      .bind(detected, args.userId)
      .run()
      .catch(() => log.warn("language_save_failed"));
  }
  return { ...result, language: detected ?? saved };
}

/** Saves a pasted wallet as unverified (verified = 1 only comes from a Phantom signature). */
export async function saveWallet(
  db: D1Database,
  userId: string,
  address: string,
  now: number,
): Promise<"saved" | "already_saved"> {
  const res = await db
    .prepare(
      "INSERT OR IGNORE INTO wallets (id, user_id, address, verified, created_at) VALUES (?, ?, ?, 0, ?)",
    )
    .bind(crypto.randomUUID(), userId, address, now)
    .run();
  if (!res.meta.changes) return "already_saved";
  await trackEvent(db, "wallet_linked", { userId, props: { method: "paste" } });
  return "saved";
}

/** Up to 3 Solana addresses in the text, each checked onchain (wallet, token…). */
export async function classifyAddresses(
  helius: HeliusClient | null,
  text: string,
): Promise<{ address: string; kind: AccountKind | "unknown" }[]> {
  const found = findSolanaAddresses(text).slice(0, 3);
  return Promise.all(
    found.map(async (address) => ({
      address,
      kind: helius
        ? await helius.getAccountKind(address).catch(() => "unknown" as const)
        : ("unknown" as const),
    })),
  );
}

/** Helius is optional for replies: without its key, addresses just aren't checked. */
function heliusOrNull(env: Env): HeliusClient | null {
  try {
    return heliusFromEnv(env, undefined, { timeoutMs: 4_000, maxRetries: 0 });
  } catch {
    return null;
  }
}

/** The user's own earlier messages (context for language detection). */
export function userTexts(history: Anthropic.Beta.BetaMessageParam[]): string[] {
  return history
    .filter((m) => m.role === "user" && typeof m.content === "string")
    .map((m) => m.content as string);
}

export function asLanguage(v: unknown): Language | null {
  return v === "pcm" || v === "en" || v === "yo" ? v : null;
}
