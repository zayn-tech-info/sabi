import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { app } from "../src/index";

const OLD = "https://sabi.gift-card-balance-checker.workers.dev";
const NEW = "https://sabi.zayn.codes";

describe("old workers.dev address", () => {
  it("sends pages to the same path on the new address", async () => {
    for (const path of [
      "/",
      "/try",
      "/privacy",
      "/feedback",
      "/a/some-token",
      "/assets/logo.v1.png",
    ]) {
      const res = await app.request(`${OLD}${path}?x=1`, { redirect: "manual" }, env);
      expect(res.status, path).toBe(301);
      expect(res.headers.get("Location"), path).toBe(`${NEW}${path}?x=1`);
    }
  });

  it("keeps webhooks, admin, the APIs and /health on the old address", async () => {
    expect((await app.request(`${OLD}/health`, {}, env)).status).toBe(200);
    for (const path of ["/webhooks/whatsapp", "/webhooks/telegram", "/admin/stats", "/api/chat"]) {
      const res = await app.request(`${OLD}${path}`, { redirect: "manual" }, env);
      expect(res.status, path).not.toBe(301);
    }
    const post = await app.request(`${OLD}/try`, { method: "POST", redirect: "manual" }, env);
    expect(post.status).not.toBe(301);
  });

  it("does not redirect on the new address", async () => {
    expect((await app.request(`${NEW}/try`, {}, env)).status).toBe(200);
  });
});
