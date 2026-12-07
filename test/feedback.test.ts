import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../src/index";
import { collectPeriod, parseSince } from "../src/lib/stats";
import { parseFeedback } from "../src/routes/feedback";

const BASE = "https://sabi.gift-card-balance-checker.workers.dev";
const TOKEN = "test-admin-token-for-unit-tests-only";
const SEED = "abandon ability able about above absent absorb abstract absurd abuse access accident";

function post(body: unknown, headers: Record<string, string> = {}) {
  return app.request(
    `${BASE}/api/feedback`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: BASE, ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    },
    env,
  );
}

const good = {
  rating: 4,
  tried: ["price", "token", "price"],
  problems: "The swap page was slow",
  wish: "More coins",
  newToCrypto: true,
  name: "Tunde",
  quoteOk: true,
  lang: "en",
};

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await env.DB.batch([
    env.DB.prepare("DELETE FROM rate_limits"),
    env.DB.prepare("DELETE FROM feedback"),
  ]);
});
afterEach(() => vi.restoreAllMocks());

describe("feedback page", () => {
  it("is served with the page headers and links back to Sabi", async () => {
    const res = await app.request(`${BASE}/feedback`, {}, env);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Security-Policy")).toContain("font-src 'self'");
    const html = await res.text();
    expect(html).toContain("/api/feedback");
    expect(html).toContain('href="/try"');
    expect(html).toContain('href="/privacy"');
    expect(html).toMatch(/data by\s*<a href="https:\/\/www\.coingecko\.com\/en\/api"/i);
    expect(html).not.toContain("{{");
  });

  it("is linked from the chat, the landing page and the privacy note", async () => {
    for (const path of ["/", "/try", "/privacy"]) {
      const html = await (await app.request(`${BASE}${path}`, {}, env)).text();
      expect(html, path).toContain('href="/feedback"');
    }
  });
});

describe("POST /api/feedback", () => {
  it("saves a valid answer, without duplicates in 'tried'", async () => {
    const res = await post(good);
    expect(res.status).toBe(200);
    const row = await env.DB.prepare("SELECT * FROM feedback").first<Record<string, unknown>>();
    expect(row).toMatchObject({
      rating: 4,
      tried_json: '["price","token"]',
      problems: "The swap page was slow",
      wish: "More coins",
      new_to_crypto: 1,
      name: "Tunde",
      quote_ok: 1,
      lang: "en",
    });
  });

  it("only needs the rating", async () => {
    expect((await post({ rating: 1 })).status).toBe(200);
    const row = await env.DB.prepare("SELECT * FROM feedback").first<Record<string, unknown>>();
    expect(row).toMatchObject({
      rating: 1,
      tried_json: "[]",
      problems: null,
      new_to_crypto: null,
      name: null,
      quote_ok: 0,
      lang: "pcm",
    });
  });

  it("refuses bad input with a 4xx and saves nothing", async () => {
    const bad = [
      {},
      { rating: 0 },
      { rating: 6 },
      { rating: 2.5 },
      { rating: "5" },
      { rating: 3, tried: ["hack"] },
      { rating: 3, tried: [1] },
      { rating: 3, problems: "x".repeat(1001) },
      { rating: 3, name: "x".repeat(81) },
      { rating: 3, wish: 42 },
      [1, 2],
    ];
    for (const b of bad) expect((await post(b)).status, JSON.stringify(b)).toBe(400);
    expect((await post("not json")).status).toBe(400);
    expect((await post({ rating: 3, problems: "x".repeat(5000) })).status).toBe(413);
    const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM feedback").first<{ n: number }>();
    expect(n?.n).toBe(0);
  });

  it("refuses other websites", async () => {
    expect((await post(good, { Origin: "https://evil.example" })).status).toBe(403);
  });

  it("allows 5 answers per hour from one address", async () => {
    const ip = { "CF-Connecting-IP": "203.0.113.7" };
    for (let i = 0; i < 5; i++) expect((await post({ rating: 5 }, ip)).status).toBe(200);
    const res = await post({ rating: 5 }, ip);
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBeTruthy();
    expect((await post({ rating: 5 }, { "CF-Connecting-IP": "203.0.113.8" })).status).toBe(200);
  });

  it("hides a seed phrase pasted into the text", async () => {
    expect((await post({ rating: 2, problems: `my words: ${SEED}` })).status).toBe(200);
    const row = await env.DB.prepare("SELECT problems FROM feedback").first<{ problems: string }>();
    expect(row?.problems).not.toContain("abandon ability");
  });

  it("only keeps 'quote me' when there is a name", () => {
    const r = parseFeedback({ rating: 5, quoteOk: true, name: "  " });
    expect(r).toMatchObject({ quoteOk: false, name: null });
  });
});

describe("admin: feedback and the testing report", () => {
  const admin = (path: string) =>
    app.request(`${BASE}${path}`, { headers: { "x-sabi-admin-token": TOKEN } }, env);

  it("is locked", async () => {
    expect((await app.request(`${BASE}/admin/feedback`, {}, env)).status).toBe(401);
    const off = { ...env, ADMIN_TOKEN: "" } as unknown as Env;
    expect((await app.request(`${BASE}/admin/feedback`, {}, off)).status).toBe(404);
  });

  it("lists feedback newest first, and filters by date", async () => {
    await post({ rating: 3, name: "First" });
    await post({ ...good, name: "Second" });
    const res = await admin("/admin/feedback");
    expect(res.status).toBe(200);
    const { feedback } = (await res.json()) as { feedback: { name: string; tried: string[] }[] };
    expect(feedback.map((f) => f.name)).toEqual(["Second", "First"]);
    expect(feedback[0]!.tried).toEqual(["price", "token"]);
    const later = (await (await admin("/admin/feedback?since=2999-01-01")).json()) as {
      feedback: unknown[];
    };
    expect(later.feedback).toEqual([]);
    expect((await admin("/admin/feedback?since=yesterday")).status).toBe(400);
  });

  it("adds a period block to the stats", async () => {
    await post({ ...good, rating: 5 });
    await post({ rating: 2, newToCrypto: false });
    const today = new Date().toISOString().slice(0, 10);
    const res = await admin(`/admin/stats?since=${today}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { users: unknown; period: Record<string, unknown> };
    expect(body.users).toBeTruthy();
    expect(body.period.feedback).toEqual({
      count: 2,
      avgRating: 3.5,
      newToCrypto: 1,
      quotesAllowed: 1,
    });
    expect((await admin("/admin/stats?since=2026-13-45")).status).toBe(400);
    const plain = (await (await admin("/admin/stats")).json()) as Record<string, unknown>;
    expect(plain.period).toBeUndefined();
  });

  it("counts only from the start date", async () => {
    const since = Date.now();
    const user = crypto.randomUUID();
    await env.DB.batch([
      env.DB.prepare("INSERT INTO users (id, created_at, last_seen_at) VALUES (?, ?, ?)").bind(
        user,
        since + 1,
        since + 1,
      ),
      env.DB.prepare(
        "INSERT INTO messages (id, user_id, direction, kind, text, created_at) VALUES (?, ?, 'in', 'audio', 'hi', ?)",
      ).bind(crypto.randomUUID(), user, since + 1),
      env.DB.prepare(
        "INSERT INTO messages (id, user_id, direction, kind, text, created_at) VALUES (?, ?, 'in', 'text', 'old', ?)",
      ).bind(crypto.randomUUID(), user, since - 10_000),
    ]);
    const p = await collectPeriod(env.DB, since);
    expect(p.users).toMatchObject({ new: 1, newWeb: 1, newWhatsapp: 0, active: 1 });
    expect(p.messages).toMatchObject({ in: 1, voice: 1, voiceShare: 1 });
  });

  it("parses the start date strictly", () => {
    expect(parseSince("2026-12-10")).toBe(Date.UTC(2026, 11, 10));
    expect(parseSince("2026-12-1")).toBeNull();
    expect(parseSince(undefined)).toBeNull();
  });
});
