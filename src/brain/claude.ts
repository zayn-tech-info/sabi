// Claude API client for the Worker. Models come from SABI_PLAN.md Section 5.1:
// the main brain runs on the latest Sonnet, small jobs (language detection, eval judging) on Haiku.
import Anthropic from "@anthropic-ai/sdk";
import { requireSecrets } from "../lib/config";

export const BRAIN_MODEL = "claude-sonnet-5-5";
export const FAST_MODEL = "claude-haiku-5-5";

/**
 * If a safety check declines a request, the API re-runs it on a fallback model chosen by the
 * refusal category (server-side fallbacks, beta). The final stop_reason is "refusal" only when
 * every model declined.
 */
export const FALLBACK_BETA = "server-side-fallback-2026-07-01";

export function claudeFromEnv(env: Env): Anthropic {
  const { ANTHROPIC_API_KEY } = requireSecrets(env, ["ANTHROPIC_API_KEY"]);
  // One SDK retry (it already backs off on 429/5xx); the agent keeps its own overall deadline.
  return new Anthropic({ apiKey: ANTHROPIC_API_KEY, maxRetries: 1, timeout: 30_000 });
}

/** All text blocks of a response, joined. */
export function textOf(content: Anthropic.Beta.BetaContentBlock[]): string {
  return content
    .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
    .map((b) => b.text)
    .join("\n")
    .trim();
}
