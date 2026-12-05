// Fixed replies (no Claude involved), in Sabi's three languages: Pidgin, English and Yoruba.
// They use the user's saved language, else Pidgin.
import type { Language } from "../brain/prompt";

type Texts = Record<Language, string>;

const SECRET: Texts = {
  pcm:
    "⚠️ Abeg STOP! Never send your 12 secret words or private key to anybody, not even Sabi. " +
    "I no save am, I don hide am.\n\n" +
    "Anybody wey get those words fit take all your money. To be safe, open Phantom, " +
    "create a NEW wallet and move your money there now.\n\n" +
    "Sabi will never ask you for them.",
  en:
    "⚠️ Please STOP! Never send your 12 secret words or private key to anyone, not even Sabi. " +
    "I didn't save it, and I've hidden it.\n\n" +
    "Anyone who has those words can take all your money. To be safe, open Phantom, " +
    "create a NEW wallet and move your money there now.\n\n" +
    "Sabi will never ask you for them.",
  yo:
    "⚠️ Ẹ DÚRÓ! Ẹ má ṣe fi ọ̀rọ̀ àṣírí 12 yín tàbí private key ránṣẹ́ sí ẹnikẹ́ni, kódà Sabi. " +
    "Mi ò fi pamọ́, mo ti fi bò.\n\n" +
    "Ẹnikẹ́ni tó bá ní àwọn ọ̀rọ̀ yẹn lè gba gbogbo owó yín. Kí ẹ lè wà láìléwu, ẹ ṣí Phantom, " +
    "ẹ ṣe wallet TUNTUN kí ẹ sì gbé owó yín lọ síbẹ̀ báyìí.\n\n" +
    "Sabi kò ní béèrè wọn lọ́wọ́ yín láéláé.",
};

const UNSUPPORTED: Texts = {
  pcm: "I fit only read text messages and voice notes for now 🙏 Ask me about your wallet, coin prices, or if a coin na scam.",
  en: "I can only read text messages and voice notes for now 🙏 Ask me about your wallet, coin prices, or whether a coin looks like a scam.",
  yo: "Ọ̀rọ̀ tí a kọ àti ohùn nìkan ni mo lè kà fún báyìí 🙏 Ẹ bi mí nípa wallet yín, iye owó coin, tàbí bóyá coin kan jẹ́ jìbìtì.",
};

const BUSY: Texts = {
  pcm: "Sabi web chat don reach today's limit 🙏 Try again tomorrow, or chat with Sabi on WhatsApp.",
  en: "Sabi's web chat has reached today's limit 🙏 Please try again tomorrow, or chat with Sabi on WhatsApp.",
  yo: "Ìwíregbè Sabi lórí wẹ́ẹ̀bù ti dé òpin rẹ̀ fún òní 🙏 Ẹ gbìyànjú lọ́la, tàbí ẹ bá Sabi sọ̀rọ̀ lórí WhatsApp.",
};

const CAPPED: Texts = {
  pcm: "You don reach today's limit for chats with Sabi 🙏 Come back tomorrow and we go continue.",
  en: "You've reached today's chat limit with Sabi 🙏 Come back tomorrow and we'll carry on.",
  yo: "Ẹ ti dé òpin ìwíregbè yín pẹ̀lú Sabi fún òní 🙏 Ẹ padà wá lọ́la kí a tẹ̀síwájú.",
};

/** Sent when someone pastes a seed phrase or private key. Sabi never stores it. */
export function secretWarning(lang: Language = "pcm"): string {
  return SECRET[lang];
}

/** Stickers, images, locations and other things Sabi can't read. */
export function unsupportedReply(lang: Language = "pcm"): string {
  return UNSUPPORTED[lang];
}

/** Over the per-user (or per-IP) message limit. */
export function slowDownReply(retryAfterMs: number, lang: Language = "pcm"): string {
  const minutes = Math.max(1, Math.ceil(retryAfterMs / 60_000));
  if (lang === "en") {
    return `Please slow down a little 🙏 You've sent a lot of messages. Try again in ${minutes} min.`;
  }
  if (lang === "yo") {
    return `Ẹ jọ̀ọ́, ẹ dín ìyára kù díẹ̀ 🙏 Ẹ ti fi ọ̀pọ̀ ọ̀rọ̀ ránṣẹ́. Ẹ gbìyànjú lẹ́ẹ̀kan sí i ní ìṣẹ́jú ${minutes}.`;
  }
  return `Abeg, slow down small 🙏 You don send plenty messages. Try again in ${minutes} min.`;
}

/** The web chat's daily limit (all visitors together) is used up. */
export function busyReply(lang: Language = "pcm"): string {
  return BUSY[lang];
}

/** The user used up today's Claude token budget (DAILY_TOKEN_CAP). */
export function capReply(lang: Language = "pcm"): string {
  return CAPPED[lang];
}
