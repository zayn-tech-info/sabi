// Answers one user message with the brain: loads the user's context and history from D1, runs
// language detection next to the main reply, and saves the detected language.
import type Anthropic from "@anthropic-ai/sdk";
import { coinGeckoFromEnv, type CoinGeckoClient } from "../clients/coingecko";
import { log } from "../lib/logger";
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
}

export async function respond(
  env: Env,
  args: RespondArgs,
  deps: { claude?: Anthropic; cg?: CoinGeckoClient; now?: () => number } = {},
): Promise<BrainResult & { language: Language | null }> {
  const claude = deps.claude ?? claudeFromEnv(env);
  const cg = deps.cg ?? coinGeckoFromEnv(env);
  const now = deps.now ?? Date.now;

  const [user, wallet, history] = await Promise.all([
    env.DB.prepare("SELECT language FROM users WHERE id = ?")
      .bind(args.userId)
      .first<{ language: string | null }>(),
    env.DB.prepare("SELECT 1 AS yes FROM wallets WHERE user_id = ? LIMIT 1")
      .bind(args.userId)
      .first<{ yes: number }>(),
    loadHistory(env.DB, args.userId, args.waMessageId),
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
      now: now(),
    },
    { claude, cg, now },
  );

  if (detected && detected !== user?.language) {
    await env.DB.prepare("UPDATE users SET language = ? WHERE id = ?")
      .bind(detected, args.userId)
      .run()
      .catch(() => log.warn("language_save_failed"));
  }
  return { ...result, language: detected ?? saved };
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
