import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { checkRateLimit } from "../../src/lib/rateLimit";

const key = () => `user:${crypto.randomUUID()}`;

describe("checkRateLimit", () => {
  it("allows up to the limit, then blocks, warning only once", async () => {
    const k = key();
    const t = 1_000_000;
    const results = [];
    for (let i = 0; i < 23; i++) results.push(await checkRateLimit(env.DB, k, 20, 300_000, t + i));
    expect(results.slice(0, 20).every((r) => r.allowed)).toBe(true);
    expect(results.slice(20).every((r) => !r.allowed)).toBe(true);
    expect(results.map((r) => r.justExceeded).filter(Boolean)).toHaveLength(1);
    expect(results[20]!.justExceeded).toBe(true);
    expect(results[20]!.count).toBe(21);
    expect(results[20]!.retryAfterMs).toBe(300_000 - 20);
  });

  it("starts a fresh window after the time is up", async () => {
    const k = key();
    for (let i = 0; i < 3; i++) await checkRateLimit(env.DB, k, 2, 1_000, 5_000);
    expect((await checkRateLimit(env.DB, k, 2, 1_000, 5_999)).allowed).toBe(false);
    const fresh = await checkRateLimit(env.DB, k, 2, 1_000, 6_000);
    expect(fresh).toEqual({ allowed: true, count: 1, retryAfterMs: 1_000, justExceeded: false });
  });

  it("keeps each key separate", async () => {
    const a = key();
    const b = key();
    await checkRateLimit(env.DB, a, 1, 60_000, 1);
    expect((await checkRateLimit(env.DB, a, 1, 60_000, 2)).allowed).toBe(false);
    expect((await checkRateLimit(env.DB, b, 1, 60_000, 2)).allowed).toBe(true);
  });
});
