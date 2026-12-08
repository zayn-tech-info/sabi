// The web chat at /try (SABI_PLAN.md ISSUE-13): judges can try Sabi in a browser, same brain and
// tools as WhatsApp. Each browser keeps a random session id (only its SHA-256 is stored) that
// maps to a web user (users.wa_id = NULL). Limits per IP, per user and per day keep it cheap.
// Session ids are secrets: they travel only in POST bodies, never in URLs or logs.
import type { Context } from "hono";
import { Hono } from "hono";
import tryPage from "../../web/try.html";
import { hashToken, randomHex } from "../actions/store";
import { FALLBACK_REPLY, type Language } from "../brain/prompt";
import { asLanguage, respond, type RespondArgs } from "../brain/respond";
import { getConfig } from "../lib/config";
import { trackEvent } from "../lib/events";
import { log } from "../lib/logger";
import { checkRateLimit } from "../lib/rateLimit";
import { busyReply, secretWarning, slowDownReply } from "../lib/replies";
import { containsSecret, redactSecrets } from "../lib/secrets";
import { DELETE_REQUESTED_EVENT, handleDeleteCommand } from "../privacy/deleteData";
import { withTelegram } from "./pages";
import { PAGE_HEADERS } from "./actions";

type Ctx = Context<{ Bindings: Env }>;

export const WEB_CHAT = {
  maxText: 1000,
  /** Messages per IP address per window. */
  ipLimit: 15,
  ipWindowMs: 5 * 60_000,
  /** All web chat messages per day (Claude costs). */
  dailyLimit: 500,
  history: 20,
};

/** The Pidgin version (the page's default language). */
export const BUSY_REPLY = busyReply("pcm");

type Answer = (env: Env, args: RespondArgs) => Promise<{ text: string; language: string | null }>;

/** GET /try — the chat page. */
export function serveTryPage(c: Ctx): Response {
  return c.html(withTelegram(tryPage, c.env), 200, PAGE_HEADERS);
}

/** The chat API. `answer` and the limits are swappable for tests. */
export function chatApi(
  answer: Answer = respond,
  web: typeof WEB_CHAT = WEB_CHAT,
): Hono<{ Bindings: Env }> {
  const api = new Hono<{ Bindings: Env }>();

  api.use("*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    // Only our own page may call the API (no CORS headers are sent either).
    const origin = c.req.header("Origin");
    if (origin && origin !== new URL(c.env.PUBLIC_BASE_URL).origin) {
      return c.json({ error: "forbidden" }, 403);
    }
    await next();
  });

  /**
   * POST /api/chat — { sessionId?, text, lang? } → { sessionId, reply, language } (or
   * { reply, deleted: true } after "YES DELETE"). `lang` is the
   * page's language button, used for fixed replies until Sabi knows the user's own language.
   */
  api.post("/", async (c) => {
    const now = Date.now();
    const body = await readBody(c);
    if (body instanceof Response) return body;
    const text = typeof body.text === "string" ? body.text.trim() : "";
    if (!text || text.length > web.maxText) return c.json({ error: "bad_text" }, 400);
    const pageLang: Language = asLanguage(body.lang) ?? "pcm";

    // Per IP first, so one visitor can't create many users. The IP is hashed before storing.
    const ip = c.req.header("CF-Connecting-IP") ?? "unknown";
    const byIp = await checkRateLimit(
      c.env.DB,
      `webip:${(await hashToken(ip)).slice(0, 32)}`,
      web.ipLimit,
      web.ipWindowMs,
      now,
    );
    if (!byIp.allowed) return slowDown(c, byIp.retryAfterMs, pageLang);
    const day = new Date(now).toISOString().slice(0, 10);
    const daily = await checkRateLimit(c.env.DB, `web:day:${day}`, web.dailyLimit, 86_400_000, now);
    if (!daily.allowed) {
      if (daily.justExceeded) log.warn("web_chat_daily_cap");
      return c.json({ error: "busy", reply: busyReply(pageLang) }, 429);
    }

    const session = await findOrCreateSession(c.env.DB, body.sessionId, now);
    const lang = (await userLanguage(c.env.DB, session.userId)) ?? pageLang;
    const limits = getConfig(c.env).rateLimit;
    const byUser = await checkRateLimit(
      c.env.DB,
      `user:${session.userId}`,
      limits.messages,
      limits.windowMs,
      now,
    );
    if (!byUser.allowed) return slowDown(c, byUser.retryAfterMs, lang, session.sessionId);

    await trackEvent(c.env.DB, "message_in", {
      userId: session.userId,
      props: { kind: "text", channel: "web", secretWarning: containsSecret(text) },
    });
    // A seed phrase or private key is never stored or sent to Claude.
    if (containsSecret(text)) {
      return c.json({ sessionId: session.sessionId, reply: secretWarning(lang), language: null });
    }

    // "delete my data" / "YES DELETE": handled here, never by Claude.
    const del = await handleDeleteCommand(c.env.DB, session.userId, text, lang, "web", now);
    if (del?.step === "deleted") {
      // Session and user are gone: the page forgets its session id. Nothing is stored.
      return c.json({ reply: del.reply, language: null, deleted: true });
    }
    if (del) {
      await saveMessage(c.env.DB, session.userId, "in", text, now);
      await saveMessage(c.env.DB, session.userId, "out", del.reply, Date.now());
      if (del.step === "ask") {
        await trackEvent(c.env.DB, DELETE_REQUESTED_EVENT, {
          userId: session.userId,
          props: { channel: "web" },
        });
      }
      return c.json({ sessionId: session.sessionId, reply: del.reply, language: null });
    }

    const inId = `web:${crypto.randomUUID()}`;
    await saveMessage(c.env.DB, session.userId, "in", text, now, inId);
    let result: { text: string; language: string | null };
    try {
      result = await answer(c.env, {
        userId: session.userId,
        text,
        waMessageId: inId,
        channel: "web",
      });
    } catch (err) {
      // The brain itself broke: a friendly reply instead of a 500.
      log.error("answer_failed", { error: err instanceof Error ? err.name : "unknown" });
      await trackEvent(c.env.DB, "answer_failed", {
        userId: session.userId,
        props: { channel: "web", ms: Date.now() - now },
      });
      result = { text: FALLBACK_REPLY[lang], language: null };
    }
    // In case Claude ever echoes a seed phrase or private key: it is never shown or stored.
    const reply = redactSecrets(result.text);
    await saveMessage(c.env.DB, session.userId, "out", reply, Date.now()).catch(() =>
      log.error("reply_store_failed", { channel: "web" }),
    );
    log.info("web_chat_reply", { ms: Date.now() - now, created: session.created });
    return c.json({ sessionId: session.sessionId, reply, language: result.language });
  });

  /**
   * POST /api/chat/history — { sessionId } → the last messages, oldest first. The page uses it to
   * show the chat again after a reload, and messages that came while the user was in Phantom
   * ("Wallet connected", "Practice swap done").
   */
  api.post("/history", async (c) => {
    const body = await readBody(c);
    if (body instanceof Response) return body;
    const userId = await sessionUser(c.env.DB, body.sessionId);
    if (!userId) return c.json({ messages: [] });
    const { results } = await c.env.DB.prepare(
      `SELECT direction, text, created_at FROM messages
       WHERE user_id = ? AND text IS NOT NULL AND text != ''
       ORDER BY created_at DESC, rowid DESC LIMIT ?`,
    )
      .bind(userId, web.history)
      .all<{ direction: string; text: string; created_at: number }>();
    return c.json({
      messages: results.reverse().map((m) => ({
        from: m.direction === "out" ? "sabi" : "you",
        text: m.text,
        at: m.created_at,
      })),
    });
  });

  return api;
}

async function readBody(c: Ctx): Promise<Record<string, unknown> | Response> {
  const raw = await c.req.text();
  if (raw.length > 4096) return c.json({ error: "too_large" }, 413);
  try {
    const body = JSON.parse(raw) as unknown;
    if (body && typeof body === "object" && !Array.isArray(body)) {
      return body as Record<string, unknown>;
    }
  } catch {
    // fall through
  }
  return c.json({ error: "bad_request" }, 400);
}

function slowDown(c: Ctx, retryAfterMs: number, lang: Language, sessionId?: string): Response {
  c.header("Retry-After", String(Math.max(1, Math.ceil(retryAfterMs / 1000))));
  return c.json(
    {
      error: "slow_down",
      reply: slowDownReply(retryAfterMs, lang),
      ...(sessionId ? { sessionId } : {}),
    },
    429,
  );
}

async function userLanguage(db: D1Database, userId: string): Promise<Language | null> {
  const row = await db
    .prepare("SELECT language FROM users WHERE id = ?")
    .bind(userId)
    .first<{ language: string | null }>();
  return asLanguage(row?.language);
}

/** A session id is 64 hex characters (32 random bytes). Anything else is no session. */
function validSessionId(v: unknown): v is string {
  return typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
}

async function sessionUser(db: D1Database, sessionId: unknown): Promise<string | null> {
  if (!validSessionId(sessionId)) return null;
  const row = await db
    .prepare("SELECT user_id FROM web_sessions WHERE id_hash = ?")
    .bind(await hashToken(sessionId))
    .first<{ user_id: string }>();
  return row?.user_id ?? null;
}

async function findOrCreateSession(
  db: D1Database,
  sessionId: unknown,
  now: number,
): Promise<{ sessionId: string; userId: string; created: boolean }> {
  const existing = await sessionUser(db, sessionId);
  if (existing && validSessionId(sessionId)) {
    await db
      .batch([
        db
          .prepare("UPDATE web_sessions SET last_seen_at = ? WHERE id_hash = ?")
          .bind(now, await hashToken(sessionId)),
        db.prepare("UPDATE users SET last_seen_at = ? WHERE id = ?").bind(now, existing),
      ])
      .catch(() => log.warn("web_session_touch_failed"));
    return { sessionId, userId: existing, created: false };
  }
  // A new browser (or an unknown id): a new web user with a fresh, random session id.
  const fresh = randomHex(32);
  const userId = crypto.randomUUID();
  await db.batch([
    db
      .prepare("INSERT INTO users (id, created_at, last_seen_at) VALUES (?, ?, ?)")
      .bind(userId, now, now),
    db
      .prepare(
        "INSERT INTO web_sessions (id_hash, user_id, created_at, last_seen_at) VALUES (?, ?, ?, ?)",
      )
      .bind(await hashToken(fresh), userId, now, now),
  ]);
  return { sessionId: fresh, userId, created: true };
}

async function saveMessage(
  db: D1Database,
  userId: string,
  direction: "in" | "out",
  text: string,
  at: number,
  id: string | null = null,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO messages (id, wa_message_id, user_id, direction, kind, text, created_at)
       VALUES (?, ?, ?, ?, 'text', ?, ?)`,
    )
    .bind(crypto.randomUUID(), id, userId, direction, text, at)
    .run();
}
