// Sabi writes replies in WhatsApp style (*bold*, _italic_, ~strike~, `code`). Telegram's HTML mode
// needs real tags, with <, > and & escaped. Only markers at word edges are converted, so an
// underscore inside an address, a URL or snake_case stays as it is.

/** Telegram's limit is 4096 characters after formatting; stay well below it. */
export const TELEGRAM_CHUNK = 3800;

export function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

const BEFORE = "(^|[\\s(\\[{\"'“‘])";
const AFTER = "(?=$|[\\s.,!?:;)\\]}\"'”’])";

function pair(marker: string, tag: string, text: string): string {
  // Only "*" is special in a regular expression; "_", "~" and "`" can't be escaped in unicode mode.
  const m = marker === "*" ? "\\*" : marker;
  const re = new RegExp(`${BEFORE}${m}(?=\\S)([^\\n]*?\\S)${m}${AFTER}`, "gmu");
  return text.replace(re, (_all, pre: string, inner: string) => `${pre}<${tag}>${inner}</${tag}>`);
}

/** Converts one chunk of WhatsApp-style text to Telegram HTML. */
export function toTelegramHtml(text: string): string {
  let out = escapeHtml(text);
  out = pair("`", "code", out);
  out = pair("*", "b", out);
  out = pair("_", "i", out);
  out = pair("~", "s", out);
  return out;
}

/** Splits long text at paragraph, then line, then word breaks, each piece at most `max` chars. */
export function splitForTelegram(text: string, max = TELEGRAM_CHUNK): string[] {
  const chunks: string[] = [];
  let rest = text.trim();
  while (rest.length > max) {
    const window = rest.slice(0, max);
    let cut = window.lastIndexOf("\n\n");
    if (cut < max / 2) cut = window.lastIndexOf("\n");
    if (cut < max / 2) cut = window.lastIndexOf(" ");
    if (cut <= 0) cut = max;
    chunks.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest) chunks.push(rest);
  return chunks;
}
