import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { app } from "../src/index";
import { ASSETS } from "../src/routes/assets";

const BASE = "https://sabi.gift-card-balance-checker.workers.dev";

describe("assets", () => {
  it("serves every image and font with its type and a long cache", async () => {
    for (const [name, a] of Object.entries(ASSETS)) {
      const res = await app.request(`${BASE}/assets/${name}`, {}, env);
      expect(res.status, name).toBe(200);
      expect(res.headers.get("Content-Type")).toBe(a.type);
      expect(res.headers.get("Cache-Control")).toContain("immutable");
      expect((await res.arrayBuffer()).byteLength, name).toBeGreaterThan(1000);
    }
  });

  it("404s an unknown name", async () => {
    expect((await app.request(`${BASE}/assets/nope.png`, {}, env)).status).toBe(404);
    expect((await app.request(`${BASE}/assets/..%2Fwrangler.jsonc`, {}, env)).status).toBe(404);
  });

  it("every /assets/ file a page uses exists, and pages allow self-hosted fonts", async () => {
    for (const path of ["/", "/try", "/privacy", "/a/not-a-real-token"]) {
      const res = await app.request(`${BASE}${path}`, {}, env);
      expect(res.headers.get("Content-Security-Policy"), path).toContain("font-src 'self'");
      const html = await res.text();
      const used = [...html.matchAll(/\/assets\/([\w.-]+)/g)].map((m) => m[1]!);
      for (const name of used) expect(ASSETS[name], `${path} uses ${name}`).toBeDefined();
    }
  });
});
