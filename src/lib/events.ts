// Simple analytics (users, messages, checks, swaps) for the demo and README.
// Never throws: a failed analytics write must not break a reply.
import { log, redact } from "./logger";

export async function trackEvent(
  db: D1Database,
  name: string,
  opts: { userId?: string; props?: Record<string, unknown> } = {},
): Promise<void> {
  try {
    await db
      .prepare(
        "INSERT INTO events (id, user_id, name, props_json, created_at) VALUES (?, ?, ?, ?, ?)",
      )
      .bind(
        crypto.randomUUID(),
        opts.userId ?? null,
        name,
        JSON.stringify(redact(opts.props ?? {})),
        Date.now(),
      )
      .run();
  } catch (err) {
    log.warn("event_track_failed", { name, error: err });
  }
}
