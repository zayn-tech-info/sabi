// Voice notes in (ISSUE-10): download the WhatsApp voice note and turn it into text with Speko.
// Sabi answers in text for now: Speko's spoken audio comes back in a format WhatsApp can't play
// (raw PCM), and the mp3 voices (ElevenLabs) need a Speko top-up.
import type { Language } from "../brain/prompt";
import { SpekoError, spekoFromEnv } from "../clients/speko";
import { WhatsAppError, type WhatsAppClient } from "../clients/whatsapp";
import type { InboundJob } from "../queue/types";

/** Words people say to Sabi that a speech model may not know (vocabulary hint). */
export const STT_KEYWORDS = [
  "Sabi",
  "Solana",
  "SOL",
  "USDC",
  "USDT",
  "BONK",
  "naira",
  "Phantom",
  "Jupiter",
  "wallet",
];

/** Sent when a voice note can't be understood (plan Section 3.6). */
export const NOT_HEARD_REPLY: Record<Language, string> = {
  pcm: "Abeg, I no hear well 🙏 Fit type am or send the voice again?",
  en: "Sorry, I couldn't hear that well 🙏 Can you type it, or send the voice note again?",
  yo: "Ẹ jọ̀ọ́, mi ò gbọ́ ọ dáadáa 🙏 Ẹ lè kọ ọ́, tàbí kí ẹ tún ohùn náà fi ránṣẹ́?",
};

export type VoiceFailure = "no_media" | "too_large" | "download" | "speech_to_text" | "empty";

export class VoiceError extends Error {
  constructor(
    readonly reason: VoiceFailure,
    readonly detail?: string,
  ) {
    super(`Voice note not understood: ${reason}`);
    this.name = "VoiceError";
  }
}

export interface VoiceTranscript {
  text: string;
  ms: number;
  provider: string;
}

/**
 * Downloads the voice note and transcribes it. `language` is the user's saved language: Yoruba
 * speakers get a Yoruba hint; Pidgin and English both use "en" (Pidgin is English-based, and
 * "auto" was worse in testing: it wrote English speech in Hindi script).
 */
export async function transcribeVoiceNote(
  env: Env,
  client: WhatsAppClient,
  job: InboundJob,
  language: Language | null,
): Promise<VoiceTranscript> {
  if (!job.mediaId) throw new VoiceError("no_media");
  const started = Date.now();
  let media: { data: ArrayBuffer; mimeType: string };
  try {
    media = await client.downloadMedia(job.mediaId);
  } catch (err) {
    const tooLarge = err instanceof WhatsAppError && err.status === 413;
    throw new VoiceError(
      tooLarge ? "too_large" : "download",
      err instanceof WhatsAppError ? String(err.status) : undefined,
    );
  }
  let text: string;
  let provider: string;
  try {
    const t = await spekoFromEnv(env).transcribe(media.data, {
      mimeType: job.mimeType ?? media.mimeType,
      language: language === "yo" ? "yo" : "en",
      keywords: STT_KEYWORDS,
    });
    text = t.text;
    provider = `${t.provider}/${t.model}`;
  } catch (err) {
    throw new VoiceError(
      "speech_to_text",
      err instanceof SpekoError ? `${err.status}/${err.code ?? "-"}` : undefined,
    );
  }
  if (isEmptySpeech(text)) throw new VoiceError("empty");
  return { text, ms: Date.now() - started, provider };
}

/** Nothing said: no words, or only sounds like "uhm", "hmm". */
export function isEmptySpeech(text: string): boolean {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return words.every((w) => /^(u+h+m*|u+m+|h+m+|m+|a+h+|e+h+|o+h+)$/.test(w));
}
