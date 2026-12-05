// One-time action links (SABI_PLAN.md Sections 4.2 and 5.7): connect a wallet now, swaps later.
// The link carries a random token; only its SHA-256 hash is stored. A link works once, for 10
// minutes, for one user, and only does what Sabi showed them (the payload is fixed at creation).

export type ActionKind = "connect" | "swap" | "send";
export type ActionStatus =
  "pending" | "opened" | "signed" | "submitted" | "confirmed" | "failed" | "expired";

export const ACTION_TTL_MS = 10 * 60_000;

export interface ActionRow {
  id: string;
  userId: string;
  kind: ActionKind;
  payload: Record<string, unknown>;
  status: ActionStatus;
  expiresAt: number;
}

export type ActionLookup =
  { ok: true; action: ActionRow } | { ok: false; error: "not_found" | "expired" | "used" };

/** Statuses where the link can still be used. */
const USABLE: ActionStatus[] = ["pending", "opened"];

/** Creates a link token for a user. Returns the token (only its hash is saved). */
export async function createAction(
  db: D1Database,
  opts: {
    userId: string;
    kind: ActionKind;
    payload: Record<string, unknown>;
    now: number;
    ttlMs?: number;
  },
): Promise<{ token: string; id: string; expiresAt: number }> {
  const token = base64Url(crypto.getRandomValues(new Uint8Array(32)));
  const id = crypto.randomUUID();
  const expiresAt = opts.now + (opts.ttlMs ?? ACTION_TTL_MS);
  await db
    .prepare(
      `INSERT INTO actions (id, token_hash, user_id, kind, payload_json, status, expires_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
    )
    .bind(
      id,
      await hashToken(token),
      opts.userId,
      opts.kind,
      JSON.stringify(opts.payload),
      expiresAt,
      opts.now,
      opts.now,
    )
    .run();
  return { token, id, expiresAt };
}

/** Finds the action for a token, and says why it can't be used if so. */
export async function getAction(db: D1Database, token: string, now: number): Promise<ActionLookup> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return { ok: false, error: "not_found" };
  const row = await db
    .prepare(
      "SELECT id, user_id, kind, payload_json, status, expires_at FROM actions WHERE token_hash = ?",
    )
    .bind(await hashToken(token))
    .first<{
      id: string;
      user_id: string;
      kind: ActionKind;
      payload_json: string;
      status: ActionStatus;
      expires_at: number;
    }>();
  if (!row) return { ok: false, error: "not_found" };
  if (!USABLE.includes(row.status)) {
    return { ok: false, error: row.status === "expired" ? "expired" : "used" };
  }
  if (row.expires_at <= now) return { ok: false, error: "expired" };
  return {
    ok: true,
    action: {
      id: row.id,
      userId: row.user_id,
      kind: row.kind,
      payload: JSON.parse(row.payload_json) as Record<string, unknown>,
      status: row.status,
      expiresAt: row.expires_at,
    },
  };
}

/** pending → opened (the user opened the page). Safe to call twice. */
export async function markOpened(db: D1Database, id: string, now: number): Promise<void> {
  await db
    .prepare(
      "UPDATE actions SET status = 'opened', updated_at = ? WHERE id = ? AND status = 'pending'",
    )
    .bind(now, id)
    .run();
}

/**
 * Uses the link up: moves it from pending/opened to `status` in one statement. Returns false if
 * it was already used or has expired, so two requests at the same time can't both succeed.
 */
export async function consumeAction(
  db: D1Database,
  id: string,
  status: ActionStatus,
  now: number,
): Promise<boolean> {
  const res = await db
    .prepare(
      `UPDATE actions SET status = ?, updated_at = ?
       WHERE id = ? AND status IN ('pending', 'opened') AND expires_at > ?`,
    )
    .bind(status, now, id, now)
    .run();
  return res.meta.changes === 1;
}

/** The exact text the user signs in Phantom to prove the wallet is theirs. */
export function connectMessage(opts: {
  host: string;
  nonce: string;
  phoneLast4: string;
  expiresAt: number;
}): string {
  return [
    "Sabi wallet link",
    "",
    opts.phoneLast4
      ? `Sign to link this wallet to your Sabi WhatsApp (…${opts.phoneLast4}).`
      : "Sign to link this wallet to your Sabi web chat.",
    "This is free and does not move any money.",
    "",
    `Site: ${opts.host}`,
    `Nonce: ${opts.nonce}`,
    `Expires: ${new Date(opts.expiresAt).toISOString()}`,
  ].join("\n");
}

/** Phantom's universal "browse" link: opens our page inside Phantom's in-app browser. */
export function phantomBrowseLink(pageUrl: string, origin: string): string {
  return `https://phantom.com/ul/browse/${encodeURIComponent(pageUrl)}?ref=${encodeURIComponent(origin)}`;
}

export async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function randomHex(bytes: number): string {
  return [...crypto.getRandomValues(new Uint8Array(bytes))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function base64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

/** Saves a new payload while the link is still usable (e.g. the swap transaction from /build). */
export async function updateActionPayload(
  db: D1Database,
  id: string,
  payload: Record<string, unknown>,
  now: number,
): Promise<boolean> {
  const res = await db
    .prepare(
      `UPDATE actions SET payload_json = ?, updated_at = ?
       WHERE id = ? AND status IN ('pending', 'opened') AND expires_at > ?`,
    )
    .bind(JSON.stringify(payload), now, id, now)
    .run();
  return res.meta.changes === 1;
}

/** Records what happened after a used link: submitted / confirmed / failed, and the transaction. */
export async function setActionResult(
  db: D1Database,
  id: string,
  status: "submitted" | "confirmed" | "failed",
  txSignature: string | null,
  now: number,
): Promise<void> {
  await db
    .prepare(
      "UPDATE actions SET status = ?, tx_signature = COALESCE(?, tx_signature), updated_at = ? WHERE id = ?",
    )
    .bind(status, txSignature, now, id)
    .run();
}
