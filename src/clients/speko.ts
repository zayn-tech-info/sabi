// Speko voice client (speech to text and text to speech). Docs: https://docs.speko.ai
// Speko Platform API (api.speko.dev, Authorization: Bearer sk_...):
// - POST /v1/transcribe: raw audio in (WhatsApp OGG/Opus voice notes work), SSE events out.
// - POST /v1/synthesize: JSON in, the provider's own audio format out. Tested 2026-12-03: most
//   providers return raw PCM, which WhatsApp can't play; ElevenLabs (mp3) needs a Speko top-up.
//   Not used yet: Sabi answers voice notes in text for now.
// Plain fetch, no SDK: it is two calls, and this keeps the Worker small.
import { requireSecrets } from "../lib/config";

export interface SpekoConfig {
  apiKey: string;
  platformUrl?: string;
  timeoutMs?: number;
}

export class SpekoError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
    private readonly serverRetryable?: boolean,
  ) {
    super(message);
    this.name = "SpekoError";
  }
  /** Worth trying again later: network/timeout, rate limit, server error, or Speko says so. */
  get retryable(): boolean {
    if (this.serverRetryable !== undefined) return this.serverRetryable;
    return this.status === 0 || this.status === 429 || this.status >= 500;
  }
}

export interface Transcript {
  text: string;
  provider: string;
  model: string;
  confidence: number | null;
  ms: number;
  warnings?: string[];
}

export interface SpeechAudio {
  data: Uint8Array;
  /** As Speko labels it (Content-Type). */
  mimeType: string;
  /** What the bytes actually are, from their first bytes. */
  format: AudioFormat;
  provider: string;
  model: string;
  ms: number;
}

export type AudioFormat = "ogg" | "mp3" | "wav" | "unknown";

export interface TranscribeOptions {
  /** e.g. "audio/ogg; codecs=opus" (WhatsApp voice notes). */
  mimeType: string;
  /** Routing language, e.g. "en" or "yo". */
  language: string;
  /** What Speko's router should favour when it picks the speech model (default "balanced"). */
  optimizeFor?: "balanced" | "accuracy" | "latency" | "cost";
  /** Pin a model, e.g. "openai:gpt-4o-transcribe". */
  model?: string;
  /** Provider-level language override: a BCP-47 tag or "auto". */
  sttLanguage?: string;
  /** Words to listen for (vocabulary bias). */
  keywords?: string[];
}

export interface SynthesizeOptions {
  language: string;
  voice?: string;
  /** "provider:model", e.g. "elevenlabs:eleven_flash_v2". Pins that provider. */
  model?: string;
  /** Speaking style, for models that take it (e.g. OpenAI gpt-4o-mini-tts). */
  instructions?: string;
  /** Let Speko read numbers, money and symbols the spoken way. */
  spokenForm?: boolean;
}

export class SpekoClient {
  private readonly platform: string;
  private readonly timeoutMs: number;

  constructor(private readonly config: SpekoConfig) {
    this.platform = (config.platformUrl ?? "https://api.speko.dev").replace(/\/$/, "");
    this.timeoutMs = config.timeoutMs ?? 20_000;
  }

  /** Speech to text. Reads Speko's event stream and returns the final transcript. */
  async transcribe(audio: ArrayBuffer | Uint8Array, opts: TranscribeOptions): Promise<Transcript> {
    const started = Date.now();
    const sttOptions = {
      ...(opts.sttLanguage ? { language: opts.sttLanguage } : {}),
      ...(opts.keywords?.length ? { keywords: opts.keywords } : {}),
    };
    const headers: Record<string, string> = {
      "Content-Type": opts.mimeType,
      "X-Speko-Intent": JSON.stringify({
        language: opts.language,
        ...(opts.optimizeFor ? { optimizeFor: opts.optimizeFor } : {}),
      }),
      Accept: "text/event-stream",
    };
    if (opts.model)
      headers["X-Speko-Constraints"] = JSON.stringify({ allowedProviders: { stt: [opts.model] } });
    if (Object.keys(sttOptions).length) headers["X-Speko-Stt-Options"] = JSON.stringify(sttOptions);

    const res = await this.fetch(`${this.platform}/v1/transcribe`, {
      method: "POST",
      headers,
      body: audio,
    });
    const events = parseSse(await res.text());
    const error = events.find((e) => e.event === "error");
    if (error) {
      const d = error.data as { error?: string; code?: string; retryable?: boolean };
      throw new SpekoError(d.error ?? "Transcription failed", 200, d.code, d.retryable);
    }
    const done = events.find((e) => e.event === "done")?.data as
      | {
          text?: string;
          provider?: string;
          model?: string;
          confidence?: number | null;
          warnings?: string[];
        }
      | undefined;
    if (!done || typeof done.text !== "string") {
      throw new SpekoError("Transcription ended without a result", 502, "STREAM_ENDED");
    }
    return {
      text: done.text.trim(),
      provider: done.provider ?? "unknown",
      model: done.model ?? "unknown",
      confidence: done.confidence ?? null,
      ms: Date.now() - started,
      ...(done.warnings?.length ? { warnings: done.warnings } : {}),
    };
  }

  /** Text to speech (Platform). The format is the provider's own: check `format`. */
  async synthesize(text: string, opts: SynthesizeOptions): Promise<SpeechAudio> {
    const started = Date.now();
    const body: Record<string, unknown> = { text, intent: { language: opts.language } };
    if (opts.voice) body.voice = opts.voice;
    if (opts.model) {
      body.model = opts.model;
      body.constraints = { allowedProviders: { tts: [opts.model] } };
    }
    if (opts.instructions) body.instructions = opts.instructions;
    if (opts.spokenForm) body.spokenForm = true;
    const res = await this.fetch(`${this.platform}/v1/synthesize`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = new Uint8Array(await res.arrayBuffer());
    return {
      data,
      mimeType: res.headers.get("content-type") ?? "application/octet-stream",
      format: audioFormat(data),
      provider: res.headers.get("x-speko-provider") ?? "unknown",
      model: res.headers.get("x-speko-model") ?? "unknown",
      ms: Date.now() - started,
    };
  }

  private async fetch(url: string, init: RequestInit): Promise<Response> {
    let res: Response;
    try {
      res = await fetch(url, {
        ...init,
        headers: {
          ...(init.headers as Record<string, string>),
          Authorization: `Bearer ${this.config.apiKey}`,
        },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      const timeout =
        err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
      throw new SpekoError(timeout ? "Speko timed out" : "Network error", 0);
    }
    if (!res.ok) throw await errorFrom(res);
    return res;
  }
}

/** Errors are { error, code, retryable? } (some Speko APIs nest them: { error: { code, message, retryable } }). */
async function errorFrom(res: Response): Promise<SpekoError> {
  const text = await res.text().catch(() => "");
  try {
    const j = JSON.parse(text) as {
      error?: string | { code?: string; message?: string; retryable?: boolean };
      code?: string;
      retryable?: boolean;
    };
    if (j.error && typeof j.error === "object") {
      return new SpekoError(
        j.error.message ?? "Speko error",
        res.status,
        j.error.code,
        j.error.retryable,
      );
    }
    return new SpekoError(j.error ?? "Speko error", res.status, j.code, j.retryable);
  } catch {
    return new SpekoError(`Speko error ${res.status}`, res.status);
  }
}

export interface SseEvent {
  event: string;
  data: unknown;
}

/** Parses a whole Server-Sent Events body ("event: x\ndata: {...}\n\n" blocks). */
export function parseSse(body: string): SseEvent[] {
  const out: SseEvent[] = [];
  for (const block of body.replace(/\r\n/g, "\n").split("\n\n")) {
    if (!block.trim()) continue;
    let event = "message";
    const data: string[] = [];
    for (const line of block.split("\n")) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
    }
    const raw = data.join("\n");
    let parsed: unknown = raw;
    try {
      parsed = JSON.parse(raw);
    } catch {
      // keep as text
    }
    out.push({ event, data: parsed });
  }
  return out;
}

/** What audio the bytes really are (Speko may label them loosely). */
export function audioFormat(b: Uint8Array): AudioFormat {
  const ascii = (i: number, s: string) => [...s].every((ch, k) => b[i + k] === ch.charCodeAt(0));
  if (b.length >= 4 && ascii(0, "OggS")) return "ogg";
  if (b.length >= 3 && ascii(0, "ID3")) return "mp3";
  if (b.length >= 2 && b[0] === 0xff && (b[1]! & 0xe0) === 0xe0) return "mp3";
  if (b.length >= 12 && ascii(0, "RIFF") && ascii(8, "WAVE")) return "wav";
  return "unknown";
}

export function spekoFromEnv(env: Env): SpekoClient {
  const { SPEKO_API_KEY } = requireSecrets(env, ["SPEKO_API_KEY"]);
  return new SpekoClient({ apiKey: SPEKO_API_KEY });
}
