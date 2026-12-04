import { afterEach, describe, expect, it, vi } from "vitest";
import { MAX_MEDIA_BYTES, WhatsAppClient, WhatsAppError } from "../src/clients/whatsapp";
import { SpekoClient, SpekoError, audioFormat, parseSse } from "../src/clients/speko";
import { isEmptySpeech, isLatinScript } from "../src/voice/transcribe";

afterEach(() => vi.restoreAllMocks());

const speko = new SpekoClient({ apiKey: "sk_test" });
const sse = (events: [string, unknown][]) =>
  new Response(events.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join(""), {
    headers: { "Content-Type": "text/event-stream" },
  });
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

describe("parseSse", () => {
  it("reads events, JSON data and multi-line data", () => {
    const body =
      'event: meta\ndata: {"provider":"x"}\n\nevent: transcript\r\ndata: {"text":"a"}\r\n\r\n' +
      "event: note\ndata: line one\ndata: line two\n\n";
    expect(parseSse(body)).toEqual([
      { event: "meta", data: { provider: "x" } },
      { event: "transcript", data: { text: "a" } },
      { event: "note", data: "line one\nline two" },
    ]);
  });
});

describe("SpekoClient.transcribe", () => {
  it("sends raw audio with the intent header and returns the final transcript", async () => {
    let req: { url: string; init: RequestInit } | undefined;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      req = { url: String(input), init: init! };
      return sse([
        ["meta", { provider: "assemblyai" }],
        ["transcript", { text: "Sabi" }],
        ["done", { text: " Sabi dey here. ", provider: "assemblyai", model: "m", confidence: 0.9 }],
      ]);
    });
    const audio = new Uint8Array([1, 2, 3]);
    const t = await speko.transcribe(audio, {
      mimeType: "audio/ogg; codecs=opus",
      language: "en",
      keywords: ["SOL"],
    });
    expect(t).toMatchObject({ text: "Sabi dey here.", provider: "assemblyai", confidence: 0.9 });
    expect(req!.url).toBe("https://api.speko.dev/v1/transcribe");
    expect(req!.init.body).toBe(audio);
    const h = new Headers(req!.init.headers);
    expect(h.get("authorization")).toBe("Bearer sk_test");
    expect(h.get("content-type")).toBe("audio/ogg; codecs=opus");
    expect(JSON.parse(h.get("x-speko-intent")!)).toEqual({ language: "en" });
    expect(JSON.parse(h.get("x-speko-stt-options")!)).toEqual({ keywords: ["SOL"] });
    expect(h.get("x-speko-constraints")).toBeNull();
  });

  it("an error event after the stream started becomes a SpekoError", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      sse([["error", { error: "provider failed", code: "TRANSCRIBE_FAILED", retryable: true }]]),
    );
    const err = await speko
      .transcribe(new Uint8Array([1]), { mimeType: "audio/ogg", language: "en" })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SpekoError);
    expect(err).toMatchObject({ code: "TRANSCRIBE_FAILED", retryable: true });
  });

  it("a stream without a done event is an error", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(sse([["meta", {}]]));
    await expect(
      speko.transcribe(new Uint8Array([1]), { mimeType: "audio/ogg", language: "en" }),
    ).rejects.toMatchObject({ code: "STREAM_ENDED" });
  });

  it("HTTP errors carry status, code and whether to retry", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(json(400, { error: "bad audio", code: "INVALID_AUDIO" }))
      .mockResolvedValueOnce(json(503, { error: "busy", code: "X" }))
      .mockResolvedValueOnce(
        json(402, { error: { code: "insufficient_credit", message: "top up" } }),
      );
    const opts = { mimeType: "audio/ogg", language: "en" };
    const a = await speko.transcribe(new Uint8Array([1]), opts).catch((e: SpekoError) => e);
    expect(a).toMatchObject({ status: 400, code: "INVALID_AUDIO", retryable: false });
    const b = await speko.transcribe(new Uint8Array([1]), opts).catch((e: SpekoError) => e);
    expect(b).toMatchObject({ status: 503, retryable: true });
    const c = await speko.transcribe(new Uint8Array([1]), opts).catch((e: SpekoError) => e);
    expect(c).toMatchObject({ status: 402, code: "insufficient_credit", message: "top up" });
  });

  it("a network failure or timeout is retryable", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("fetch failed"));
    const err = await speko
      .transcribe(new Uint8Array([1]), { mimeType: "audio/ogg", language: "en" })
      .catch((e: SpekoError) => e);
    expect(err).toMatchObject({ status: 0, retryable: true });
  });
});

describe("SpekoClient.synthesize", () => {
  it("pins the model's provider and reports the real audio format", async () => {
    let body: Record<string, unknown> = {};
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(new Uint8Array([0x49, 0x44, 0x33, 4]), {
        headers: { "Content-Type": "audio/mpeg", "X-Speko-Provider": "elevenlabs" },
      });
    });
    const a = await speko.synthesize("Hello", {
      language: "en",
      voice: "v1",
      model: "elevenlabs:eleven_flash_v2",
    });
    expect(a).toMatchObject({ format: "mp3", mimeType: "audio/mpeg", provider: "elevenlabs" });
    expect(body).toEqual({
      text: "Hello",
      intent: { language: "en" },
      voice: "v1",
      model: "elevenlabs:eleven_flash_v2",
      constraints: { allowedProviders: { tts: ["elevenlabs:eleven_flash_v2"] } },
    });
  });
});

describe("audioFormat", () => {
  const bytes = (s: string) => new Uint8Array([...s].map((c) => c.charCodeAt(0)));
  it("recognises OGG, mp3, WAV and raw audio", () => {
    expect(audioFormat(bytes("OggS\0\0"))).toBe("ogg");
    expect(audioFormat(bytes("ID3\x04"))).toBe("mp3");
    expect(audioFormat(new Uint8Array([0xff, 0xfb, 0x90]))).toBe("mp3");
    expect(audioFormat(bytes("RIFF\0\0\0\0WAVEfmt "))).toBe("wav");
    expect(audioFormat(new Uint8Array([1, 2, 3, 4]))).toBe("unknown"); // raw PCM
  });
});

describe("isEmptySpeech", () => {
  it("treats silence and filler sounds as empty, real words as speech", () => {
    for (const t of ["", "  ", "...", "Hmm.", "Uhm, um", "Mm-hmm"])
      expect(isEmptySpeech(t)).toBe(true);
    for (const t of ["hi", "SOL", "Abeg", "Ẹ jọ̀ọ́"]) expect(isEmptySpeech(t)).toBe(false);
  });
});

describe("isLatinScript", () => {
  it("accepts Pidgin, English and Yoruba with tone marks; rejects other alphabets", () => {
    for (const t of ["How you dey?", "Báwo ni Sàbí? Ẹ jọ̀ọ́", "₦200,000 SOL"])
      expect(isLatinScript(t)).toBe(true);
    for (const t of ["أفا أيدينا", "साबी दे हीर"]) expect(isLatinScript(t)).toBe(false);
  });
});

describe("WhatsAppClient.downloadMedia", () => {
  const wa = new WhatsAppClient({ token: "t", phoneNumberId: "111", graphVersion: "v27.0" });
  const MEDIA = "https://graph.facebook.com/v27.0/m1";

  it("gets a fresh URL once when the first one has expired (404)", async () => {
    const urls: string[] = [];
    let n = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      urls.push(url);
      if (url === MEDIA)
        return json(200, { url: `https://cdn.example/${++n}`, mime_type: "audio/ogg" });
      return url.endsWith("/1") ? new Response("gone", { status: 404 }) : new Response("OggS");
    });
    const m = await wa.downloadMedia("m1");
    expect(m.mimeType).toBe("audio/ogg");
    expect(new TextDecoder().decode(m.data)).toBe("OggS");
    expect(urls).toEqual([MEDIA, "https://cdn.example/1", MEDIA, "https://cdn.example/2"]);
  });

  it("refuses files that are too big, before downloading them", async () => {
    const spy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        json(200, { url: "https://cdn.example/1", file_size: MAX_MEDIA_BYTES + 1 }),
      );
    const err = await wa.downloadMedia("m1").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WhatsAppError);
    expect(err).toMatchObject({ status: 413 });
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
