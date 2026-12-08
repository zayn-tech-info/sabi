// Telegram 3/3: messages Sabi sends on its own (wallet connected, swap done, price alerts) reach
// Telegram users, stats count them, and the pages link to the bot only when its username is set.
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { notifyUser } from "../src/actions/notify";
import { checkAlerts } from "../src/alerts/check";
import { createAlert } from "../src/alerts/store";
import { CoinGeckoClient } from "../src/clients/coingecko";
import { parseTelegramMessageId, TelegramClient } from "../src/clients/telegram";
import { WhatsAppClient } from "../src/clients/whatsapp";
import { app } from "../src/index";
import { collectPeriod, collectStats } from "../src/lib/stats";
import { telegramLink } from "../src/routes/pages";
import exchangeRates from "./fixtures/coingecko/exchange_rates.json";

const BASE = "https://sabi.test";
const NOW = Date.UTC(2026, 11, 8, 12, 0, 0);
const HOUR = 3_600_000;

const wa = new WhatsAppClient({ token: "test-token", phoneNumberId: "111", graphVersion: "v27.0" });
const tg = new TelegramClient({ token: "123456:TEST-token" });

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

interface Call {
  host: string;
  method: string;
  body: Record<string, unknown>;
}

/** Fakes Telegram, WhatsApp and CoinGecko (SOL at `prices.sol` naira). */
function fakeWorld() {
  const prices = { sol: 92_000 };
  const calls: Call[] = [];
  const telegram = { ok: true };
  let nextId = 500;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    if (url.hostname === "api.telegram.org") {
      const method = url.pathname.split("/").pop() ?? "";
      calls.push({ host: "telegram", method, body });
      if (!telegram.ok) return json(403, { ok: false, description: "Forbidden: bot was blocked" });
      return json(200, { ok: true, result: { message_id: nextId++ } });
    }
    if (url.hostname === "graph.facebook.com") {
      calls.push({ host: "whatsapp", method: String(body.type), body });
      return json(200, { messages: [{ id: `wamid.${crypto.randomUUID()}` }] });
    }
    if (url.pathname.endsWith("/exchange_rates")) return json(200, exchangeRates);
    if (url.pathname.endsWith("/simple/price")) {
      return json(200, { solana: { ngn: prices.sol, ngn_24h_change: 1 } });
    }
    return json(404, { error: "not found" });
  });
  return {
    prices,
    calls,
    telegram,
    get cg() {
      return new CoinGeckoClient({
        apiKey: "k",
        cache: null,
        memory: new Map(),
        sleep: async () => {},
      });
    },
  };
}

async function telegramUser(language = "en") {
  const id = crypto.randomUUID();
  const chat = String(Math.floor(Math.random() * 1e9) + 1);
  await env.DB.prepare("INSERT INTO users (id, tg_id, language, created_at) VALUES (?, ?, ?, ?)")
    .bind(id, chat, language, NOW - 48 * HOUR)
    .run();
  return { id, chat };
}

const outgoing = (userId: string) =>
  env.DB.prepare("SELECT text, wa_message_id FROM messages WHERE user_id = ? AND direction = 'out'")
    .bind(userId)
    .all<{ text: string; wa_message_id: string | null }>()
    .then((r) => r.results);

let logs: string[] = [];
beforeEach(async () => {
  logs = [];
  const keep = (...a: unknown[]) => void logs.push(a.map(String).join(" "));
  vi.spyOn(console, "log").mockImplementation(keep);
  vi.spyOn(console, "warn").mockImplementation(keep);
  vi.spyOn(console, "error").mockImplementation(keep);
  await env.DB.prepare("DELETE FROM alerts").run();
});
afterEach(() => vi.restoreAllMocks());

describe("notifyUser on Telegram", () => {
  it("sends to the Telegram chat and stores the message with its tg: id", async () => {
    const w = fakeWorld();
    const u = await telegramUser("en");
    await notifyUser(env, u.id, (lang) => `Wallet connected ✅ (${lang})`, wa, tg);
    const sends = w.calls.filter((c) => c.method === "sendMessage");
    expect(sends).toHaveLength(1);
    expect(sends[0]!.body.chat_id).toBe(u.chat);
    expect(sends[0]!.body.text).toBe("Wallet connected ✅ (en)");
    expect(w.calls.some((c) => c.host === "whatsapp")).toBe(false);
    const [row] = await outgoing(u.id);
    expect(row!.text).toBe("Wallet connected ✅ (en)");
    expect(parseTelegramMessageId(row!.wa_message_id!)?.chatId).toBe(u.chat);
  });

  it("a blocked bot is logged and the message is still stored", async () => {
    const w = fakeWorld();
    w.telegram.ok = false;
    const u = await telegramUser();
    await notifyUser(env, u.id, () => "Swap done ✅", wa, tg);
    expect(await outgoing(u.id)).toEqual([{ text: "Swap done ✅", wa_message_id: null }]);
    expect(logs.join("\n")).toContain("notify_send_failed");
    expect(logs.join("\n")).not.toContain(u.chat);
  });
});

describe("price alerts on Telegram", () => {
  const SOL = { tokenRef: "cg:solana", name: "Solana", symbol: "SOL", priceNgn: 92_000 };

  it("always a normal message (no 24-hour window, no template), sent once", async () => {
    const w = fakeWorld();
    const u = await telegramUser("en");
    await createAlert(env.DB, u.id, SOL, 95_000, NOW - HOUR);
    w.prices.sol = 96_000;
    const run = await checkAlerts(env, { cg: w.cg, client: wa, telegram: tg, now: NOW });
    expect(run).toMatchObject({ fired: 1, via: { text: 1 } });
    expect(w.calls.some((c) => c.host === "whatsapp")).toBe(false);
    const sends = w.calls.filter((c) => c.method === "sendMessage");
    expect(sends).toHaveLength(1);
    expect(sends[0]!.body.chat_id).toBe(u.chat);
    expect(String(sends[0]!.body.text)).toContain("SOL is now ₦96,000");
    expect(String(sends[0]!.body.text)).toContain("CoinGecko");
    const [row] = await outgoing(u.id);
    expect(row!.text).toContain("SOL is now ₦96,000");

    await checkAlerts(env, { cg: w.cg, client: wa, telegram: tg, now: NOW + 5 * 60_000 });
    expect(w.calls.filter((c) => c.method === "sendMessage")).toHaveLength(1);
  });

  it("a send failure is logged and the alert stays fired", async () => {
    const w = fakeWorld();
    w.telegram.ok = false;
    const u = await telegramUser();
    await createAlert(env.DB, u.id, SOL, 95_000, NOW - HOUR);
    w.prices.sol = 96_000;
    expect(await checkAlerts(env, { cg: w.cg, client: wa, telegram: tg, now: NOW })).toMatchObject({
      fired: 1,
      via: { failed: 1 },
    });
    expect(logs.join("\n")).toContain("alert_send_failed");
    const active = await env.DB.prepare("SELECT active FROM alerts WHERE user_id = ?")
      .bind(u.id)
      .first<{ active: number }>();
    expect(active?.active).toBe(0);
  });
});

describe("stats count Telegram users", () => {
  it("in the totals and in a testing period", async () => {
    const before = await collectStats(env.DB, NOW);
    const since = NOW + 1000 * HOUR;
    const id = crypto.randomUUID();
    await env.DB.prepare(
      "INSERT INTO users (id, tg_id, created_at, last_seen_at) VALUES (?, ?, ?, ?)",
    )
      .bind(id, `tg-${id}`, since + 1, since + 1)
      .run();
    const after = await collectStats(env.DB, NOW);
    expect(after.users.telegram).toBe(before.users.telegram + 1);
    expect(after.users.web).toBe(before.users.web);
    const p = await collectPeriod(env.DB, since);
    expect(p.users).toMatchObject({ new: 1, newTelegram: 1, newWeb: 0, newWhatsapp: 0 });
  });
});

describe("Telegram links on the pages", () => {
  const withBot = { ...env, TELEGRAM_BOT_USERNAME: "sabi_naija_bot" } as unknown as Env;

  it("telegramLink accepts only a real bot username", () => {
    expect(telegramLink({ TELEGRAM_BOT_USERNAME: "@sabi_naija_bot" })).toBe(
      "https://t.me/sabi_naija_bot?start=hi",
    );
    expect(telegramLink({ TELEGRAM_BOT_USERNAME: "" })).toBeNull();
    expect(telegramLink({ TELEGRAM_BOT_USERNAME: "bad name/../x" })).toBeNull();
  });

  it("landing page and /try show the t.me link when the username is set", async () => {
    for (const path of ["/", "/try"]) {
      const html = await (await app.request(`${BASE}${path}`, {}, withBot)).text();
      expect(html).toContain('href="https://t.me/sabi_naija_bot?start=hi"');
      expect(html).not.toContain("{{");
      expect(html).not.toContain("<!--tg-->");
    }
    const landing = await (await app.request(`${BASE}/`, {}, withBot)).text();
    expect(landing).toContain("WhatsApp or Telegram");
    expect(landing).toContain('href="https://t.me/sabi_naija_bot?startgroup=true"');
  });

  it("without a username there are no Telegram buttons", async () => {
    const off = { ...env, TELEGRAM_BOT_USERNAME: "" } as unknown as Env;
    for (const path of ["/", "/try"]) {
      const html = await (await app.request(`${BASE}${path}`, {}, off)).text();
      expect(html).not.toContain("t.me/");
      expect(html).not.toContain("Chat on Telegram");
      expect(html).not.toContain("{{");
      expect(html).not.toContain("<!--tg-->");
    }
  });

  it("the privacy note names Telegram", async () => {
    const html = await (await app.request(`${BASE}/privacy`, {}, env)).text();
    expect(html).toContain("Telegram");
    expect(html).toContain("chat id");
  });
});
