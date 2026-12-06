// Saving, listing and deleting a user's price alerts.
import { trackEvent } from "../lib/events";
import { directionFor, targetProblem, type AlertDirection, type TargetProblem } from "./crossing";

export const MAX_ACTIVE_ALERTS = 5;
export const ALERT_LIFETIME_MS = 30 * 86_400_000;

export interface AlertToken {
  /** "cg:<coingecko id>" or "sol:<mint>". */
  tokenRef: string;
  name: string;
  symbol: string;
  priceNgn: number;
}

export interface SavedAlert {
  id: string;
  tokenRef: string;
  name: string;
  symbol: string;
  direction: AlertDirection;
  targetNgn: number;
  expiresAt: number;
}

export type CreateResult =
  | { status: "created" | "already_set"; alert: SavedAlert; active: number }
  | { status: "too_many"; active: number }
  | { status: TargetProblem };

export async function createAlert(
  db: D1Database,
  userId: string,
  token: AlertToken,
  targetNgn: number,
  now: number,
): Promise<CreateResult> {
  const problem = targetProblem(targetNgn, token.priceNgn);
  if (problem) return { status: problem };
  const active = await listAlerts(db, userId, now);
  const same = active.find(
    (a) => a.tokenRef === token.tokenRef && Math.abs(a.targetNgn - targetNgn) < 1e-9,
  );
  if (same) return { status: "already_set", alert: same, active: active.length };
  if (active.length >= MAX_ACTIVE_ALERTS) return { status: "too_many", active: active.length };

  const alert: SavedAlert = {
    id: crypto.randomUUID(),
    tokenRef: token.tokenRef,
    name: token.name,
    symbol: token.symbol,
    direction: directionFor(targetNgn, token.priceNgn),
    targetNgn,
    expiresAt: now + ALERT_LIFETIME_MS,
  };
  await db
    .prepare(
      `INSERT INTO alerts (id, user_id, token_ref, token_name, symbol, direction, target_ngn,
         created_price_ngn, active, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    )
    .bind(
      alert.id,
      userId,
      alert.tokenRef,
      alert.name,
      alert.symbol,
      alert.direction,
      targetNgn,
      token.priceNgn,
      alert.expiresAt,
      now,
    )
    .run();
  await trackEvent(db, "alert_created", {
    userId,
    props: { symbol: alert.symbol, direction: alert.direction },
  });
  return { status: "created", alert, active: active.length + 1 };
}

/** The user's active alerts, oldest first (the order the user sees them numbered in). */
export async function listAlerts(
  db: D1Database,
  userId: string,
  now: number,
): Promise<SavedAlert[]> {
  const { results } = await db
    .prepare(
      `SELECT id, token_ref, token_name, symbol, direction, target_ngn, expires_at FROM alerts
       WHERE user_id = ? AND active = 1 AND (expires_at IS NULL OR expires_at > ?)
       ORDER BY created_at, rowid`,
    )
    .bind(userId, now)
    .all<{
      id: string;
      token_ref: string;
      token_name: string | null;
      symbol: string | null;
      direction: AlertDirection;
      target_ngn: number;
      expires_at: number | null;
    }>();
  return results.map((r) => ({
    id: r.id,
    tokenRef: r.token_ref,
    name: r.token_name ?? r.symbol ?? r.token_ref,
    symbol: r.symbol ?? r.token_name ?? "",
    direction: r.direction,
    targetNgn: r.target_ngn,
    expiresAt: r.expires_at ?? 0,
  }));
}

/** Turns off alert number `n` (1 = the first in listAlerts). */
export async function deleteAlert(
  db: D1Database,
  userId: string,
  n: number,
  now: number,
): Promise<{ status: "deleted"; alert: SavedAlert; left: number } | { status: "not_found" }> {
  const active = await listAlerts(db, userId, now);
  const alert = Number.isInteger(n) ? active[n - 1] : undefined;
  if (!alert) return { status: "not_found" };
  await db
    .prepare("UPDATE alerts SET active = 0 WHERE id = ? AND user_id = ?")
    .bind(alert.id, userId)
    .run();
  return { status: "deleted", alert, left: active.length - 1 };
}
