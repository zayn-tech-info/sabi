// Simple fixed-window rate limit stored in D1 (one row per key).
// Example: checkRateLimit(db, "user:123", 20, 5 * 60_000) → 20 messages per 5 minutes.

export interface RateLimitResult {
  allowed: boolean;
  count: number;
  /** How long until the window resets (ms). */
  retryAfterMs: number;
  /** True only for the first message over the limit, so we warn the user once, not every time. */
  justExceeded: boolean;
}

export async function checkRateLimit(
  db: D1Database,
  key: string,
  limit: number,
  windowMs: number,
  now = Date.now(),
): Promise<RateLimitResult> {
  const row = await db
    .prepare(
      `INSERT INTO rate_limits (key, window_start, count) VALUES (?1, ?2, 1)
       ON CONFLICT(key) DO UPDATE SET
         count = CASE WHEN rate_limits.window_start <= ?2 - ?3 THEN 1 ELSE rate_limits.count + 1 END,
         window_start = CASE WHEN rate_limits.window_start <= ?2 - ?3 THEN ?2 ELSE rate_limits.window_start END
       RETURNING count, window_start`,
    )
    .bind(key, now, windowMs)
    .first<{ count: number; window_start: number }>();
  const count = row?.count ?? 1;
  const windowStart = row?.window_start ?? now;
  return {
    allowed: count <= limit,
    count,
    retryAfterMs: Math.max(0, windowStart + windowMs - now),
    justExceeded: count === limit + 1,
  };
}
