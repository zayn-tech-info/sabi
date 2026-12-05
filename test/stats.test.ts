import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { contextNote } from "../src/brain/prompt";
import { app } from "../src/index";
import { trackEvent } from "../src/lib/events";
import { collectStats } from "../src/lib/stats";

const URL_ = "https://sabi.test/admin/stats";
const TOKEN = "test-admin-token-for-unit-tests-only";

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await env.DB.prepare("DELETE FROM rate_limits").run();
});
afterEach(() => vi.restoreAllMocks());

describe("GET /admin/stats", () => {
  it("is locked like the other admin routes", async () => {
    expect((await app.request(URL_, {}, env)).status).toBe(401);
    const off = { ...env, ADMIN_TOKEN: "" } as unknown as Env;
    expect((await app.request(URL_, {}, off)).status).toBe(404);
  });

  it("counts users, messages, tools, turns, wallets, swaps and today's tokens", async () => {
    const before = await collectStats(env.DB);
    const now = Date.now();
    const wa = crypto.randomUUID();
    const web = crypto.randomUUID();
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO users (id, wa_id, created_at, last_seen_at) VALUES (?, ?, ?, ?)",
      ).bind(wa, `234${Math.floor(Math.random() * 1e10)}`, now, now),
      env.DB.prepare("INSERT INTO users (id, created_at, last_seen_at) VALUES (?, ?, ?)").bind(
        web,
        now,
        now,
      ),
      env.DB.prepare(
        "INSERT INTO messages (id, user_id, direction, kind, text, created_at) VALUES (?, ?, 'in', 'audio', 'hi', ?)",
      ).bind(crypto.randomUUID(), wa, now),
      env.DB.prepare(
        "INSERT INTO messages (id, user_id, direction, kind, text, created_at) VALUES (?, ?, 'out', 'text', 'yo', ?)",
      ).bind(crypto.randomUUID(), wa, now),
      env.DB.prepare(
        "INSERT INTO wallets (id, user_id, address, verified, created_at) VALUES (?, ?, ?, 1, ?)",
      ).bind(crypto.randomUUID(), wa, `Stats${crypto.randomUUID().replace(/-/g, "")}`, now),
      env.DB.prepare(
        `INSERT INTO actions (id, token_hash, user_id, kind, payload_json, status, expires_at, created_at, updated_at)
         VALUES (?, ?, ?, 'swap', '{"mode":"practice"}', 'confirmed', ?, ?, ?)`,
      ).bind(crypto.randomUUID(), crypto.randomUUID(), wa, now, now, now),
      env.DB.prepare(
        "INSERT INTO usage_daily (user_id, day, input_tokens, output_tokens, calls) VALUES (?, ?, 1000, 200, 3)",
      ).bind(wa, new Date(now).toISOString().slice(0, 10)),
    ]);
    await trackEvent(env.DB, "reply_sent", {
      userId: wa,
      props: { tools: ["check_token", "get_price"] },
    });
    await trackEvent(env.DB, "brain_turn", {
      userId: wa,
      props: { channel: "whatsapp", outcome: "answered", tools: ["check_token"] },
    });
    await trackEvent(env.DB, "brain_turn", {
      userId: web,
      props: { channel: "web", outcome: "fallback", tools: ["get_price"] },
    });
    await trackEvent(env.DB, "message_in", {
      userId: web,
      props: { kind: "text", channel: "web", secretWarning: true },
    });

    const res = await app.request(URL_, { headers: { "x-sabi-admin-token": TOKEN } }, env);
    expect(res.status).toBe(200);
    const s = (await res.json()) as Awaited<ReturnType<typeof collectStats>>;
    expect(s.users.total - before.users.total).toBe(2);
    expect(s.users.whatsapp - before.users.whatsapp).toBe(1);
    expect(s.users.web - before.users.web).toBe(1);
    expect(s.messages.in.voice - before.messages.in.voice).toBe(1);
    expect(s.messages.out.total - before.messages.out.total).toBe(1);
    // WhatsApp tools come from reply_sent; web tools from brain_turn (no double counting).
    expect((s.tools.check_token ?? 0) - (before.tools.check_token ?? 0)).toBe(1);
    expect((s.tools.get_price ?? 0) - (before.tools.get_price ?? 0)).toBe(2);
    expect((s.turns.fallback?.web ?? 0) - (before.turns.fallback?.web ?? 0)).toBe(1);
    expect(s.wallets.verified - before.wallets.verified).toBe(1);
    expect((s.swaps.practice?.confirmed ?? 0) - (before.swaps.practice?.confirmed ?? 0)).toBe(1);
    expect(s.safety.secretWarnings - before.safety.secretWarnings).toBe(1);
    expect(s.tokensToday.input - before.tokensToday.input).toBe(1000);
    // Counts only: no addresses or phone numbers in the output.
    expect(JSON.stringify(s)).not.toMatch(/Stats[0-9a-f]{8}|234\d{6}/);
  });
});

describe("prompt injection guard (deterministic)", () => {
  it("a forwarded message is marked untrusted for the brain", () => {
    const note = contextNote({ language: "pcm", walletLinked: true, forwarded: true, now: 0 });
    expect(note).toContain("forwarded from another chat");
    expect(note).toContain("untrusted");
    expect(contextNote({ language: "pcm", walletLinked: true, now: 0 })).not.toContain("forwarded");
  });
});
