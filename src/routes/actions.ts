// The approve page (/a/:token) and its API (/api/actions/:token/*), SABI_PLAN.md ISSUE-09.
// The page opens inside Phantom, the user signs, and the Worker checks the signature here.
// Tokens are secrets: never log them or the request path.
import type { Context } from "hono";
import { Hono } from "hono";
import approvePage from "../../web/approve.html";
import { notifyConnected } from "../actions/connect";
import { notifyUser } from "../actions/notify";
import {
  consumeAction,
  getAction,
  markOpened,
  setActionResult,
  updateActionPayload,
  type ActionLookup,
  type ActionRow,
} from "../actions/store";
import { trackEvent } from "../lib/events";
import { shortAddress } from "../lib/format";
import { log } from "../lib/logger";
import { isValidSolanaAddress, verifyEd25519 } from "../lib/solana";
import { fromBase64 } from "../lib/solanaTx";
import { execDepsFromEnv } from "../swap/env";
import {
  buildSwap,
  confirmSentSwap,
  explorerUrl,
  readSentSignature,
  readSignature,
  sendSwap,
  signedTransaction,
  swapResultText,
  type SendResult,
} from "../swap/execute";
import type { SwapPayload } from "../swap/prepare";

type Ctx = Context<{ Bindings: Env }>;

export const PAGE_HEADERS: Record<string, string> = {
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
    "font-src 'self'",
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
  if (action.kind === "swap") {
    const p = action.payload as unknown as SwapPayload;
    return c.json({
      kind: action.kind,
      status: action.status,
      mode: p.mode,
      summary: p.summary,
      expiresAt: action.expiresAt,
    });
  }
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

// ---------- Swaps (SABI_PLAN.md Section 3.5) ----------

const BUILD_STATUS = {
  mode_changed: 409,
  price_blocked: 409,
  not_enough: 409,
  no_quote: 502,
  build_failed: 502,
} as const;

/** Reads the JSON body, the swap action and checks the wallet. A Response means "stop here". */
async function swapRequest(
  c: Ctx,
  now: number,
  maxBytes: number,
): Promise<Response | { action: ActionRow; payload: SwapPayload; body: Record<string, unknown> }> {
  const raw = await c.req.text();
  if (raw.length > maxBytes) return c.json({ error: "too_large" }, 413);
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return c.json({ error: "bad_request" }, 400);
  }
  const lookup = await getAction(c.env.DB, c.req.param("token") ?? "", now);
  if (!lookup.ok) return lookupError(c, lookup);
  const { action } = lookup;
  if (action.kind !== "swap") return c.json({ error: "unsupported" }, 400);
  const payload = action.payload as unknown as SwapPayload;
  const publicKey = typeof body.publicKey === "string" ? body.publicKey.trim() : "";
  if (!isValidSolanaAddress(publicKey)) return c.json({ error: "bad_request" }, 400);
  // Only the wallet the link was made for can approve it.
  if (publicKey !== payload.wallet) return c.json({ error: "wrong_wallet" }, 403);
  return { action, payload, body };
}

/** POST /api/actions/:token/build — { publicKey } → a fresh transaction message to sign (base58). */
actionsApi.post("/:token/build", async (c) => {
  const now = Date.now();
  const req = await swapRequest(c, now, 1024);
  if (req instanceof Response) return req;
  const res = await buildSwap(execDepsFromEnv(c.env), req.payload);
  if (!res.ok) {
    log.warn("swap_build_refused", { action: req.action.id, error: res.error });
    return c.json({ error: res.error }, BUILD_STATUS[res.error]);
  }
  const saved = await updateActionPayload(
    c.env.DB,
    req.action.id,
    res.payload as unknown as Record<string, unknown>,
    now,
  );
  if (!saved) return c.json({ error: "used" }, 409);
  return c.json({
    message: res.message,
    /** The whole unsigned transaction (base64), for wallets that sign transaction bytes. */
    transaction: res.payload.built?.transaction ?? null,
    mode: req.payload.mode,
    priceCheck: res.priceCheck,
    getAbout: res.getAbout,
  });
});

/**
 * POST /api/actions/:token/submit — from the approve page, one of:
 *   { publicKey, sentSignature }  practice: Phantom signed and sent it; Sabi checks what landed.
 *   { publicKey, signature | signedTransaction }  Phantom only signed; Sabi checks the signature
 *     over the exact message it built, then sends it.
 * Either way the link is used up first, so one link can never move coins twice.
 */
actionsApi.post("/:token/submit", async (c) => {
  const now = Date.now();
  const req = await swapRequest(c, now, 8192);
  if (req instanceof Response) return req;
  const { action, payload, body } = req;
  const deps = execDepsFromEnv(c.env);
  if (!payload.built) return c.json({ error: "not_built" }, 409);
  if (payload.mode !== deps.mode) return c.json({ error: "mode_changed" }, 409);

  if (body.sentSignature !== undefined) {
    // Live swaps go through Jupiter's /execute (its transactions are built for that), so only
    // the practice transaction may be sent by the wallet itself.
    if (payload.mode !== "practice") return c.json({ error: "unsupported" }, 400);
    const sent = readSentSignature(body);
    if (!sent) return c.json({ error: "bad_request" }, 400);
    if (!(await consumeAction(c.env.DB, action.id, "signed", now))) {
      const again = await getAction(c.env.DB, c.req.param("token"), now);
      return again.ok ? c.json({ error: "used" }, 409) : lookupError(c, again);
    }
    // Remember the transaction straight away, in case the checks below are cut short.
    await setActionResult(c.env.DB, action.id, "submitted", sent, now);
    let result: SendResult;
    try {
      result = await confirmSentSwap(deps, payload, sent);
    } catch (err) {
      log.warn("swap_confirm_failed", {
        action: action.id,
        error: err instanceof Error ? err.message : "unknown",
      });
      // It was sent; we just couldn't check it. Never call that a failure.
      result = { status: "timeout", signature: sent, outRaw: null };
    }
    return finishSwap(c, action, payload, result, "wallet");
  }

  const signature = readSignature(payload, body);
  if (!signature) return c.json({ error: "bad_request" }, 400);
  const signed = await signedTransaction(payload, signature);
  if (!signed) {
    log.warn("action_bad_signature", { action: action.id });
    return c.json({ error: "bad_signature" }, 400);
  }
  if (!(await consumeAction(c.env.DB, action.id, "signed", now))) {
    const again = await getAction(c.env.DB, c.req.param("token"), now);
    return again.ok ? c.json({ error: "used" }, 409) : lookupError(c, again);
  }

  let result: SendResult;
  try {
    result = await sendSwap(deps, payload, signed);
  } catch (err) {
    log.warn("swap_send_failed", {
      action: action.id,
      error: err instanceof Error ? err.message : "unknown",
    });
    result = { status: "failed", signature: null, outRaw: null };
  }
  return finishSwap(c, action, payload, result, "sabi");
});

/** Saves the result, counts it, messages the user on WhatsApp and answers the page. */
async function finishSwap(
  c: Ctx,
  action: ActionRow,
  payload: SwapPayload,
  result: SendResult,
  sentBy: "wallet" | "sabi",
): Promise<Response> {
  await setActionResult(
    c.env.DB,
    action.id,
    result.status === "timeout" ? "submitted" : result.status,
    result.signature,
    Date.now(),
  );
  await trackEvent(c.env.DB, result.status === "failed" ? "swap_failed" : "swap_done", {
    userId: action.userId,
    props: {
      mode: payload.mode,
      status: result.status,
      from: payload.from.symbol,
      to: payload.to.symbol,
      sentBy,
    },
  });
  log.info("swap_submitted", {
    action: action.id,
    mode: payload.mode,
    status: result.status,
    sentBy,
  });
  await background(
    c,
    notifyUser(c.env, action.userId, (lang) => swapResultText(payload, result, lang)),
  );
  return c.json(
    {
      ok: result.status !== "failed",
      status: result.status,
      mode: payload.mode,
      explorerUrl: result.signature ? explorerUrl(result.signature, payload.mode) : null,
    },
    result.status === "failed" ? 502 : 200,
  );
}

/**
 * POST /api/actions/:token/client-log — the page reports a Phantom error (step, error name/code,
 * message, shape of an odd answer) so a failed approval can be understood. Nothing is stored.
 */
actionsApi.post("/:token/client-log", async (c) => {
  const raw = await c.req.text();
  if (raw.length > 1024) return c.json({ error: "too_large" }, 413);
  const lookup = await getAction(c.env.DB, c.req.param("token"), Date.now());
  if (!lookup.ok) return lookupError(c, lookup);
  let body: Record<string, unknown> = {};
  try {
    body = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return c.json({ error: "bad_request" }, 400);
  }
  const field = (k: string) =>
    typeof body[k] === "string"
      ? (body[k] as string)
          .replace(/[^\x20-\x7e]/g, "?")
          // Never log a link token (e.g. inside a page URL in an error message).
          .replace(/[A-Za-z0-9_-]{40,}/g, "[redacted]")
          .slice(0, 200)
      : "";
  log.warn("approve_page_error", {
    action: lookup.action.id,
    kind: lookup.action.kind,
    stage: field("stage"),
    name: field("name"),
    code: field("code"),
    message: field("message"),
    shape: field("shape"),
    wallet: field("wallet"),
  });
  return c.json({ ok: true });
});

/** Runs work after the response when the runtime allows it (without one, e.g. in tests, waits). */
async function background(c: Ctx, work: Promise<void>): Promise<void> {
  try {
    c.executionCtx.waitUntil(work);
  } catch {
    await work;
  }
}
