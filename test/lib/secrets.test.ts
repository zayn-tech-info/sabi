import { generateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import { describe, expect, it } from "vitest";
import { containsSecret, detectSecrets, redactSecrets } from "../../src/lib/secrets";
import { base58Encode, randomBytes } from "./base58";

// Public BIP39 test vector (from the BIP39 spec). It is NOT a real wallet: never use it to hold money.
const TEST_VECTOR_12 = `${"abandon ".repeat(11)}about`;
const TEST_VECTOR_24 = `${"abandon ".repeat(23)}art`;

describe("seed phrases (12/24 secret words)", () => {
  it("detects the public 12- and 24-word test vectors", () => {
    expect(detectSecrets(TEST_VECTOR_12)).toEqual([
      { kind: "seed_phrase", start: 0, end: TEST_VECTOR_12.length },
    ]);
    expect(detectSecrets(TEST_VECTOR_24)[0]?.kind).toBe("seed_phrase");
  });

  it("detects freshly generated phrases (made at test time, never saved)", () => {
    for (const strength of [128, 256]) {
      for (let i = 0; i < 10; i++)
        expect(containsSecret(generateMnemonic(wordlist, strength))).toBe(true);
    }
  });

  it("detects phrases with capitals, numbering, commas and new lines", () => {
    const words = generateMnemonic(wordlist).split(" ");
    const numbered = words.map((w, i) => `${i + 1}. ${w.toUpperCase()}`).join("\n");
    const commas = words.join(", ");
    expect(containsSecret(`my words be:\n${numbered}\nabeg help`)).toBe(true);
    expect(containsSecret(`Here: ${commas}.`)).toBe(true);
  });

  it("detects phrases written as a bullet list", () => {
    const words = generateMnemonic(wordlist).split(" ");
    expect(containsSecret(words.map((w) => `• ${w}`).join("\n"))).toBe(true);
    expect(containsSecret(words.map((w) => `- ${w}`).join("\n"))).toBe(true);
    expect(containsSecret(words.map((w) => `* ${w}`).join("\n"))).toBe(true);
  });

  it("ignores normal Pidgin and English messages", () => {
    const normal = [
      "hi",
      "How much my wallet worth for naira?",
      "Abeg check this coin for me, e be scam?",
      "I wan swap 0.1 SOL to USDC",
      "abandon",
      "please check this coin for me, is it a scam or a real project with a good team and a real future",
      "Wetin be the price of bonk today? I hear say e go pump",
      "I want to buy more coins when the market drops but I am not sure about the right time",
    ];
    for (const text of normal) expect(containsSecret(text), text).toBe(false);
  });

  it("does not flag 11 words", () => {
    const eleven = generateMnemonic(wordlist).split(" ").slice(0, 11).join(" ");
    expect(containsSecret(eleven)).toBe(false);
  });
});

describe("private keys", () => {
  it("detects a Phantom-style private key (base58, 64 bytes)", () => {
    const key = base58Encode(randomBytes(64)); // random, made at test time
    expect(detectSecrets(`my key: ${key}`)).toEqual([
      { kind: "private_key", start: 8, end: 8 + key.length },
    ]);
  });

  it("detects a key after a tab, even if a link comes earlier on the line", () => {
    const key = base58Encode(randomBytes(64));
    expect(containsSecret(`https://solscan.io/account\t${key}`)).toBe(true);
  });

  it("detects a solana-keygen JSON key (64 numbers)", () => {
    const json = JSON.stringify([...randomBytes(64)]);
    expect(detectSecrets(json)[0]?.kind).toBe("private_key");
    expect(containsSecret(json.replace(/,/g, ", "))).toBe(true);
  });

  it("ignores a wallet address, a transaction link and short number lists", () => {
    const address = base58Encode(randomBytes(32));
    const signature = base58Encode(randomBytes(64));
    expect(containsSecret(`send to ${address}`)).toBe(false);
    expect(containsSecret(`https://solscan.io/tx/${signature}`)).toBe(false);
    expect(containsSecret(`see\thttps://solscan.io/tx/${signature}`)).toBe(false);
    expect(containsSecret("[1, 2, 3]")).toBe(false);
    expect(containsSecret(JSON.stringify([...randomBytes(32)]))).toBe(false);
  });
});

describe("redactSecrets", () => {
  it("hides the secret and keeps the rest of the message", () => {
    const phrase = generateMnemonic(wordlist);
    // Words next to the phrase that are also BIP39 words ("thank", "you") get hidden too: that is the safe side.
    const out = redactSecrets(`Abeg see my words: ${phrase} abeg o`);
    expect(out).toBe("Abeg see my words: [hidden by Sabi] abeg o");
    for (const w of phrase.split(" ")) expect(out.split(/\s+/)).not.toContain(w);
  });

  it("hides keys too, and leaves clean text alone", () => {
    const key = base58Encode(randomBytes(64));
    expect(redactSecrets(`key ${key}`)).toBe("key [hidden by Sabi]");
    expect(redactSecrets("hi Sabi")).toBe("hi Sabi");
  });
});
