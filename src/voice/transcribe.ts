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
  // Common Pidgin words, so they aren't heard as English ("dey" as "day").
  "dey",
  "wetin",
  "abeg",
  "how far",
  "una",
  "wahala",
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
 * How Sabi asks Speko to transcribe, best first (tested on real Pidgin, English and Yoruba voice
 * notes, 2026-12-04). Speko picks the speech model from the routing language and ignores model pins:
 * - "yo" routes to ElevenLabs Scribe, a multilingual model; with sttLanguage "auto" it detects the
 *   language itself. It was the most accurate for all three languages (Pidgin "how you dey", real
 *   Yoruba with tone marks) and the fastest (0.4-2 s).
 * - "en" routes to AssemblyAI (4-8 s, writes Pidgin as English, can't do Yoruba): the fallback.
 * The reply language is then detected from the transcript by the brain, as for typed messages.
 */
export const STT_ROUTES: { language: string; sttLanguage?: string }[] = [
  { language: "yo", sttLanguage: "auto" },
  { language: "en" },
];

/** Downloads the voice note and transcribes it (falling back to the next route on failure). */
export async function transcribeVoiceNote(
  env: Env,
  client: WhatsAppClient,
  job: InboundJob,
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
  const speko = spekoFromEnv(env);
  let failure: VoiceError = new VoiceError("speech_to_text");
  for (const route of STT_ROUTES) {
    try {
      const t = await speko.transcribe(media.data, {
        mimeType: job.mimeType ?? media.mimeType,
        ...route,
        keywords: STT_KEYWORDS,
      });
      if (isEmptySpeech(t.text)) {
        failure = new VoiceError("empty");
        continue;
      }
      // Auto-detect can mistake unclear speech for another script (Arabic, Hindi…): try the next.
      if (!isLatinScript(t.text)) {
        failure = new VoiceError("speech_to_text", "wrong_script");
        continue;
      }
      return { text: t.text, ms: Date.now() - started, provider: `${t.provider}/${t.model}` };
    } catch (err) {
      failure = new VoiceError(
        "speech_to_text",
        err instanceof SpekoError ? `${err.status}/${err.code ?? "-"}` : undefined,
      );
    }
  }
  throw failure;
}

/** Pidgin, English and Yoruba are all written in Latin letters (Yoruba with tone marks). */
export function isLatinScript(text: string): boolean {
  const letters = text.match(/\p{L}/gu) ?? [];
  return letters.every((ch) => /\p{Script=Latin}/u.test(ch));
}

/** Nothing said: no words, or only sounds like "uhm", "hmm". */
export function isEmptySpeech(text: string): boolean {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return words.every((w) => /^(u+h+m*|u+m+|h+m+|m+|a+h+|e+h+|o+h+)$/.test(w));
}
