// Sets up or checks the Telegram bot through the deployed Worker (POST /admin/telegram/setup,
// GET /admin/telegram/status), where the bot token lives. Prints the bot's username and the
// webhook's state, never a token or secret.
//
//   ADMIN_TOKEN=... npm run telegram:status
//   ADMIN_TOKEN=... npm run telegram:setup
//   (cloud dev session: also set NODE_USE_ENV_PROXY=1 so Node's fetch uses the proxy)
export {};

const token = process.env.ADMIN_TOKEN;
if (!token) {
  console.error("Set ADMIN_TOKEN (the same value as the Worker's ADMIN_TOKEN secret).");
  process.exit(1);
}
const base = process.env.SABI_URL ?? "https://sabi.gift-card-balance-checker.workers.dev";
const setup = process.argv.includes("--setup");

const res = await fetch(new URL(setup ? "/admin/telegram/setup" : "/admin/telegram/status", base), {
  method: setup ? "POST" : "GET",
  headers: { "x-sabi-admin-token": token },
});
if (res.status === 404 || res.status === 401) {
  console.error(
    `Admin route answered ${res.status}: is ADMIN_TOKEN set in Cloudflare and correct?`,
  );
  process.exit(1);
}
const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
console.log(JSON.stringify(body, null, 2));
process.exit(body.ok ? 0 : 1);
