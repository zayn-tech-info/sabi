import { generateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { log, redact } from "../../src/lib/logger";

afterEach(() => vi.restoreAllMocks());

// Fake values are built at runtime so no key-shaped string is committed.
const fakeMetaToken = "EAA" + "x1".repeat(20);
const fakeCgKey = "CG-" + "a1".repeat(10);
const fakeAnthropic = "sk-ant-" + "b2".repeat(10);
const tokenKey = "WHATSAPP_TOKEN"; // a secret-named field

function captured(spy: { mock: { calls: unknown[][] } }): string {
  return spy.mock.calls.map((c) => String(c[0])).join("\n");
}

describe("log", () => {
  it("writes one JSON line with the event and safe fields", () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    log.info("wa_webhook", { queued: 2, duplicates: 0 });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(spy.mock.calls[0]![0]))).toEqual({
      level: "info",
      event: "wa_webhook",
      queued: 2,
      duplicates: 0,
    });
  });

  it("uses console.warn / console.error for warn / error", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    log.warn("w");
    log.error("e");
    expect(JSON.parse(String(warn.mock.calls[0]![0]))).toEqual({ level: "warn", event: "w" });
    expect(JSON.parse(String(error.mock.calls[0]![0]))).toEqual({ level: "error", event: "e" });
  });

  it("never prints phone numbers, tokens, keys or seed phrases", () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    const phrase = generateMnemonic(wordlist);
    log.info("danger", {
      waId: "2348012345678",
      from: "2348012345678",
      phone: "+234 801 234 5678",
      [tokenKey]: fakeMetaToken,
      headers: { Authorization: `Bearer ${fakeMetaToken}` },
      note: `call me on +234 801 234 5678 or 08012345678, token ${fakeMetaToken}`,
      url: `https://api.example.com/x?api-key=${fakeCgKey}`,
      keys: [fakeCgKey, fakeAnthropic],
      text: `my words: ${phrase}`,
      error: new Error(`Graph failed for 2348012345678 with ${fakeMetaToken}`),
    });
    const out = captured(spy);
    for (const bad of [
      "2348012345678",
      "801 234 5678",
      "08012345678",
      fakeMetaToken,
      fakeCgKey,
      fakeAnthropic,
      phrase,
      phrase.split(" ").slice(0, 3).join(" "),
    ]) {
      expect(out).not.toContain(bad);
    }
    expect(out).toContain('"event":"danger"');
    expect(out).toContain("[redacted]");
    expect(out).toContain("[phone]");
    expect(out).toContain("[hidden by Sabi]");
    expect(out).toContain('"name":"Error"'); // errors keep their name, not their stack
  });
});

describe("redact", () => {
  it("keeps normal values untouched", () => {
    const v = { kind: "text", queued: 1, ok: true, list: ["a", 2], nothing: null };
    expect(redact(v)).toEqual(v);
  });
  it("redacts by key name, even when nested", () => {
    expect(redact({ a: { api_key: "x", secret: "y", password: "z" } })).toEqual({
      a: { api_key: "[redacted]", secret: "[redacted]", password: "[redacted]" },
    });
  });
  it("stops at very deep objects", () => {
    let deep: Record<string, unknown> = { v: 1 };
    for (let i = 0; i < 10; i++) deep = { d: deep };
    expect(JSON.stringify(redact(deep))).toContain("[deep]");
  });
});
