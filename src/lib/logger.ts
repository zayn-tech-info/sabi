// Structured logs (one JSON line each) that never contain secrets or phone numbers.
// Use: log.info("wa_webhook", { queued: 1 }). Every field passes through redact().
import { containsSecret, redactSecrets } from "./secrets";

const SENSITIVE_KEY =
  /token|secret|password|passwd|authorization|^auth$|api_?key|apikey|phone|msisdn|wa_?id|^from$|^to$|seed|mnemonic|private|signature|cookie/i;

const VALUE_PATTERNS: [RegExp, string][] = [
  [/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]"],
  // (after Bearer, so "Authorization: Bearer x" hides the token itself first)
  // Credential assignments inside free text: authToken="abc", {"access_token":"abc"}, password: abc
  [
    /([A-Za-z0-9_-]*(?:token|secret|password|passwd|api_?key|apikey|authorization)[A-Za-z0-9_-]*["']?\s*[:=]\s*["']?)(?!\[redacted\])[^\s"',&;}\]]+/gi,
    "$1[redacted]",
  ],
  [/api-key=[^&\s"']+/gi, "api-key=[redacted]"],
  [/\bCG-[A-Za-z0-9]{10,}\b/g, "[redacted]"],
  [/\bsk-ant-[A-Za-z0-9_-]{10,}/g, "[redacted]"],
  [/\bsk_[A-Za-z0-9_]{10,}\b/g, "[redacted]"],
  [/\bEAA[A-Za-z0-9]{20,}\b/g, "[redacted]"],
  // Phone numbers: 10+ digits, optionally with +, spaces or dashes.
  [/\+?\d[\d\s-]{8,}\d/g, "[phone]"],
];

/** Returns a copy of any value with secrets, keys and phone numbers removed. */
export function redact(value: unknown, depth = 0): unknown {
  if (depth > 6) return "[deep]";
  if (typeof value === "string") return redactString(value);
  if (value instanceof Error) return { name: value.name, message: redactString(value.message) };
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      // Booleans are safe flags (e.g. secretWarning: true), so they are kept.
      out[k] =
        SENSITIVE_KEY.test(k) && v !== undefined && v !== null && typeof v !== "boolean"
          ? "[redacted]"
          : redact(v, depth + 1);
    }
    return out;
  }
  return value;
}

function redactString(s: string): string {
  let out = containsSecret(s) ? redactSecrets(s) : s;
  for (const [re, replacement] of VALUE_PATTERNS) out = out.replace(re, replacement);
  return out;
}

type Fields = Record<string, unknown>;

function write(level: "info" | "warn" | "error", event: string, fields?: Fields): void {
  const line = JSON.stringify({ level, event, ...(fields ? (redact(fields) as Fields) : {}) });
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}

export const log = {
  info: (event: string, fields?: Fields) => write("info", event, fields),
  warn: (event: string, fields?: Fields) => write("warn", event, fields),
  error: (event: string, fields?: Fields) => write("error", event, fields),
};
