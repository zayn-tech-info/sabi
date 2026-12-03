import { createExecutionContext, createMessageBatch, getQueueResult } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import worker from "../src/index";

describe("worker routes", () => {
  it("serves the landing page at /", async () => {
    const res = await exports.default.fetch("https://sabi.test/");
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("Sabi");
    expect(html).toContain("CoinGecko");
  });

  it("answers /health", async () => {
    const res = await exports.default.fetch("https://sabi.test/health");
    expect(await res.json()).toEqual({ ok: true });
  });
});

describe("queue consumer", () => {
  it("acknowledges every message", async () => {
    const batch = createMessageBatch("sabi-inbound", [
      { id: "m1", timestamp: new Date(), attempts: 1, body: { hello: 1 } },
      { id: "m2", timestamp: new Date(), attempts: 1, body: { hello: 2 } },
    ]);
    const ctx = createExecutionContext();
    await worker.queue(batch);
    const result = await getQueueResult(batch, ctx);
    expect(result.explicitAcks.sort()).toEqual(["m1", "m2"]);
    expect(result.retryMessages).toEqual([]);
  });
});
