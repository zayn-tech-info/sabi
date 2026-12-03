// Checks that a webhook POST really came from Meta.
// Meta signs the exact raw body with our App Secret (HMAC-SHA256) and sends
// "X-Hub-Signature-256: sha256=<hex>". We recompute it and compare in constant time.

const encoder = new TextEncoder();

export async function verifySignature(
  rawBody: string,
  header: string | null | undefined,
  appSecret: string,
): Promise<boolean> {
  if (!header || !appSecret || !header.startsWith("sha256=")) return false;
  const theirHex = header.slice("sha256=".length).trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(theirHex)) return false;

  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(appSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const ours = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(rawBody)));
  const theirs = hexToBytes(theirHex);
  return crypto.subtle.timingSafeEqual(ours, theirs);
}

/** Used by tests (and handy for debugging) to produce the header Meta would send. */
export async function signBody(rawBody: string, appSecret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(appSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(rawBody)));
  return "sha256=" + [...sig].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}
