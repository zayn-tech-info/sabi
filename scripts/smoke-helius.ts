// Live smoke test for the Helius client. Helius only accepts its key in the URL, so the checks run
// inside the deployed Worker (GET /admin/smoke/helius) where HELIUS_API_KEY lives; this script only
// calls that locked route and prints the results. Read-only: no money moves.
//
//   ADMIN_TOKEN=... npm run smoke:helius [-- --wallet <address>] [-- --save-fixtures]
//   (cloud dev session: also set NODE_USE_ENV_PROXY=1 so Node's fetch uses the proxy)
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const token = process.env.ADMIN_TOKEN;
if (!token) {
  console.error("Set ADMIN_TOKEN (the same value as the Worker's ADMIN_TOKEN secret).");
  process.exit(1);
}
const base = process.env.SABI_URL ?? "https://sabi.gift-card-balance-checker.workers.dev";
const args = process.argv.slice(2);
let wallet: string | undefined;
if (args.includes("--wallet")) {
  wallet = args[args.indexOf("--wallet") + 1];
  if (!wallet || wallet.startsWith("--")) {
    console.error("Usage: npm run smoke:helius -- --wallet <address> [--save-fixtures]");
    process.exit(1);
  }
}
const save = args.includes("--save-fixtures");

const url = new URL("/admin/smoke/helius", base);
if (wallet) url.searchParams.set("wallet", wallet);
if (save) url.searchParams.set("raw", "1");

const res = await fetch(url, { headers: { "x-sabi-admin-token": token } });
if (res.status === 404 || res.status === 401) {
  console.error(
    `Smoke route answered ${res.status}: is ADMIN_TOKEN set in Cloudflare and correct?`,
  );
  process.exit(1);
}
const text = await res.text();
let body: {
  ok?: boolean;
  error?: string;
  checks?: { name: string; ok: boolean; detail: string }[];
  raw?: Record<string, unknown>;
} = {};
try {
  body = JSON.parse(text) as typeof body;
} catch {
  // not JSON (e.g. "Too many requests")
}
if (!Array.isArray(body.checks)) {
  console.error(`Smoke route answered ${res.status}: ${body.error ?? text.slice(0, 200)}`);
  process.exit(1);
}
for (const c of body.checks) console.log(`${c.ok ? "✅" : "❌"} ${c.name.padEnd(24)} ${c.detail}`);
console.log(body.ok ? "\nAll Helius checks passed" : "\nSome Helius checks failed");

if (save && body.raw?.das_assets) {
  const dir = join(fileURLToPath(import.meta.url), "../../test/fixtures/helius");
  writeFileSync(join(dir, "das_assets.json"), JSON.stringify(body.raw.das_assets, null, 2) + "\n");
  console.log("Saved test/fixtures/helius/das_assets.json");
}
process.exit(body.ok ? 0 : 1);
