// Checks (or submits) the WhatsApp price-alert template `sabi_price_alert` through the deployed
// Worker, where the WhatsApp key lives (GET/POST /admin/smoke/template). Prints only the template's
// name, language, status and category.
//
//   ADMIN_TOKEN=... npm run smoke:template [-- --submit]
//   (cloud dev session: also set NODE_USE_ENV_PROXY=1 so Node's fetch uses the proxy)
export {};

const token = process.env.ADMIN_TOKEN;
if (!token) {
  console.error("Set ADMIN_TOKEN (the same value as the Worker's ADMIN_TOKEN secret).");
  process.exit(1);
}
const base = process.env.SABI_URL ?? "https://sabi.gift-card-balance-checker.workers.dev";
const submit = process.argv.includes("--submit");

const res = await fetch(new URL("/admin/smoke/template", base), {
  method: submit ? "POST" : "GET",
  headers: { "x-sabi-admin-token": token },
});
if (res.status === 404 || res.status === 401) {
  console.error(
    `Template route answered ${res.status}: is ADMIN_TOKEN set in Cloudflare and correct?`,
  );
  process.exit(1);
}
const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
console.log(JSON.stringify(body, null, 2));
process.exit(body.ok ? 0 : 1);
