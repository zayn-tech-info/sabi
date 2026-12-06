// Turns a WhatsApp Cloud API webhook payload into a simple list of incoming messages.
// Delivery/read "statuses" are ignored. Unknown or broken shapes return [] instead of throwing.

export type InboundKind = "text" | "audio" | "interactive" | "unsupported";

export interface InboundMessage {
  waMessageId: string;
  /** Sender's WhatsApp id (their phone number). Never log this. */
  from: string;
  /** The sender's WhatsApp profile name, if Meta sent it. */
  name?: string;
  /** Unix seconds, as sent by Meta. */
  timestamp: number;
  kind: InboundKind;
  text?: string;
  mediaId?: string;
  mimeType?: string;
  /** Audio only: true when recorded with WhatsApp's mic button (a voice note). */
  voice?: boolean;
  /** For button / list replies: the id of the option the user tapped. */
  replyId?: string;
  /** The original WhatsApp message type (e.g. "image", "sticker") when kind is "unsupported". */
  rawType?: string;
  /** Forwarded from another chat (WhatsApp's "Forwarded" label): someone else wrote it. */
  forwarded?: boolean;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

export function parseWebhook(payload: unknown): InboundMessage[] {
  if (!isObj(payload) || payload.object !== "whatsapp_business_account") return [];
  const out: InboundMessage[] = [];

  for (const entry of arr(payload.entry)) {
    if (!isObj(entry)) continue;
    for (const change of arr(entry.changes)) {
      if (!isObj(change) || change.field !== "messages" || !isObj(change.value)) continue;
      const value = change.value;

      // Map wa_id -> profile name from the "contacts" list.
      const names = new Map<string, string>();
      for (const c of arr(value.contacts)) {
        if (!isObj(c)) continue;
        const waId = str(c.wa_id);
        const name = isObj(c.profile) ? str(c.profile.name) : undefined;
        if (waId && name) names.set(waId, name);
      }

      for (const m of arr(value.messages)) {
        const msg = parseMessage(m);
        if (msg) {
          const name = names.get(msg.from);
          out.push(name ? { ...msg, name } : msg);
        }
      }
    }
  }
  return out;
}

function parseMessage(m: unknown): InboundMessage | null {
  if (!isObj(m)) return null;
  const waMessageId = str(m.id);
  const from = str(m.from);
  const type = str(m.type);
  if (!waMessageId || !from || !type) return null;
  const timestamp = Number(str(m.timestamp) ?? m.timestamp) || 0;
  // context.forwarded / frequently_forwarded: shown as "Forwarded" in WhatsApp.
  const ctx = isObj(m.context) ? m.context : null;
  const forwarded = ctx?.forwarded === true || ctx?.frequently_forwarded === true;
  const base = { waMessageId, from, timestamp, ...(forwarded ? { forwarded } : {}) };

  if (type === "text" && isObj(m.text)) {
    return { ...base, kind: "text", text: str(m.text.body) ?? "" };
  }
  if (type === "audio" && isObj(m.audio)) {
    const mediaId = str(m.audio.id);
    if (!mediaId) return null;
    const mimeType = str(m.audio.mime_type);
    // voice: true = recorded with the mic button; false = an audio file someone shared.
    const voice = m.audio.voice === true;
    return { ...base, kind: "audio", mediaId, voice, ...(mimeType ? { mimeType } : {}) };
  }
  if (type === "interactive" && isObj(m.interactive)) {
    const reply = isObj(m.interactive.button_reply)
      ? m.interactive.button_reply
      : isObj(m.interactive.list_reply)
        ? m.interactive.list_reply
        : null;
    if (!reply) return { ...base, kind: "unsupported", rawType: "interactive" };
    const replyId = str(reply.id);
    return {
      ...base,
      kind: "interactive",
      text: str(reply.title) ?? "",
      ...(replyId ? { replyId } : {}),
    };
  }
  // Quick-reply buttons on template messages arrive as type "button".
  if (type === "button" && isObj(m.button)) {
    const replyId = str(m.button.payload);
    return {
      ...base,
      kind: "interactive",
      text: str(m.button.text) ?? "",
      ...(replyId ? { replyId } : {}),
    };
  }
  return { ...base, kind: "unsupported", rawType: type };
}

/**
 * Error codes from "failed" delivery statuses (`value.statuses[].errors[].code`). WhatsApp reports
 * some send errors only this way, after the send call already succeeded, e.g. 131047 when the
 * user's last message is over 24 hours old. Nothing else from a status is read (no phone numbers).
 */
export function failedStatusCodes(payload: unknown): number[] {
  if (!isObj(payload) || payload.object !== "whatsapp_business_account") return [];
  const codes: number[] = [];
  for (const entry of arr(payload.entry)) {
    if (!isObj(entry)) continue;
    for (const change of arr(entry.changes)) {
      if (!isObj(change) || change.field !== "messages" || !isObj(change.value)) continue;
      for (const s of arr(change.value.statuses)) {
        if (!isObj(s) || s.status !== "failed") continue;
        const errors = arr(s.errors).filter(isObj);
        if (!errors.length) codes.push(0);
        for (const e of errors) codes.push(typeof e.code === "number" ? e.code : 0);
      }
    }
  }
  return codes;
}
