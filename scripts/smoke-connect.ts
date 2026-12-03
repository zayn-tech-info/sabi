// Live check of the connect-wallet link (ISSUE-09) on the deployed Worker, end to end, without a
// phone: makes a throwaway test user and link (POST /admin/smoke/connect), signs the message with a
// throwaway key the way Phantom does, sends it to the public API, then tries the used and expired
// cases. Everything it made is deleted at the end. No money moves; no WhatsApp message is sent.
//
//   ADMIN_TOKEN=... npm run smoke:connect
//   (cloud dev session: also set NODE_USE_ENV_PROXY=1 so Node's fetch uses the proxy)
import { generateKeyPairSync, sign } from "node:crypto";
import { base58Encode } from "../src/lib/solana";

const token = process.env.ADMIN_TOKEN;
if (!token) {
  console.error("Set ADMIN_TOKEN (the same value as the Worker's ADMIN_TOKEN secret).");
  process.exit(1);
}
const base = process.env.SABI_URL ?? "https://sabi.gift-card-balance-checker.workers.dev";
const admin = { "x-sabi-admin-token": token, "Content-Type": "application/json" };

interface Link {
  userId: string;
  phoneLink: string;
  computerLink: string;
}

let failures = 0;
function check(name: string, ok: boolean, detail: string): void {
  if (!ok) failures++;
  console.log(`${ok ? "✅" : "❌"} ${name.padEnd(34)} ${detail}`);
}

async function newLink(expired = false): Promise<Link> {
  const res = await fetch(new URL("/admin/smoke/connect", base), {
    method: "POST",
    headers: admin,
    body: JSON.stringify({ expired }),
  });
  if (!res.ok) throw new Error(`smoke route answered ${res.status}`);
  return (await res.json()) as Link;
}

async function cleanup(userId: string): Promise<void> {
  await fetch(new URL(`/admin/smoke/connect/${userId}`, base), {
    method: "DELETE",
    headers: admin,
  });
}

const tokenOf = (l: Link) => new URL(l.computerLink).pathname.split("/").pop()!;
const api = (l: Link, path = "") => new URL(`/api/actions/${tokenOf(l)}${path}`, base);
const postJson = (url: URL, body: unknown) =>
  fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: new URL(base).origin },
    body: JSON.stringify(body),
  });

// A throwaway Ed25519 keypair, like a Phantom wallet.
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const wallet = base58Encode(
  new Uint8Array(publicKey.export({ format: "der", type: "spki" }).subarray(12)),
);
const signText = (text: string) =>
  sign(null, Buffer.from(text, "utf8"), privateKey).toString("base64");

const made: string[] = [];
try {
  const link = await newLink();
  made.push(link.userId);
  check(
    "phone link is Phantom's browse link",
    link.phoneLink.startsWith("https://phantom.com/ul/browse/") &&
      decodeURIComponent(link.phoneLink).includes(link.computerLink),
    "phantom.com/ul/browse/<page>?ref=<site>",
  );

  const page = await fetch(link.computerLink);
  check(
    "page loads, private headers",
    page.ok &&
      page.headers.get("referrer-policy") === "no-referrer" &&
      page.headers.get("cache-control") === "no-store",
    `${page.status}`,
  );

  const info = (await (await fetch(api(link))).json()) as { message?: string };
  check(
    "message to sign",
    !!info.message?.includes("does not move any money"),
    info.message?.split("\n")[0] ?? "-",
  );
  await postJson(api(link, "/open"), {});

  const bad = await postJson(api(link, "/verify-signature"), {
    publicKey: wallet,
    signature: signText("something else"),
  });
  check("wrong signature rejected", bad.status === 400, `${bad.status}`);

  const good = await postJson(api(link, "/verify-signature"), {
    publicKey: wallet,
    signature: signText(info.message ?? ""),
  });
  check("good signature accepted", good.status === 200, `${good.status} ${await good.text()}`);

  const again = await postJson(api(link, "/verify-signature"), {
    publicKey: wallet,
    signature: signText(info.message ?? ""),
  });
  check("used link rejected", again.status === 409, `${again.status}`);

  const old = await newLink(true);
  made.push(old.userId);
  const expired = await fetch(api(old));
  check("expired link rejected", expired.status === 410, `${expired.status}`);

  const other = await fetch(api(link, "/verify-signature"), {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://evil.example" },
    body: "{}",
  });
  check("other websites blocked", other.status === 403, `${other.status}`);
} finally {
  for (const id of made) await cleanup(id);
}

console.log(failures ? `\n${failures} check(s) failed` : "\nAll checks passed");
process.exit(failures ? 1 : 0);
