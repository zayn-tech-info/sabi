import { env } from "cloudflare:workers";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { notifyUser } from "../src/actions/notify";
import { connectMessage } from "../src/actions/store";
import { loadHistory } from "../src/brain/memory";
import { contextNote } from "../src/brain/prompt";
import type { RespondArgs } from "../src/brain/respond";
import { app } from "../src/index";
import { SECRET_WARNING } from "../src/queue/consumer";
import { BUSY_REPLY, WEB_CHAT, chatApi } from "../src/routes/chat";

const BASE = "https://sabi.gift-card-balance-checker.workers.dev";
const ORIGIN = new URL(BASE).origin;
// A made-up 12-word phrase from the BIP-39 list (the seed-phrase check must catch it).
const SEED = "abandon ability able about above absent absorb abstract absurd abuse access accident";

interface Seen {
  args: RespondArgs;
  history: Awaited<ReturnType<typeof loadHistory>>;
}

/** A stand-in brain: records what it was asked and the history it would see. */
function fakeBrain() {
  const seen: Seen[] = [];
  const answer = async (e: Env, args: RespondArgs) => {
    const history = await loadHistory(e.DB, args.userId, args.waMessageId);
    seen.push({ args, history });
    return { text: `Reply ${seen.length} *bold* _Data by CoinGecko_`, language: "en" };
  };
  return { seen, answer };
}

function chatApp(answer: ReturnType<typeof fakeBrain>["answer"], limits = WEB_CHAT) {
  const a = new Hono<{ Bindings: Env }>();
  a.route("/api/chat", chatApi(answer, limits));
  return a;
}

function send(
  a: Hono<{ Bindings: Env }>,
  body: unknown,
  opts: { ip?: string; origin?: string; path?: string; e?: Env } = {},
) {
  return a.request(
    `${BASE}/api/chat${opts.path ?? ""}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: opts.origin ?? ORIGIN,
        "CF-Connecting-IP": opts.ip ?? "203.0.113.1",
      },
      body: typeof body === "string" ? body : JSON.stringify(body),
    },
    opts.e ?? env,
  );
}

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await env.DB.prepare("DELETE FROM rate_limits").run();
});
afterEach(() => vi.restoreAllMocks());

describe("web chat /try", () => {
  it("serves the page with the safe page headers, and the home page links to it", async () => {
    const res = await app.request(`${BASE}/try`, {}, env);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Security-Policy")).toContain("default-src 'none'");
    expect(res.headers.get("Referrer-Policy")).toBe("no-referrer");
    const html = await res.text();
    expect(html).toContain("Data by");
    expect(html).toContain("CoinGecko");
    expect(await (await app.request(`${BASE}/`, {}, env)).text()).toContain('href="/try"');
  });

  it("makes a web user and session, keeps history, and never counts the new message twice", async () => {
    const brain = fakeBrain();
    const a = chatApp(brain.answer);

    const first = await send(a, { text: "Wetin be SOL price?" });
    expect(first.status).toBe(200);
    const one = (await first.json()) as { sessionId: string; reply: string; language: string };
    expect(one.sessionId).toMatch(/^[0-9a-f]{64}$/);
    expect(one.reply).toContain("Reply 1");
    expect(brain.seen[0]!.args).toMatchObject({ channel: "web", text: "Wetin be SOL price?" });
    expect(brain.seen[0]!.history).toEqual([]);

    // The user is a web user (no WhatsApp number); only the session's hash is stored.
    const user = await env.DB.prepare("SELECT wa_id FROM users WHERE id = ?")
      .bind(brain.seen[0]!.args.userId)
      .first<{ wa_id: string | null }>();
    expect(user).toEqual({ wa_id: null });
    const raw = await env.DB.prepare("SELECT COUNT(*) AS n FROM web_sessions WHERE id_hash = ?")
      .bind(one.sessionId)
      .first<{ n: number }>();
    expect(raw!.n).toBe(0);

    const second = await send(a, { sessionId: one.sessionId, text: "And BONK?" });
    const two = (await second.json()) as { sessionId: string };
    expect(two.sessionId).toBe(one.sessionId);
    expect(brain.seen[1]!.args.userId).toBe(brain.seen[0]!.args.userId);
    // History = the first turn only; the current message is passed separately.
    expect(brain.seen[1]!.history.map((m) => m.content)).toEqual([
      "Wetin be SOL price?",
      expect.stringContaining("Reply 1"),
    ]);

    const hist = await send(a, { sessionId: one.sessionId }, { path: "/history" });
    const { messages } = (await hist.json()) as { messages: { from: string; text: string }[] };
    expect(messages.map((m) => m.from)).toEqual(["you", "sabi", "you", "sabi"]);
    expect(messages[2]!.text).toBe("And BONK?");
  });

  it("an unknown or malformed session id gets a new session, and history needs a real one", async () => {
    const brain = fakeBrain();
    const a = chatApp(brain.answer);
    const res = await send(a, { sessionId: "f".repeat(64), text: "hi" });
    expect(((await res.json()) as { sessionId: string }).sessionId).not.toBe("f".repeat(64));
    const bad = await send(a, { sessionId: "../etc" }, { path: "/history" });
    expect(await bad.json()).toEqual({ messages: [] });
  });

  it("answers a seed phrase with the warning and saves nothing, without calling the brain", async () => {
    const brain = fakeBrain();
    const a = chatApp(brain.answer);
    const res = await send(a, { text: SEED });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { reply: string; sessionId: string };
    expect(body.reply).toBe(SECRET_WARNING);
    expect(brain.seen).toHaveLength(0);
    const stored = await env.DB.prepare("SELECT COUNT(*) AS n FROM messages WHERE text LIKE ?")
      .bind("%abandon ability%")
      .first<{ n: number }>();
    expect(stored!.n).toBe(0);
  });

  it("limits each IP, each user and the whole day, with a friendly reply", async () => {
    const brain = fakeBrain();
    const small = { ...WEB_CHAT, ipLimit: 2, dailyLimit: 1000 };
    const a = chatApp(brain.answer, small);
    expect((await send(a, { text: "1" }, { ip: "198.51.100.7" })).status).toBe(200);
    expect((await send(a, { text: "2" }, { ip: "198.51.100.7" })).status).toBe(200);
    const third = await send(a, { text: "3" }, { ip: "198.51.100.7" });
    expect(third.status).toBe(429);
    expect(third.headers.get("Retry-After")).toBeTruthy();
    expect(((await third.json()) as { reply: string }).reply).toContain("slow down");
    // Another IP is still fine.
    expect((await send(a, { text: "4" }, { ip: "198.51.100.8" })).status).toBe(200);

    // Per user: the same session from many IPs still hits the user limit.
    const perUser = { ...env, RATE_LIMIT_MESSAGES: "2" } as unknown as Env;
    const b = chatApp(brain.answer, { ...WEB_CHAT, dailyLimit: 1000 });
    const s = (await (await send(b, { text: "a" }, { ip: "192.0.2.1", e: perUser })).json()) as {
      sessionId: string;
    };
    await send(b, { sessionId: s.sessionId, text: "b" }, { ip: "192.0.2.2", e: perUser });
    const over = await send(
      b,
      { sessionId: s.sessionId, text: "c" },
      { ip: "192.0.2.3", e: perUser },
    );
    expect(over.status).toBe(429);
    expect(await over.json()).toMatchObject({ error: "slow_down", sessionId: s.sessionId });

    // The daily cap for all web chat.
    await env.DB.prepare("DELETE FROM rate_limits").run();
    const c = chatApp(brain.answer, { ...WEB_CHAT, dailyLimit: 1 });
    expect((await send(c, { text: "x" }, { ip: "192.0.2.10" })).status).toBe(200);
    const busy = await send(c, { text: "y" }, { ip: "192.0.2.11" });
    expect(busy.status).toBe(429);
    expect(await busy.json()).toEqual({ error: "busy", reply: BUSY_REPLY });
  });

  it("refuses other sites, empty or long text, and bad JSON", async () => {
    const a = chatApp(fakeBrain().answer);
    expect((await send(a, { text: "hi" }, { origin: "https://evil.example" })).status).toBe(403);
    expect((await send(a, { text: "   " })).status).toBe(400);
    expect((await send(a, { text: "x".repeat(1001) })).status).toBe(400);
    expect((await send(a, "{not json")).status).toBe(400);
    expect((await send(a, { text: "x".repeat(5000) })).status).toBe(413);
  });
});

describe("web users elsewhere", () => {
  it("notifyUser stores the message for a web user instead of sending it to WhatsApp", async () => {
    const userId = crypto.randomUUID();
    await env.DB.prepare("INSERT INTO users (id, language, created_at) VALUES (?, 'en', ?)")
      .bind(userId, Date.now())
      .run();
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    await notifyUser(env, userId, (lang) => `Wallet connected (${lang})`);
    expect(fetchSpy).not.toHaveBeenCalled();
    const row = await env.DB.prepare(
      "SELECT direction, text, wa_message_id FROM messages WHERE user_id = ?",
    )
      .bind(userId)
      .first();
    expect(row).toEqual({ direction: "out", text: "Wallet connected (en)", wa_message_id: null });
  });

  it("the connect message and the brain's context note fit the web chat", () => {
    const msg = connectMessage({ host: "sabi.example", nonce: "n", phoneLast4: "", expiresAt: 0 });
    expect(msg).toContain("your Sabi web chat");
    expect(msg).not.toContain("WhatsApp");
    const note = contextNote({ language: "en", walletLinked: false, channel: "web", now: 0 });
    expect(note).toContain("web chat, not WhatsApp");
    expect(contextNote({ language: "en", walletLinked: false, now: 0 })).not.toContain("web chat");
  });
});
