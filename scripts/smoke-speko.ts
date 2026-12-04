// Live smoke test for Speko speech to text (voice notes in). SPEKO_API_KEY lives only in Cloudflare,
// so this sends a short WhatsApp-style OGG/Opus clip (test/fixtures/speko/voice.ogg: synthetic
// speech, no real person) to the locked route POST /admin/speko/stt and checks the transcript.
// Costs a fraction of a cent.
//
//   ADMIN_TOKEN=... npm run smoke:speko
//   (cloud dev session: also set NODE_USE_ENV_PROXY=1 so Node's fetch uses the proxy)
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SAID = "Sabi dey here. Solana price na two hundred thousand naira today.";

const token = process.env.ADMIN_TOKEN;
if (!token) {
  console.error("Set ADMIN_TOKEN (the same value as the Worker's ADMIN_TOKEN secret).");
  process.exit(1);
}
const base = process.env.SABI_URL ?? "https://sabi.gift-card-balance-checker.workers.dev";
const clip = readFileSync(
  join(fileURLToPath(import.meta.url), "../../test/fixtures/speko/voice.ogg"),
);

/** Share of the words said that the transcript got right (numbers may come back as digits). */
function wordMatch(expected: string, heard: string): number {
  const words = (s: string) => s.toLowerCase().match(/[a-z]+/g) ?? [];
  const got = new Set(words(heard));
  const want = words(expected).filter((w) => !["two", "hundred", "thousand"].includes(w));
  return want.filter((w) => got.has(w)).length / want.length;
}

let failures = 0;
for (const [name, query] of [
  ["as Sabi sends it (multilingual)", "language=yo&sttLanguage=auto&keywords=1"],
  ["fallback route (English)", "language=en&keywords=1"],
] as const) {
  const res = await fetch(new URL(`/admin/speko/stt?${query}`, base), {
    method: "POST",
    headers: { "x-sabi-admin-token": token, "Content-Type": "audio/ogg; codecs=opus" },
    body: clip,
  });
  if (res.status === 404 || res.status === 401) {
    console.error(
      `Smoke route answered ${res.status}: is ADMIN_TOKEN set in Cloudflare and correct?`,
    );
    process.exit(1);
  }
  const body = (await res.json().catch(() => ({}))) as {
    text?: string;
    provider?: string;
    model?: string;
    ms?: number;
    error?: string;
    code?: string;
  };
  const score = body.text ? wordMatch(SAID, body.text) : 0;
  const ok = res.ok && score >= 0.7;
  if (!ok) failures++;
  console.log(
    `${ok ? "✅" : "❌"} ${name.padEnd(34)} ` +
      (body.text
        ? `${Math.round(score * 100)}% "${body.text}" (${body.provider}/${body.model}, ${body.ms} ms)`
        : `${res.status} ${body.code ?? ""} ${body.error ?? ""}`),
  );
}
console.log(failures ? "\nSpeko speech to text failed" : "\nSpeko speech to text works");
process.exit(failures ? 1 : 0);
