import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

describe("database schema", () => {
  it("has every table from the plan", async () => {
    const { results } = await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_%' ESCAPE '\\' AND name NOT LIKE 'sqlite_%' AND name != 'd1_migrations' ORDER BY name",
    ).all<{ name: string }>();
    expect(results.map((r) => r.name)).toEqual([
      "actions",
      "alerts",
      "events",
      "feedback",
      "messages",
      "rate_limits",
      "usage_daily",
      "users",
      "wallets",
      "web_sessions",
    ]);
  });

  it("rejects the same WhatsApp message twice (dedupe)", async () => {
    const now = Date.now();
    await env.DB.prepare(
      "INSERT INTO users (id, wa_id, created_at) VALUES ('u1', '2340000000000', ?)",
    )
      .bind(now)
      .run();
    const insert = () =>
      env.DB.prepare(
        "INSERT INTO messages (id, wa_message_id, user_id, direction, kind, text, created_at) VALUES (?, 'wamid.A', 'u1', 'in', 'text', 'hi', ?)",
      )
        .bind(crypto.randomUUID(), now)
        .run();
    await insert();
    await expect(insert()).rejects.toThrow(/UNIQUE/);
  });

  it("deletes a user's rows when the user is deleted", async () => {
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare("INSERT INTO users (id, created_at) VALUES ('u2', ?)").bind(now),
      env.DB.prepare(
        "INSERT INTO wallets (id, user_id, address, created_at) VALUES ('w1', 'u2', 'So11111111111111111111111111111111111111112', ?)",
      ).bind(now),
    ]);
    await env.DB.prepare("DELETE FROM users WHERE id = 'u2'").run();
    const row = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM wallets WHERE user_id = 'u2'",
    ).first<{
      n: number;
    }>();
    expect(row?.n).toBe(0);
  });
});
