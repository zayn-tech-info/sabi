import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { trackEvent } from "../../src/lib/events";

afterEach(() => vi.restoreAllMocks());

describe("trackEvent", () => {
  it("stores the event with redacted props", async () => {
    const userId = crypto.randomUUID();
    await env.DB.prepare("INSERT INTO users (id, created_at) VALUES (?, ?)")
      .bind(userId, Date.now())
      .run();
    await trackEvent(env.DB, "message_in", {
      userId,
      props: {
        kind: "text",
        secretWarning: true,
        phone: "2348012345678",
        note: "from 2348012345678",
      },
    });
    const row = await env.DB.prepare("SELECT name, props_json FROM events WHERE user_id = ?")
      .bind(userId)
      .first<{ name: string; props_json: string }>();
    expect(row?.name).toBe("message_in");
    expect(JSON.parse(row!.props_json)).toEqual({
      kind: "text",
      secretWarning: true,
      phone: "[redacted]",
      note: "from [phone]",
    });
  });

  it("never throws, even if the database fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const brokenDb = {
      prepare: () => {
        throw new Error("D1 down");
      },
    } as unknown as D1Database;
    await expect(trackEvent(brokenDb, "x")).resolves.toBeUndefined();
    expect(String(warn.mock.calls[0]![0])).toContain("event_track_failed");
  });
});
