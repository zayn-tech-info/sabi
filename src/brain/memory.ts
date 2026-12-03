// Conversation memory: the user's last messages (in and out) from D1, as Claude chat history.
import type Anthropic from "@anthropic-ai/sdk";

/** About 10 turns (a turn = the user's message + Sabi's reply). */
export const HISTORY_MESSAGES = 20;
const MAX_CHARS = 1500;

export async function loadHistory(
  db: D1Database,
  userId: string,
  /** The message being answered now (already stored by the webhook). */
  currentWaMessageId: string | null,
  limit = HISTORY_MESSAGES,
): Promise<Anthropic.Beta.BetaMessageParam[]> {
  const { results } = await db
    .prepare(
      `SELECT direction, text FROM messages
       WHERE user_id = ? AND text IS NOT NULL AND text != ''
         AND (wa_message_id IS NULL OR wa_message_id != ?)
       ORDER BY created_at DESC, rowid DESC LIMIT ?`,
    )
    .bind(userId, currentWaMessageId ?? "", limit)
    .all<{ direction: string; text: string }>();

  const history = results.reverse().map((r) => ({
    role: r.direction === "out" ? ("assistant" as const) : ("user" as const),
    content: r.text.length > MAX_CHARS ? `${r.text.slice(0, MAX_CHARS)}…` : r.text,
  }));
  // Claude's history must start with the user.
  while (history[0]?.role === "assistant") history.shift();
  return history;
}
