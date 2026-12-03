// Detects wallet secrets people might paste by mistake: a seed phrase ("12 secret words")
// or a private key. Sabi must never store them and must warn the user strongly.
import { wordlist } from "@scure/bip39/wordlists/english.js";
import { base58Decode } from "./solana";

export type SecretKind = "seed_phrase" | "private_key";
export interface SecretMatch {
  kind: SecretKind;
  start: number;
  end: number;
}

const BIP39 = new Set(wordlist);
const MIN_SEED_WORDS = 12;

/** Finds seed phrases and private keys in a message. */
export function detectSecrets(text: string): SecretMatch[] {
  if (!text) return [];
  return [...findSeedPhrases(text), ...findPrivateKeys(text)].sort((a, b) => a.start - b.start);
}

export function containsSecret(text: string): boolean {
  return detectSecrets(text).length > 0;
}

/** Replaces every detected secret with "[hidden by Sabi]". */
export function redactSecrets(text: string): string {
  const matches = detectSecrets(text);
  if (!matches.length) return text;
  let out = "";
  let pos = 0;
  for (const m of matches) {
    if (m.start < pos) continue; // overlapping match
    out += text.slice(pos, m.start) + "[hidden by Sabi]";
    pos = m.end;
  }
  return out + text.slice(pos);
}

/**
 * A run of 12+ consecutive BIP39 words is treated as a seed phrase. Normal sentences break the run
 * quickly because common words like "the", "is", "what", "my", "na" are not in the BIP39 list.
 * Separators allowed inside a run: spaces, newlines, commas, numbering like "1." or "2)",
 * and list bullets like "•", "-" or "*".
 */
function findSeedPhrases(text: string): SecretMatch[] {
  const out: SecretMatch[] = [];
  const tokens = [...text.matchAll(/[A-Za-z]+|\d+[.)]?|[^\sA-Za-z\d]+/g)];
  let runStart = -1;
  let runEnd = -1;
  let count = 0;
  const close = () => {
    if (count >= MIN_SEED_WORDS) out.push({ kind: "seed_phrase", start: runStart, end: runEnd });
    count = 0;
    runStart = -1;
  };
  for (const t of tokens) {
    const word = t[0];
    if (/^[A-Za-z]+$/.test(word)) {
      if (BIP39.has(word.toLowerCase())) {
        if (count === 0) runStart = t.index;
        count++;
        runEnd = t.index + word.length;
      } else close();
    } else if (/^(\d+[.)]?|[,;:\-–—•·◦▪‣●○*]+)$/.test(word)) {
      // numbering, commas and bullets between words don't break the run
    } else close();
  }
  close();
  return out;
}

function findPrivateKeys(text: string): SecretMatch[] {
  const out: SecretMatch[] = [];

  // Phantom "export private key": base58 that decodes to 64 bytes.
  for (const m of text.matchAll(/[1-9A-HJ-NP-Za-km-z]{80,90}/g)) {
    if (insideUrl(text, m.index)) continue; // e.g. solscan.io/tx/<signature> is a public transaction id
    if (base58Decode(m[0])?.length === 64)
      out.push({ kind: "private_key", start: m.index, end: m.index + m[0].length });
  }

  // solana-keygen file: a JSON array of 64 numbers (0–255).
  for (const m of text.matchAll(/\[\s*\d{1,3}(?:\s*,\s*\d{1,3}){63}\s*\]/g)) {
    const nums = m[0]
      .slice(1, -1)
      .split(",")
      .map((n) => Number(n.trim()));
    if (nums.length === 64 && nums.every((n) => n >= 0 && n <= 255)) {
      out.push({ kind: "private_key", start: m.index, end: m.index + m[0].length });
    }
  }
  return out;
}

/** True when the base58 string at `index` is part of a link (any whitespace ends the link). */
function insideUrl(text: string, index: number): boolean {
  const prefix = /\S*$/.exec(text.slice(0, index))?.[0] ?? "";
  return /https?:\/\/|\/tx\/|\.io\/|\.com\//i.test(prefix);
}
