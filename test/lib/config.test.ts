import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { ConfigError, getConfig, requireSecrets } from "../../src/lib/config";

describe("getConfig", () => {
  it("parses wrangler.jsonc vars into typed settings", () => {
    const cfg = getConfig(env);
    expect(cfg.solanaCluster).toBe("mainnet-beta");
    expect(cfg.defaultLanguage).toBe("pcm");
    expect(cfg.voiceReplies).toBe(true);
    expect(cfg.priceGuard).toEqual({ warnPct: 1.5, blockPct: 5 });
    expect(cfg.rateLimit).toEqual({ messages: 20, windowMs: 300_000 });
    expect(cfg.whatsapp.graphVersion).toMatch(/^v\d+\.\d+$/);
    expect(cfg.publicBaseUrl).toMatch(/^https:\/\//);
  });

  it("falls back to safe defaults for bad numbers", () => {
    const cfg = getConfig({
      ...env,
      VOICE_REPLIES: "false",
      PRICE_GUARD_WARN_PCT: "abc",
      RATE_LIMIT_MESSAGES: "",
    } as unknown as Env);
    expect(cfg.voiceReplies).toBe(false);
    expect(cfg.priceGuard.warnPct).toBe(1.5);
    expect(cfg.rateLimit.messages).toBe(20);
  });

  it("ignores blank, zero or negative limits (they would block everyone)", () => {
    for (const bad of ["  ", "0", "-5", "abc"]) {
      const cfg = getConfig({
        ...env,
        RATE_LIMIT_MESSAGES: bad,
        RATE_LIMIT_WINDOW_SEC: bad,
        PRICE_GUARD_BLOCK_PCT: bad,
      } as unknown as Env);
      expect(cfg.rateLimit, bad).toEqual({ messages: 20, windowMs: 300_000 });
      expect(cfg.priceGuard.blockPct, bad).toBe(5);
    }
    expect(
      getConfig({ ...env, RATE_LIMIT_MESSAGES: " 7 " } as unknown as Env).rateLimit.messages,
    ).toBe(7);
  });
});

describe("requireSecrets", () => {
  it("returns the secrets when they are set", () => {
    expect(requireSecrets(env, ["WHATSAPP_TOKEN"])).toEqual({ WHATSAPP_TOKEN: "test-token" });
  });

  it("names every missing secret and where to add it, without showing values", () => {
    const partial = { WHATSAPP_TOKEN: "test-token", WHATSAPP_APP_SECRET: "" } as unknown as Env;
    let err: unknown;
    try {
      requireSecrets(partial, ["WHATSAPP_TOKEN", "WHATSAPP_APP_SECRET", "WHATSAPP_VERIFY_TOKEN"]);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ConfigError);
    const e = err as ConfigError;
    expect(e.missing).toEqual(["WHATSAPP_APP_SECRET", "WHATSAPP_VERIFY_TOKEN"]);
    expect(e.message).toContain("WHATSAPP_APP_SECRET");
    expect(e.message).toContain("Variables and Secrets");
    expect(e.message).not.toContain("test-token");
  });
});
