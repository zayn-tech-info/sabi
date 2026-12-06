// Sabi's brain: one Claude conversation turn with tools (SABI_PLAN.md ISSUE-07).
// Claude may call tools for up to MAX_TOOL_ROUNDS rounds; then it must answer with what it has.
// Any failure returns a short fallback message in the user's language instead of throwing.
import Anthropic from "@anthropic-ai/sdk";
import type { CoinGeckoClient, Source } from "../clients/coingecko";
import type { HeliusClient } from "../clients/helius";
import { attributeIfUsed } from "../lib/attribution";
import { log } from "../lib/logger";
import { BRAIN_MODEL, FALLBACK_BETA, textOf } from "./claude";
import {
  FALLBACK_REPLY,
  REFUSAL_REPLY,
  SYSTEM_PROMPT,
  contextNote,
  type Language,
  type UserContext,
} from "./prompt";
import { TOOLS, runTool, toolResultJson, type ToolContext, type ToolResult } from "./tools";

export const MAX_TOOL_ROUNDS = 4;
/** Whole turn, all Claude calls and tools included. */
export const TURN_DEADLINE_MS = 55_000;
/** WhatsApp text messages are limited to 4096 characters. */
const MAX_REPLY_CHARS = 3900;

export interface BrainInput extends UserContext {
  text: string;
  history: Anthropic.Beta.BetaMessageParam[];
}

export interface ToolCallLog {
  name: string;
  input: unknown;
  ok: boolean;
  /** Exactly what Claude saw. */
  output: string;
}

/** Claude tokens used. `input` = new input + cache writes (cache reads are cheap, not counted). */
export interface TokenUsage {
  input: number;
  output: number;
  calls: number;
}

export function addUsage(total: TokenUsage, u: Anthropic.Beta.BetaUsage | undefined): void {
  if (!u) return;
  total.input += (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
  total.output += u.output_tokens ?? 0;
  total.calls += 1;
}

export interface BrainResult {
  text: string;
  /** "capped": the user used up today's token budget, Claude wasn't called (respond()). */
  outcome: "answered" | "fallback" | "refusal" | "capped";
  toolCalls: ToolCallLog[];
  sources: Source[];
  rounds: number;
  usage: TokenUsage;
}

export interface BrainDeps {
  claude: Anthropic;
  cg: CoinGeckoClient;
  helius?: HeliusClient | null;
  /** Saves a wallet the user confirmed (save_wallet tool). */
  saveWallet?: ToolContext["saveWallet"];
  /** Makes a connect-wallet link (create_connect_link tool). */
  createConnectLink?: ToolContext["createConnectLink"];
  /** Swap settings and link maker (prepare_swap tool). */
  swap?: ToolContext["swap"];
  /** The user's price alerts (create_alert, list_alerts, delete_alert). */
  alerts?: ToolContext["alerts"];
  now?: () => number;
}

export async function runBrain(input: BrainInput, deps: BrainDeps): Promise<BrainResult> {
  const now = deps.now ?? Date.now;
  const lang: Language = input.messageLanguage ?? input.language ?? "pcm";
  const started = now();
  const toolCalls: ToolCallLog[] = [];
  const sources: Source[] = [];
  const usage: TokenUsage = { input: 0, output: 0, calls: 0 };
  const messages: Anthropic.Beta.BetaMessageParam[] = [
    ...input.history,
    { role: "user", content: input.text },
  ];
  const toolCtx: ToolContext = {
    cg: deps.cg,
    helius: deps.helius ?? null,
    linkedWallet: input.linkedWallet ?? null,
    saveWallet: deps.saveWallet,
    createConnectLink: deps.createConnectLink,
    swap: deps.swap,
    alerts: deps.alerts,
  };
  const fail = (rounds: number): BrainResult => ({
    text: FALLBACK_REPLY[lang],
    outcome: "fallback",
    toolCalls,
    sources,
    rounds,
    usage,
  });

  for (let round = 0; ; round++) {
    const remaining = TURN_DEADLINE_MS - (now() - started);
    if (remaining < 3_000) {
      log.warn("brain_deadline", { round });
      return fail(round);
    }
    // After the last tool round Claude has to answer with what it already has.
    const toolsAllowed = round < MAX_TOOL_ROUNDS;

    let res: Anthropic.Beta.BetaMessage;
    try {
      res = await deps.claude.beta.messages.create(
        {
          model: BRAIN_MODEL,
          max_tokens: 8192,
          betas: [FALLBACK_BETA],
          fallbacks: "default",
          // Chat replies: low effort keeps them quick (target < 8 s).
          output_config: { effort: "low" },
          system: [
            { type: "text", text: SYSTEM_PROMPT, cache_control: { type: "ephemeral" } },
            { type: "text", text: contextNote(input) },
          ],
          tools: TOOLS,
          tool_choice: { type: toolsAllowed ? "auto" : "none" },
          messages,
        },
        { timeout: Math.min(30_000, remaining) },
      );
    } catch (err) {
      log.error("brain_api_error", {
        round,
        status: err instanceof Anthropic.APIError ? err.status : undefined,
        error: err instanceof Error ? err.name : "unknown",
      });
      return fail(round);
    }

    addUsage(usage, res.usage);
    log.info("brain_call", {
      round,
      model: res.model,
      stop: res.stop_reason,
      inTokens: res.usage.input_tokens,
      cacheRead: res.usage.cache_read_input_tokens,
      outTokens: res.usage.output_tokens,
    });

    if (res.stop_reason === "refusal") {
      log.warn("brain_refusal", { category: res.stop_details?.category ?? null });
      return {
        text: REFUSAL_REPLY[lang],
        outcome: "refusal",
        toolCalls,
        sources,
        rounds: round + 1,
        usage,
      };
    }

    const uses = res.content.filter(
      (b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use",
    );
    if (res.stop_reason !== "tool_use" || uses.length === 0 || !toolsAllowed) {
      const text = textOf(res.content);
      if (!text) return fail(round + 1);
      return {
        text: attributeIfUsed(clip(text), sources),
        outcome: "answered",
        toolCalls,
        sources,
        rounds: round + 1,
        usage,
      };
    }

    // Keep the whole assistant turn (thinking blocks included) and answer every tool call at once.
    messages.push({ role: "assistant", content: res.content });
    const results = await Promise.all(
      uses.map(async (u): Promise<[Anthropic.Beta.BetaToolUseBlock, ToolResult]> => [
        u,
        await runTool(u.name, u.input, toolCtx),
      ]),
    );
    const blocks: Anthropic.Beta.BetaToolResultBlockParam[] = results.map(([u, r]) => {
      const output = toolResultJson(r);
      toolCalls.push({ name: u.name, input: u.input, ok: r.ok, output });
      sources.push(...r.sources);
      return {
        type: "tool_result",
        tool_use_id: u.id,
        content: output,
        ...(r.ok ? {} : { is_error: true }),
      };
    });
    messages.push({ role: "user", content: blocks });
  }
}

function clip(text: string): string {
  return text.length > MAX_REPLY_CHARS ? `${text.slice(0, MAX_REPLY_CHARS).trimEnd()}…` : text;
}
