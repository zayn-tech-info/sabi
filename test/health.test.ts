import { describe, expect, it } from "vitest";
import { app } from "../src/index";

describe("GET /health", () => {
  it("says the server is alive", async () => {
    const res = await app.request("/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it("returns 404 for unknown routes", async () => {
    const res = await app.request("/nope");
    expect(res.status).toBe(404);
  });
});
