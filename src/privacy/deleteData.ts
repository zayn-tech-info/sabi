// "Sabi, delete my data" (SABI_PLAN.md ISSUE-17). Handled by code, not by Claude, so it always
// works the same way. Two steps so it can't happen by mistake:
//   1. "delete my data"  → Sabi explains and asks for "YES DELETE" (event delete_requested).
//   2. "YES DELETE" within 10 minutes → the user row is deleted; the database removes their
//      messages, wallets, links, alerts, events and usage with it (ON DELETE CASCADE).
import type { Language } from "../brain/prompt";
import { trackEvent } from "../lib/events";

export const DELETE_CONFIRM_WINDOW_MS = 10 * 60_000;
export const DELETE_REQUESTED_EVENT = "delete_requested";

/** Lowercase, no accents (Yorùbá tone marks), no punctuation, single spaces. */
function normalize(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// Only a message that is just the command counts: "how do I delete my data?" goes to Claude, which
// explains the command instead.
const POLITE = "(?:(?:hey|hi|please|pls|abeg|biko|sabi|e jowo|jowo) )*";
const POLITE_END = "(?: (?:please|pls|abeg|now|sabi|jowo))*";
const EN_PCM = new RegExp(
  `^${POLITE}(?:i want (?:you )?to |i wan |make you |can you |help me )?` +
    `(?:delete|remove|erase|clear|wipe|comot|forget)(?: all)?(?: of)? my ` +
    `(?:data|account|info|information|details|records|tins|things)${POLITE_END}$`,
);
// Yorùbá: "pa data mi rẹ́" / "pa gbogbo data mi rẹ́" (erase my data), "yọ data mi kúrò" (remove).
const YO = new RegExp(
  `^${POLITE}(?:pa (?:gbogbo )?(?:data|alaye|akosile) mi(?: re)?|yo (?:gbogbo )?(?:data|alaye) mi(?: kuro)?)${POLITE_END}$`,
);

export function isDeleteRequest(text: string | undefined): boolean {
  if (!text || text.length > 80) return false;
  const t = normalize(text);
  return EN_PCM.test(t) || YO.test(t);
}

export function isDeleteConfirm(text: string | undefined): boolean {
  if (!text || text.length > 30) return false;
  return normalize(text) === "yes delete";
}

export const DELETE_CONFIRM_PROMPT: Record<Language, string> = {
  pcm:
    "You wan make Sabi delete everything wey e get about you? Your messages, wallets wey you link, " +
    "links and price alerts go comot, and Sabi no fit bring am back.\n\n" +
    "Reply *YES DELETE* within 10 minutes to confirm. If you no want, just ignore this message.",
  en:
    "Do you want Sabi to delete everything it has about you? Your messages, linked wallets, links " +
    "and price alerts will be gone, and Sabi can't bring them back.\n\n" +
    "Reply *YES DELETE* within 10 minutes to confirm. To keep your data, just ignore this message.",
  yo:
    "Ṣé o fẹ́ kí Sabi pa gbogbo ohun tó ní nípa rẹ rẹ́? Àwọn ìfiránṣẹ́ rẹ, wallet tí o so pọ̀, " +
    "link àti price alert rẹ máa lọ, Sabi kò sì ní lè dá wọn padà.\n\n" +
    "Fi *YES DELETE* dáhùn láàrin ìṣẹ́jú mẹ́wàá láti jẹ́rìí sí i. Tí o kò bá fẹ́, má ṣe nǹkan kan.",
};

export const DATA_DELETED_REPLY: Record<Language, string> = {
  pcm:
    "Done ✅ Sabi don delete all your data. Your wallet and your money no change: na only wetin " +
    "Sabi save about you comot.\n\nIf you send message again, Sabi go start fresh with you.",
  en:
    "Done ✅ Sabi has deleted all your data. Your wallet and your money are untouched: only what " +
    "Sabi saved about you is gone.\n\nIf you message again, Sabi will start fresh.",
  yo:
    "Ó ti parí ✅ Sabi ti pa gbogbo data rẹ rẹ́. Wallet àti owó rẹ kò yípadà: ohun tí Sabi fi " +
    "pamọ́ nípa rẹ nìkan ló lọ.\n\nTí o bá tún kọ̀wé, Sabi máa bẹ̀rẹ̀ tuntun pẹ̀lú rẹ.",
};

export const NO_DELETE_PENDING_REPLY: Record<Language, string> = {
  pcm: "Nothing dey wait to delete. If you wan make Sabi delete your data, send *delete my data* first.",
  en: "There's no delete request waiting. To delete your data, send *delete my data* first.",
  yo: "Kò sí ìbéèrè ìparẹ́ kankan tó ń dúró. Tí o bá fẹ́ kí Sabi pa data rẹ rẹ́, kọ́kọ́ fi *delete my data* ránṣẹ́.",
};

/** Did this user send "delete my data" in the last 10 minutes? */
export async function hasPendingDelete(
  db: D1Database,
  userId: string,
  now = Date.now(),
): Promise<boolean> {
  const row = await db
    .prepare(
      "SELECT 1 AS ok FROM events WHERE user_id = ? AND name = ? AND created_at >= ? LIMIT 1",
    )
    .bind(userId, DELETE_REQUESTED_EVENT, now - DELETE_CONFIRM_WINDOW_MS)
    .first<{ ok: number }>();
  return !!row;
}

/**
 * Deletes the user and everything linked to them. web_sessions and the rate-limit row have no
 * cascade, so they go first, in the same batch (one transaction).
 */
export async function deleteUserData(
  db: D1Database,
  userId: string,
  channel: "whatsapp" | "telegram" | "web",
): Promise<void> {
  await db.batch([
    db.prepare("DELETE FROM web_sessions WHERE user_id = ?").bind(userId),
    db.prepare("DELETE FROM rate_limits WHERE key = ?").bind(`user:${userId}`),
    db.prepare("DELETE FROM users WHERE id = ?").bind(userId),
  ]);
  // Counted for the stats, but with no user id: nothing links it back to the person.
  await trackEvent(db, "data_deleted", { props: { channel } });
}

export type DeleteStep =
  | { step: "ask"; reply: string }
  | { step: "deleted"; reply: string }
  | { step: "nothing_pending"; reply: string };

/**
 * Checks a message for the delete commands. Returns null for any other message. On "ask" the
 * caller sends the reply and records the delete_requested event (with the user id). On "deleted"
 * the data is already gone: the caller sends the goodbye but must not store anything.
 */
export async function handleDeleteCommand(
  db: D1Database,
  userId: string,
  text: string | undefined,
  lang: Language,
  channel: "whatsapp" | "telegram" | "web",
  now = Date.now(),
): Promise<DeleteStep | null> {
  if (isDeleteRequest(text)) return { step: "ask", reply: DELETE_CONFIRM_PROMPT[lang] };
  if (!isDeleteConfirm(text)) return null;
  if (!(await hasPendingDelete(db, userId, now))) {
    return { step: "nothing_pending", reply: NO_DELETE_PENDING_REPLY[lang] };
  }
  await deleteUserData(db, userId, channel);
  return { step: "deleted", reply: DATA_DELETED_REPLY[lang] };
}
