// Tester feedback (SABI_PLAN.md ISSUE-16): the /feedback page and POST /api/feedback.
// Stores only what the person types. No phone number, IP address or user id is kept; the IP is
// used (hashed) for the rate limit only. Free text goes through redactSecrets in case someone
// pastes a seed phrase.
import type { Context } from "hono";
import { Hono } from "hono";
import feedbackPage from "../../web/feedback.html";
import { hashToken } from "../actions/store";
import { log } from "../lib/logger";
import { checkRateLimit } from "../lib/rateLimit";
import { redactSecrets } from "../lib/secrets";
import { PAGE_HEADERS } from "./actions";

type Ctx = Context<{ Bindings: Env }>;

export const FEEDBACK = {
  maxBody: 4096,
  maxText: 1000,
  maxName: 80,
  /** Posts per IP address per hour. */
  ipLimit: 5,
  ipWindowMs: 60 * 60_000,
};

/** What testers can tick under "What did you try?". */
export const TRIED = ["price", "token", "wallet", "swap", "voice", "alert", "web"] as const;

/** GET /feedback — the form. */
export function serveFeedbackPage(c: Ctx): Response {
  return c.html(feedbackPage, 200, PAGE_HEADERS);
}

export interface FeedbackInput {
  rating: number;
  tried: string[];
  problems: string | null;
  wish: string | null;
  newToCrypto: boolean | null;
  name: string | null;
  quoteOk: boolean;
  lang: "pcm" | "en";
}

/** Checks and cleans a posted form. Returns an error code instead when something is wrong. */
export function parseFeedback(body: Record<string, unknown>): FeedbackInput | { error: string } {
  const rating = body.rating;
  if (typeof rating !== "number" || !Number.isInteger(rating) || rating < 1 || rating > 5) {
    return { error: "bad_rating" };
  }
  const tried = Array.isArray(body.tried) ? body.tried : [];
  if (tried.length > TRIED.length) return { error: "bad_tried" };
  const known = new Set<string>(TRIED);
  const triedClean: string[] = [];
  for (const t of tried) {
    if (typeof t !== "string" || !known.has(t)) return { error: "bad_tried" };
    if (!triedClean.includes(t)) triedClean.push(t);
  }
  const text = (v: unknown, max: number): string | null | undefined => {
    if (v === undefined || v === null) return null;
    if (typeof v !== "string") return undefined;
    const s = v.trim();
    if (s.length > max) return undefined;
    return s ? redactSecrets(s) : null;
  };
  const problems = text(body.problems, FEEDBACK.maxText);
  const wish = text(body.wish, FEEDBACK.maxText);
  const name = text(body.name, FEEDBACK.maxName);
  if (problems === undefined || wish === undefined || name === undefined) {
    return { error: "bad_text" };
  }
  const newToCrypto = typeof body.newToCrypto === "boolean" ? body.newToCrypto : null;
  return {
    rating,
    tried: triedClean,
    problems,
    wish,
    newToCrypto,
    name,
    // Quoting needs a name to quote.
    quoteOk: body.quoteOk === true && !!name,
    lang: body.lang === "en" ? "en" : "pcm",
  };
}

/** The feedback API (mounted at /api/feedback). */
export function feedbackApi(limits: typeof FEEDBACK = FEEDBACK): Hono<{ Bindings: Env }> {
  const api = new Hono<{ Bindings: Env }>();

  api.use("*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    // Only our own page may post (no CORS headers are sent either).
    const origin = c.req.header("Origin");
    if (origin && origin !== new URL(c.env.PUBLIC_BASE_URL).origin) {
      return c.json({ error: "forbidden" }, 403);
    }
    await next();
  });

  /** POST /api/feedback — {rating 1-5, tried[], problems?, wish?, newToCrypto?, name?, quoteOk?, lang?}. */
  api.post("/", async (c) => {
    const now = Date.now();
    const raw = await c.req.text();
    if (raw.length > limits.maxBody) return c.json({ error: "too_large" }, 413);
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      return c.json({ error: "bad_request" }, 400);
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return c.json({ error: "bad_request" }, 400);
    }
    const input = parseFeedback(body as Record<string, unknown>);
    if ("error" in input) return c.json({ error: input.error }, 400);

    const ip = c.req.header("CF-Connecting-IP") ?? "unknown";
    const rl = await checkRateLimit(
      c.env.DB,
      `feedback:${(await hashToken(ip)).slice(0, 32)}`,
      limits.ipLimit,
      limits.ipWindowMs,
      now,
    );
    if (!rl.allowed) {
      c.header("Retry-After", String(Math.max(1, Math.ceil(rl.retryAfterMs / 1000))));
      return c.json({ error: "slow_down" }, 429);
    }

    await c.env.DB.prepare(
      `INSERT INTO feedback (id, created_at, rating, tried_json, problems, wish, new_to_crypto,
                             name, quote_ok, lang)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        crypto.randomUUID(),
        now,
        input.rating,
        JSON.stringify(input.tried),
        input.problems,
        input.wish,
        input.newToCrypto === null ? null : input.newToCrypto ? 1 : 0,
        input.name,
        input.quoteOk ? 1 : 0,
        input.lang,
      )
      .run();
    log.info("feedback_saved", { rating: input.rating, tried: input.tried.length });
    return c.json({ ok: true });
  });

  return api;
}

export interface FeedbackRow {
  id: string;
  at: string;
  rating: number;
  tried: string[];
  problems: string | null;
  wish: string | null;
  newToCrypto: boolean | null;
  name: string | null;
  quoteOk: boolean;
  lang: string | null;
}

/** Newest first, for GET /admin/feedback and the testing report. */
export async function listFeedback(db: D1Database, since = 0, limit = 200): Promise<FeedbackRow[]> {
  const { results } = await db
    .prepare(
      `SELECT id, created_at, rating, tried_json, problems, wish, new_to_crypto, name, quote_ok, lang
       FROM feedback WHERE created_at >= ? ORDER BY created_at DESC LIMIT ?`,
    )
    .bind(since, limit)
    .all<{
      id: string;
      created_at: number;
      rating: number;
      tried_json: string;
      problems: string | null;
      wish: string | null;
      new_to_crypto: number | null;
      name: string | null;
      quote_ok: number;
      lang: string | null;
    }>();
  return results.map((r) => ({
    id: r.id,
    at: new Date(r.created_at).toISOString(),
    rating: r.rating,
    tried: safeList(r.tried_json),
    problems: r.problems,
    wish: r.wish,
    newToCrypto: r.new_to_crypto === null ? null : r.new_to_crypto === 1,
    name: r.name,
    quoteOk: r.quote_ok === 1,
    lang: r.lang,
  }));
}

function safeList(json: string): string[] {
  try {
    const v = JSON.parse(json) as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}
