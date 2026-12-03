// The approve page (/a/:token) and its API (/api/actions/:token/*), SABI_PLAN.md ISSUE-09.
// The page opens inside Phantom, the user signs, and the Worker checks the signature here.
// Tokens are secrets: never log them or the request path.
import type { Context } from "hono";
import { Hono } from "hono";
import approvePage from "../../web/approve.html";
import { notifyConnected } from "../actions/connect";
import { consumeAction, getAction, markOpened, type ActionLookup } from "../actions/store";
import { trackEvent } from "../lib/events";
import { shortAddress } from "../lib/format";
import { log } from "../lib/logger";
import { isValidSolanaAddress, verifyEd25519 } from "../lib/solana";

type Ctx = Context<{ Bindings: Env }>;

const PAGE_HEADERS: Record<string, string> = {
  "Cache-Control": "no-store",
  // The token is in the URL: never send it to another site.
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": [
    "default-src 'none'",
    "script-src 'unsafe-inline'",
    "style-src 'unsafe-inline'",
    "img-src 'self' data:",
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; "),
};

/** GET /a/:token — the approve page. The page itself loads the action through the API. */
export function servePage(c: Ctx): Response {
  return c.html(approvePage, 200, PAGE_HEADERS);
}

export const actionsApi = new Hono<{ Bindings: Env }>();

actionsApi.use("*", async (c, next) => {
  c.header("Cache-Control", "no-store");
  if (c.req.method === "POST") {
    // Only our own page may call the API (no CORS headers are sent either).
    const origin = c.req.header("Origin");
    if (origin && origin !== new URL(c.env.PUBLIC_BASE_URL).origin) {
      return c.json({ error: "forbidden" }, 403);
    }
  }
  await next();
});

const STATUS = { not_found: 404, expired: 410, used: 409 } as const;

function lookupError(c: Ctx, lookup: Exclude<ActionLookup, { ok: true }>): Response {
  return c.json({ error: lookup.error }, STATUS[lookup.error]);
}

/** GET /api/actions/:token — what the page shows (the message to sign). */
actionsApi.get("/:token", async (c) => {
  const lookup = await getAction(c.env.DB, c.req.param("token"), Date.now());
  if (!lookup.ok) return lookupError(c, lookup);
  const { action } = lookup;
  return c.json({
    kind: action.kind,
    status: action.status,
    message: typeof action.payload.message === "string" ? action.payload.message : null,
    expiresAt: action.expiresAt,
  });
});

/** POST /api/actions/:token/open — the user opened the page. */
actionsApi.post("/:token/open", async (c) => {
  const now = Date.now();
  const lookup = await getAction(c.env.DB, c.req.param("token"), now);
  if (!lookup.ok) return lookupError(c, lookup);
  await markOpened(c.env.DB, lookup.action.id, now);
  return c.json({ ok: true });
});

/** POST /api/actions/:token/verify-signature — { publicKey, signature (base64) }. */
actionsApi.post("/:token/verify-signature", async (c) => {
  const now = Date.now();
  const raw = await c.req.text();
  if (raw.length > 2048) return c.json({ error: "too_large" }, 413);
  let body: { publicKey?: unknown; signature?: unknown };
  try {
    body = JSON.parse(raw) as typeof body;
  } catch {
    return c.json({ error: "bad_request" }, 400);
  }

  const lookup = await getAction(c.env.DB, c.req.param("token"), now);
  if (!lookup.ok) return lookupError(c, lookup);
  const { action } = lookup;
  const message = action.payload.message;
  if (action.kind !== "connect" || typeof message !== "string") {
    return c.json({ error: "unsupported" }, 400);
  }

  const publicKey = typeof body.publicKey === "string" ? body.publicKey.trim() : "";
  const signature = typeof body.signature === "string" ? fromBase64(body.signature) : null;
  if (!isValidSolanaAddress(publicKey) || signature?.length !== 64) {
    return c.json({ error: "bad_request" }, 400);
  }
  if (!(await verifyEd25519(publicKey, message, signature))) {
    log.warn("action_bad_signature", { action: action.id });
    return c.json({ error: "bad_signature" }, 400);
  }
  const expected = action.payload.expectedWallet;
  if (typeof expected === "string" && expected !== publicKey) {
    return c.json({ error: "wrong_wallet" }, 403);
  }
  if (!(await consumeAction(c.env.DB, action.id, "signed", now))) {
    // Someone used it a moment ago, or it just expired.
    const again = await getAction(c.env.DB, c.req.param("token"), now);
    return again.ok ? c.json({ error: "used" }, 409) : lookupError(c, again);
  }

  // A signature proves the wallet: save it as verified (or upgrade a pasted one).
  await c.env.DB.prepare(
    `INSERT INTO wallets (id, user_id, address, verified, created_at) VALUES (?, ?, ?, 1, ?)
     ON CONFLICT (user_id, address) DO UPDATE SET verified = 1`,
  )
    .bind(crypto.randomUUID(), action.userId, publicKey, now)
    .run();
  await trackEvent(c.env.DB, "wallet_linked", {
    userId: action.userId,
    props: { method: "signature" },
  });
  log.info("action_signed", { action: action.id, kind: action.kind });

  if (action.payload.silent !== true) {
    await background(c, notifyConnected(c.env, action.userId, publicKey));
  }
  return c.json({ ok: true, wallet: shortAddress(publicKey) });
});

/** Runs work after the response when the runtime allows it (without one, e.g. in tests, waits). */
async function background(c: Ctx, work: Promise<void>): Promise<void> {
  try {
    c.executionCtx.waitUntil(work);
  } catch {
    await work;
  }
}

function fromBase64(s: string): Uint8Array | null {
  try {
    const bin = atob(s.trim());
    return Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
  } catch {
    return null;
  }
}
