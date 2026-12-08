// Prints Sabi's usage numbers (users, messages, checks, wallets, swaps, Claude tokens today) from
// the deployed Worker's locked GET /admin/stats. Counts only, no personal data.
//
//   ADMIN_TOKEN=... npm run stats [-- --json]
//   (cloud dev session: also set NODE_USE_ENV_PROXY=1 so Node's fetch uses the proxy)
import type { Stats } from "../src/lib/stats";

const token = process.env.ADMIN_TOKEN;
if (!token) {
  console.error("Set ADMIN_TOKEN (the same value as the Worker's ADMIN_TOKEN secret).");
  process.exit(1);
}
const base = process.env.SABI_URL ?? "https://sabi.gift-card-balance-checker.workers.dev";

const res = await fetch(new URL("/admin/stats", base), {
  headers: { "x-sabi-admin-token": token },
});
if (res.status === 404 || res.status === 401) {
  console.error(
    `Stats route answered ${res.status}: is ADMIN_TOKEN set in Cloudflare and correct?`,
  );
  process.exit(1);
}
if (!res.ok) {
  console.error(`Stats route answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
  process.exit(1);
}
const s = (await res.json()) as Stats;

if (process.argv.includes("--json")) {
  console.log(JSON.stringify(s, null, 2));
  process.exit(0);
}

const pct = (x: number) => `${Math.round(x * 100)}%`;
const list = (o: Record<string, unknown>) =>
  Object.entries(o)
    .map(([k, v]) => `${k} ${typeof v === "object" ? JSON.stringify(v) : String(v)}`)
    .join(", ") || "none yet";

console.log(`Sabi stats at ${s.at}`);
console.log(
  `Users:     ${s.users.total} (WhatsApp ${s.users.whatsapp}, Telegram ${s.users.telegram}, Telegram groups ${s.users.telegramGroups}, web ${s.users.web}); ` +
    `active 24h ${s.users.active24h}, 7d ${s.users.active7d}`,
);
console.log(
  `Messages:  in ${s.messages.in.total} (24h ${s.messages.in.last24h}, voice ${pct(s.messages.voiceShare)}), ` +
    `out ${s.messages.out.total} (24h ${s.messages.out.last24h})`,
);
console.log(`Tools:     ${list(s.tools)}`);
console.log(`Turns:     ${list(s.turns)}`);
console.log(
  `Wallets:   ${s.wallets.total} (verified ${s.wallets.verified}, pasted ${s.wallets.pasted})`,
);
console.log(`Swaps:     ${list(s.swaps)}`);
console.log(
  `Safety:    secret warnings ${s.safety.secretWarnings}, brain errors ${s.safety.answerFailed}, ` +
    `WhatsApp delivery failures ${s.safety.deliveryFailed}, slow-down notices ${s.safety.rateLimitNotices}`,
);
console.log(
  `Alerts:    ${s.alerts.active} active, ${s.alerts.fired} fired (${s.alerts.byTemplate} by template)`,
);
const t = s.tokensToday;
console.log(
  `Claude ${t.day}: ${t.input} in + ${t.output} out tokens, ${t.calls} calls, ${t.users} users`,
);
