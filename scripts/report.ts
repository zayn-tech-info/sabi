// Testing report (ISSUE-16): usage numbers since a start date plus the tester feedback, as
// Markdown, from the deployed Worker's locked admin routes. No phone numbers or chat text.
//
//   ADMIN_TOKEN=... npm run report -- --since 2026-12-10 [--out report.md]
//   (cloud dev session: also set NODE_USE_ENV_PROXY=1 so Node's fetch uses the proxy)
import { writeFileSync } from "node:fs";
import type { PeriodStats, Stats } from "../src/lib/stats";
import type { FeedbackRow } from "../src/routes/feedback";

const token = process.env.ADMIN_TOKEN;
if (!token) {
  console.error("Set ADMIN_TOKEN (the same value as the Worker's ADMIN_TOKEN secret).");
  process.exit(1);
}
const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const since = arg("--since");
if (!since || !/^\d{4}-\d{2}-\d{2}$/.test(since)) {
  console.error("Usage: npm run report -- --since YYYY-MM-DD [--out report.md]");
  process.exit(1);
}
const base = process.env.SABI_URL ?? "https://sabi.gift-card-balance-checker.workers.dev";

async function get<T>(path: string): Promise<T> {
  const res = await fetch(new URL(path, base), { headers: { "x-sabi-admin-token": token! } });
  if (!res.ok) {
    console.error(`${path} answered ${res.status}: is ADMIN_TOKEN set in Cloudflare and correct?`);
    process.exit(1);
  }
  return (await res.json()) as T;
}

const stats = await get<Stats & { period: PeriodStats }>(`/admin/stats?since=${since}`);
const { feedback } = await get<{ feedback: FeedbackRow[] }>(`/admin/feedback?since=${since}`);
const p = stats.period;

const TOOL_NAMES: Record<string, string> = {
  get_price: "Price checks",
  check_token_safety: "Token (scam) checks",
  get_wallet_portfolio: "Wallet lookups",
  prepare_swap: "Swaps prepared",
  create_alert: "Alerts set",
};
const TRIED_NAMES: Record<string, string> = {
  price: "price",
  token: "token check",
  wallet: "wallet",
  swap: "swap",
  voice: "voice note",
  alert: "price alert",
  web: "web chat",
};
const pct = (x: number) => `${Math.round(x * 100)}%`;
const lines: string[] = [];
const out = (s = "") => lines.push(s);

out(`# Sabi testing report since ${since}`);
out();
out(`_Made ${stats.at.slice(0, 16).replace("T", " ")} UTC from the live Worker._`);
out();
out("## Usage");
out(
  `- **New users:** ${p.users.new} (WhatsApp ${p.users.newWhatsapp}, Telegram ${p.users.newTelegram}, Telegram groups ${p.users.newTelegramGroups}, web ${p.users.newWeb}); active in the period: ${p.users.active}`,
);
out(
  `- **Messages:** ${p.messages.in} in, ${p.messages.out} out; voice notes ${p.messages.voice} (${pct(p.messages.voiceShare)} of incoming)`,
);
for (const [tool, label] of Object.entries(TOOL_NAMES)) {
  if (p.tools[tool]) out(`- **${label}:** ${p.tools[tool]}`);
}
const otherTools = Object.entries(p.tools).filter(([t]) => !TOOL_NAMES[t]);
if (otherTools.length)
  out(`- **Other tools:** ${otherTools.map(([t, n]) => `${t} ${n}`).join(", ")}`);
out(`- **Wallets linked:** ${p.wallets}`);
const swaps = Object.entries(p.swaps)
  .map(
    ([mode, s]) =>
      `${mode}: ${Object.entries(s)
        .map(([k, v]) => `${k} ${v}`)
        .join(", ")}`,
  )
  .join("; ");
out(`- **Swaps:** ${swaps || "none"}`);
out(`- **Price alerts:** ${p.alerts.created} set, ${p.alerts.fired} fired`);
out();
out("## Feedback");
const f = p.feedback;
out(
  `- **Answers:** ${f.count}; average ease ${f.avgRating || "-"} / 5; new to crypto: ${f.newToCrypto}; may be quoted: ${f.quotesAllowed}`,
);
const triedCount = new Map<string, number>();
for (const row of feedback)
  for (const t of row.tried) triedCount.set(t, (triedCount.get(t) ?? 0) + 1);
if (triedCount.size) {
  out(
    `- **What they tried:** ${[...triedCount.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([t, n]) => `${TRIED_NAMES[t] ?? t} ${n}`)
      .join(", ")}`,
  );
}
const quote = (s: string) => s.replace(/\s+/g, " ").trim();
const problems = feedback.filter((r) => r.problems);
if (problems.length) {
  out();
  out("### Confusing or broken");
  for (const r of problems) out(`- (${r.rating}/5) ${quote(r.problems!)}`);
}
const wishes = feedback.filter((r) => r.wish);
if (wishes.length) {
  out();
  out("### Would make Sabi better");
  for (const r of wishes) out(`- ${quote(r.wish!)}`);
}
const quotes = feedback.filter((r) => r.quoteOk && r.name && (r.problems || r.wish));
if (quotes.length) {
  out();
  out("### Quotes we may use (with name)");
  for (const r of quotes) out(`- "${quote(r.wish || r.problems!)}" (${r.name}, ${r.rating}/5)`);
}

const md = lines.join("\n") + "\n";
const file = arg("--out");
if (file) {
  writeFileSync(file, md);
  console.log(`Saved ${file}`);
} else {
  process.stdout.write(md);
}
