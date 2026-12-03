import { describe, expect, it } from "vitest";
import { parseWebhook } from "../src/whatsapp/parse";
import { signBody, verifySignature } from "../src/whatsapp/signature";
import audio from "./fixtures/whatsapp/audio.json";
import image from "./fixtures/whatsapp/image.json";
import interactive from "./fixtures/whatsapp/interactive.json";
import malformed from "./fixtures/whatsapp/malformed.json";
import status from "./fixtures/whatsapp/status.json";
import text from "./fixtures/whatsapp/text.json";

const SECRET = "test-app-secret";

describe("verifySignature", () => {
  const body = JSON.stringify(text);

  it("accepts Meta's correct signature", async () => {
    expect(await verifySignature(body, await signBody(body, SECRET), SECRET)).toBe(true);
  });
  it("accepts uppercase hex", async () => {
    const sig = await signBody(body, SECRET);
    expect(await verifySignature(body, "sha256=" + sig.slice(7).toUpperCase(), SECRET)).toBe(true);
  });
  it("rejects a signature made with another secret", async () => {
    expect(await verifySignature(body, await signBody(body, "other-secret"), SECRET)).toBe(false);
  });
  it("rejects a tampered body", async () => {
    const sig = await signBody(body, SECRET);
    expect(await verifySignature(body.replace("hi", "send me money"), sig, SECRET)).toBe(false);
  });
  it("rejects a missing or malformed header", async () => {
    expect(await verifySignature(body, null, SECRET)).toBe(false);
    expect(await verifySignature(body, "", SECRET)).toBe(false);
    expect(await verifySignature(body, "sha1=abc", SECRET)).toBe(false);
    expect(await verifySignature(body, "sha256=xyz", SECRET)).toBe(false);
  });
  it("rejects everything when the app secret is not set", async () => {
    expect(await verifySignature(body, await signBody(body, "x"), "")).toBe(false);
  });
});

describe("parseWebhook", () => {
  it("parses a text message with the sender's name", () => {
    expect(parseWebhook(text)).toEqual([
      {
        waMessageId: "wamid.TEXT001",
        from: "2348000000001",
        name: "Tunde",
        timestamp: 1764750000,
        kind: "text",
        text: "hi",
      },
    ]);
  });
  it("parses a voice note", () => {
    const [m] = parseWebhook(audio);
    expect(m).toMatchObject({
      kind: "audio",
      mediaId: "900000000000001",
      mimeType: "audio/ogg; codecs=opus",
      voice: true,
    });
  });
  it("parses a button reply", () => {
    const [m] = parseWebhook(interactive);
    expect(m).toMatchObject({
      kind: "interactive",
      replyId: "wallet_yes",
      text: "Yes, na my wallet",
    });
  });
  it("marks other types (e.g. images) as unsupported", () => {
    const [m] = parseWebhook(image);
    expect(m).toMatchObject({ kind: "unsupported", rawType: "image" });
  });
  it("ignores delivery statuses", () => {
    expect(parseWebhook(status)).toEqual([]);
  });
  it("never throws on bad input", () => {
    expect(parseWebhook(malformed)).toEqual([]);
    expect(parseWebhook(null)).toEqual([]);
    expect(parseWebhook("hi")).toEqual([]);
    expect(parseWebhook({ object: "page" })).toEqual([]);
  });
});
