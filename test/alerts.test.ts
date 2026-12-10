// ISSUE-15: naira price alerts. Crossing rules, saving, the 5-minute check (fires once, text inside
// the 24-hour window, template outside it), the brain tools and the template admin routes.
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkAlerts } from "../src/alerts/check";
import { directionFor, hasCrossed, targetProblem } from "../src/alerts/crossing";
import { createAlert, deleteAlert, listAlerts, MAX_ACTIVE_ALERTS } from "../src/alerts/store";
import { ALERT_TEMPLATE_NAME } from "../src/alerts/template";
import { runTool, type ToolContext } from "../src/brain/tools";
import { CoinGeckoClient } from "../src/clients/coingecko";
import { WhatsAppClient } from "../src/clients/whatsapp";
import { app } from "../src/index";
import exchangeRates from "./fixtures/coingecko/exchange_rates.json";
import search from "./fixtures/coingecko/search.json";
import searchPools from "./fixtures/coingecko/search_pools.json";

const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const RATE = exchangeRates.rates.ngn.value / exchangeRates.rates.usd.value;
const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 11, 6, 12, 0, 0);

const client = new WhatsAppClient({
  token: "test-token",
  phoneNumberId: "111",
  graphVersion: "v27.0",
});

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

interface Sent {
  type: "text" | "template";
  to: string;
  text?: string;
  template?: { name: string; language: { code: string }; components?: unknown[] };
}

/**
 * One fake for every outside service: CoinGecko answers SOL at `prices.sol` naira and BONK at
 * `prices.bonkUsd` dollars; WhatsApp records sends and answers with `wa.text` / `wa.template`.
 */
function fakeWorld() {
  const prices = { sol: 92_506, bonkUsd: 0.00000206 };
  const wa = {
    text: () => json(200, { messages: [{ id: `wamid.${crypto.randomUUID()}` }] }),
    template: () => json(200, { messages: [{ id: `wamid.${crypto.randomUUID()}` }] }),
  };
  const sent: Sent[] = [];
  const cgCalls: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    if (url.hostname === "graph.facebook.com") {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      if (body.type === "template") {
        sent.push({
          type: "template",
          to: String(body.to),
          template: body.template as Sent["template"],
        });
        return wa.template();
      }
      sent.push({ type: "text", to: String(body.to), text: (body.text as { body: string }).body });
      return wa.text();
    }
    cgCalls.push(url.pathname);
    if (url.pathname.endsWith("/exchange_rates")) return json(200, exchangeRates);
    if (url.pathname.endsWith("/simple/price")) {
      return json(200, {
        solana: { ngn: prices.sol, ngn_24h_change: 1.2 },
        bonk: { ngn: 0.0028, ngn_24h_change: -4.9 },
      });
    }
    if (url.pathname.includes("/token_price/")) {
      return json(200, {
        data: { attributes: { token_prices: { [BONK]: String(prices.bonkUsd) } } },
      });
    }
    if (url.pathname.endsWith("/onchain/search/pools")) return json(200, searchPools);
    if (url.pathname.endsWith("/search")) return json(200, search);
    if (url.pathname.includes("/networks/solana/tokens/")) {
      return json(200, { data: { attributes: { name: "Bonk", symbol: "BONK" } } });
    }
    return json(404, { error: "not found" });
  });
  // A fresh client each time: the client keeps prices in memory for a minute.
  return {
    prices,
    wa,
    sent,
    cgCalls,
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
async function makeUser(opts: { language?: string; web?: boolean; lastInAgoMs?: number } = {}) {
  const id = crypto.randomUUID();
  const waId = opts.web ? null : `234${Math.floor(Math.random() * 1e10)}`;
  await env.DB.prepare("INSERT INTO users (id, wa_id, language, created_at) VALUES (?, ?, ?, ?)")
    .bind(id, waId, opts.language ?? "pcm", NOW - 48 * HOUR)
    .run();
  if (opts.lastInAgoMs !== undefined) {
    await env.DB.prepare(
      `INSERT INTO messages (id, wa_message_id, user_id, direction, kind, text, created_at)
       VALUES (?, ?, ?, 'in', 'text', 'hi', ?)`,
    )
      .bind(crypto.randomUUID(), `wamid.${crypto.randomUUID()}`, id, NOW - opts.lastInAgoMs)
      .run();
  }
  return { id, waId };
}

const SOL = { tokenRef: "cg:solana", name: "Solana", symbol: "SOL", priceNgn: 92_506 };

const alertRow = (id: string) =>
  env.DB.prepare("SELECT active, last_triggered_at, sent_via FROM alerts WHERE id = ?")
    .bind(id)
    .first<{ active: number; last_triggered_at: number | null; sent_via: string | null }>();

const outgoing = (userId: string) =>
  env.DB.prepare("SELECT text FROM messages WHERE user_id = ? AND direction = 'out'")
    .bind(userId)
    .all<{ text: string }>()
    .then((r) => r.results.map((m) => m.text));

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

describe("crossing rules", () => {
  it("a target above today's price waits for a rise, below for a fall", () => {
    expect(directionFor(300_000, 92_506)).toBe("above");
    expect(directionFor(80_000, 92_506)).toBe("below");
    expect(hasCrossed("above", 300_000, 299_999)).toBe(false);
    expect(hasCrossed("above", 300_000, 300_000)).toBe(true);
    expect(hasCrossed("above", 300_000, 310_000)).toBe(true);
    expect(hasCrossed("below", 80_000, 80_001)).toBe(false);
    expect(hasCrossed("below", 80_000, 79_000)).toBe(true);
    // A missing or broken price never fires anything.
    expect(hasCrossed("below", 80_000, 0)).toBe(false);
    expect(hasCrossed("below", 80_000, Number.NaN)).toBe(false);
  });

  it("refuses silly targets", () => {
    expect(targetProblem(-5, 100)).toBe("bad_target");
    expect(targetProblem(Number.NaN, 100)).toBe("bad_target");
    expect(targetProblem(100_001, 1000)).toBe("too_far");
    expect(targetProblem(9, 1000)).toBe("too_far");
    expect(targetProblem(1000.5, 1000)).toBe("at_price");
    expect(targetProblem(1200, 1000)).toBeNull();
  });
});

describe("saving alerts", () => {
  it("creates, lists in order, dedupes, deletes by number, and stops at 5", async () => {
    const { id } = await makeUser();
    const first = await createAlert(env.DB, id, SOL, 300_000, NOW);
    expect(first).toMatchObject({ status: "created", active: 1, alert: { direction: "above" } });
    expect(await createAlert(env.DB, id, SOL, 300_000, NOW)).toMatchObject({
      status: "already_set",
    });
    for (const t of [100_000, 110_000, 120_000, 80_000]) {
      expect((await createAlert(env.DB, id, SOL, t, NOW)).status).toBe("created");
    }
    expect(await createAlert(env.DB, id, SOL, 130_000, NOW)).toEqual({
      status: "too_many",
      active: MAX_ACTIVE_ALERTS,
    });
    expect((await listAlerts(env.DB, id, NOW)).map((a) => a.targetNgn)).toEqual([
      300_000, 100_000, 110_000, 120_000, 80_000,
    ]);
    expect(await deleteAlert(env.DB, id, 2, NOW)).toMatchObject({
      status: "deleted",
      alert: { targetNgn: 100_000 },
      left: 4,
    });
    expect(await deleteAlert(env.DB, id, 9, NOW)).toEqual({ status: "not_found" });
    expect(await createAlert(env.DB, id, SOL, 92_506, NOW)).toEqual({ status: "at_price" });
  });

  it("another user's alerts are never listed or deleted", async () => {
    const a = await makeUser();
    const b = await makeUser();
    await createAlert(env.DB, a.id, SOL, 300_000, NOW);
    expect(await listAlerts(env.DB, b.id, NOW)).toEqual([]);
    expect(await deleteAlert(env.DB, b.id, 1, NOW)).toEqual({ status: "not_found" });
  });
});

describe("the 5-minute check", () => {
  it("with no alerts it calls nobody", async () => {
    const w = fakeWorld();
    expect(await checkAlerts(env, { cg: w.cg, client, now: NOW })).toMatchObject({ checked: 0 });
    expect(w.cgCalls).toEqual([]);
    expect(w.sent).toEqual([]);
  });

  it("inside the 24h window: one normal message in the user's language, then never again", async () => {
    const w = fakeWorld();
    const u = await makeUser({ language: "en", lastInAgoMs: 2 * HOUR });
    const res = await createAlert(env.DB, u.id, SOL, 90_000, NOW - HOUR);
    const alertId = res.status === "created" ? res.alert.id : "";
    // Created at ₦92,506 (direction below); not crossed yet.
    expect((await checkAlerts(env, { cg: w.cg, client, now: NOW })).fired).toBe(0);

    w.prices.sol = 89_900;
    const run = await checkAlerts(env, { cg: w.cg, client, now: NOW });
    expect(run).toMatchObject({ fired: 1, via: { text: 1 } });
    expect(w.sent).toHaveLength(1);
    expect(w.sent[0]).toMatchObject({ type: "text", to: u.waId });
    expect(w.sent[0]!.text).toContain("SOL is now ₦89,900");
    expect(w.sent[0]!.text).toContain("below ₦90,000");
    expect(w.sent[0]!.text).toContain("Data by CoinGecko");
    expect(await alertRow(alertId)).toMatchObject({
      active: 0,
      last_triggered_at: NOW,
      sent_via: "text",
    });
    expect(await outgoing(u.id)).toEqual([w.sent[0]!.text]);

    // The price stays below: the next runs send nothing.
    await checkAlerts(env, { cg: w.cg, client, now: NOW + 5 * 60_000 });
    expect(w.sent).toHaveLength(1);
  });

  it("two runs at the same time still send it once", async () => {
    const w = fakeWorld();
    const u = await makeUser({ lastInAgoMs: HOUR });
    await createAlert(env.DB, u.id, SOL, 90_000, NOW - HOUR);
    w.prices.sol = 89_000;
    await Promise.all([
      checkAlerts(env, { cg: w.cg, client, now: NOW }),
      checkAlerts(env, { cg: w.cg, client, now: NOW }),
    ]);
    expect(w.sent).toHaveLength(1);
  });

  it("outside the 24h window: the approved template, with the coin and the naira price", async () => {
    const w = fakeWorld();
    const u = await makeUser({ lastInAgoMs: 30 * HOUR });
    await createAlert(env.DB, u.id, SOL, 95_000, NOW - HOUR);
    w.prices.sol = 95_100;
    expect(await checkAlerts(env, { cg: w.cg, client, now: NOW })).toMatchObject({
      via: { template: 1 },
    });
    expect(w.sent).toEqual([
      {
        type: "template",
        to: u.waId,
        template: {
          name: ALERT_TEMPLATE_NAME,
          language: { code: "en" },
          components: [
            {
              type: "body",
              parameters: [
                { type: "text", text: "SOL" },
                { type: "text", text: "₦95,100" },
              ],
            },
          ],
        },
      },
    ]);
    expect(await outgoing(u.id)).toEqual([
      "Sabi price alert: SOL is now ₦95,100. Reply to this message to see more.",
    ]);
  });

  it("WhatsApp says the window closed (131047): it falls back to the template", async () => {
    const w = fakeWorld();
    w.wa.text = () => json(400, { error: { message: "Re-engagement message", code: 131047 } });
    const u = await makeUser({ lastInAgoMs: HOUR });
    await createAlert(env.DB, u.id, SOL, 95_000, NOW - HOUR);
    w.prices.sol = 96_000;
    await checkAlerts(env, { cg: w.cg, client, now: NOW });
    expect(w.sent.map((s) => s.type)).toEqual(["text", "template"]);
  });

  it("the template isn't approved yet (132001): logged, the alert stays fired", async () => {
    const w = fakeWorld();
    w.wa.template = () =>
      json(404, {
        error: { message: "Template name does not exist in the translation", code: 132001 },
      });
    const u = await makeUser({ lastInAgoMs: 40 * HOUR });
    const res = await createAlert(env.DB, u.id, SOL, 95_000, NOW - HOUR);
    w.prices.sol = 96_000;
    expect(await checkAlerts(env, { cg: w.cg, client, now: NOW })).toMatchObject({
      via: { failed: 1 },
    });
    expect(logs.join("\n")).toContain("alert_template_failed");
    expect(await alertRow(res.status === "created" ? res.alert.id : "")).toMatchObject({
      active: 0,
      sent_via: "failed",
    });
    expect(await outgoing(u.id)).toEqual([]);
  });

  it("a web chat user gets it stored for the /try page, nothing sent to WhatsApp", async () => {
    const w = fakeWorld();
    const u = await makeUser({ web: true, language: "yo" });
    await createAlert(env.DB, u.id, SOL, 95_000, NOW - HOUR);
    w.prices.sol = 96_000;
    expect(await checkAlerts(env, { cg: w.cg, client, now: NOW })).toMatchObject({
      via: { stored: 1 },
    });
    expect(w.sent).toEqual([]);
    const [text] = await outgoing(u.id);
    expect(text).toContain("SOL ti dé ₦96,000");
  });

  it("other Solana tokens use the onchain price × the naira rate", async () => {
    const w = fakeWorld();
    const u = await makeUser({ lastInAgoMs: HOUR });
    const bonkNgn = 0.00000206 * RATE;
    await createAlert(
      env.DB,
      u.id,
      { tokenRef: `sol:${BONK}`, name: "Bonk", symbol: "BONK", priceNgn: bonkNgn },
      bonkNgn * 1.5,
      NOW - HOUR,
    );
    expect((await checkAlerts(env, { cg: w.cg, client, now: NOW })).fired).toBe(0);
    w.prices.bonkUsd = 0.00000206 * 1.6;
    expect((await checkAlerts(env, { cg: w.cg, client, now: NOW })).fired).toBe(1);
    expect(w.sent[0]!.text).toContain("BONK don reach");
  });

  it("an alert past 30 days is switched off without being sent", async () => {
    const w = fakeWorld();
    const u = await makeUser({ lastInAgoMs: HOUR });
    await createAlert(env.DB, u.id, SOL, 95_000, NOW - 31 * 24 * HOUR);
    w.prices.sol = 96_000;
    expect(await checkAlerts(env, { cg: w.cg, client, now: NOW })).toMatchObject({
      expired: 1,
      fired: 0,
    });
    expect(w.sent).toEqual([]);
  });

  it("CoinGecko down: nothing fires, the alert waits for the next run", async () => {
    fakeWorld();
    vi.mocked(globalThis.fetch).mockImplementation(async () => json(503, { error: "down" }));
    const cg = new CoinGeckoClient({
      apiKey: "k",
      cache: null,
      memory: new Map(),
      sleep: async () => {},
    });
    const u = await makeUser({ lastInAgoMs: HOUR });
    const res = await createAlert(env.DB, u.id, SOL, 95_000, NOW - HOUR);
    expect((await checkAlerts(env, { cg, client, now: NOW })).fired).toBe(0);
    expect(await alertRow(res.status === "created" ? res.alert.id : "")).toMatchObject({
      active: 1,
    });
  });
});

describe("alert tools", () => {
  function ctxFor(userId: string, cg: CoinGeckoClient): ToolContext {
    return {
      cg,
      alerts: {
        create: (token, target) => createAlert(env.DB, userId, token, target, NOW),
        list: () => listAlerts(env.DB, userId, NOW),
        remove: (n) => deleteAlert(env.DB, userId, n, NOW),
      },
    };
  }

  it("create_alert finds the coin and today's price; list and delete use numbers", async () => {
    const w = fakeWorld();
    const u = await makeUser();
    const ctx = ctxFor(u.id, w.cg);
    // The saved search fixture is for "bonk".
    const made = await runTool("create_alert", { query: "BONK", targetNgn: 0.01 }, ctx);
    expect(made).toMatchObject({ ok: true });
    expect(made.data).toMatchObject({
      status: "created",
      token: "Bonk (BONK)",
      alertWhen: expect.stringMatching(/^above ₦0\.01/),
      oneTime: true,
    });
    expect(made.sources.length).toBeGreaterThan(0);

    const listed = await runTool("list_alerts", {}, ctx);
    expect(listed.data).toMatchObject({ alerts: [{ number: 1, token: "Bonk (BONK)" }] });
    const gone = await runTool("delete_alert", { number: 1 }, ctx);
    expect(gone).toMatchObject({ ok: true, data: { alertsLeft: 0 } });
    expect(await runTool("delete_alert", { number: 1 }, ctx)).toMatchObject({
      ok: false,
      error: "not_found",
    });
  });

  it("explains a target that is too far, and says when alerts aren't available", async () => {
    const w = fakeWorld();
    const u = await makeUser();
    const far = await runTool("create_alert", { query: "BONK", targetNgn: 50 }, ctxFor(u.id, w.cg));
    expect(far).toMatchObject({ ok: false, error: "too_far" });
    expect(far.message).toContain("today's price (₦");
    expect(await runTool("list_alerts", {}, { cg: w.cg })).toMatchObject({
      ok: false,
      error: "unavailable",
    });
  });
});

describe("template admin routes", () => {
  const TOKEN = "test-admin-token-for-unit-tests-only";
  beforeEach(async () => {
    await env.DB.prepare("DELETE FROM rate_limits").run();
  });

  function fakeGraph(existing: unknown[]) {
    const posts: Record<string, unknown>[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(String(input));
      expect(url.pathname).toContain("/message_templates");
      if (init?.method === "POST") {
        posts.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return json(200, { id: "123", status: "PENDING", category: "UTILITY" });
      }
      return json(200, { data: existing, paging: { cursors: {} } });
    });
    return posts;
  }

  it("submits the template once, and reports it when it already exists", async () => {
    const posts = fakeGraph([]);
    const res = await app.request(
      "https://sabi.test/admin/smoke/template",
      { method: "POST", headers: { "x-sabi-admin-token": TOKEN } },
      env,
    );
    expect(await res.json()).toMatchObject({
      ok: true,
      created: true,
      template: { status: "PENDING" },
    });
    expect(posts[0]).toMatchObject({
      name: "sabi_price_alert",
      language: "en",
      category: "UTILITY",
      components: [{ type: "BODY", example: { body_text: [["SOL", "₦300,000"]] } }],
    });

    vi.restoreAllMocks();
    const again = fakeGraph([
      {
        id: "123",
        name: "sabi_price_alert",
        status: "APPROVED",
        category: "UTILITY",
        language: "en",
      },
    ]);
    const res2 = await app.request(
      "https://sabi.test/admin/smoke/template",
      { method: "POST", headers: { "x-sabi-admin-token": TOKEN } },
      env,
    );
    expect(await res2.json()).toMatchObject({ created: false, template: { status: "APPROVED" } });
    expect(again).toEqual([]);
  });

  it("a permission error from Meta comes back as a short message, not a crash", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      json(403, { error: { message: "Insufficient permissions to create templates", code: 200 } }),
    );
    const res = await app.request(
      "https://sabi.test/admin/smoke/template",
      { headers: { "x-sabi-admin-token": TOKEN } },
      env,
    );
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ ok: false, code: 200 });
  });
});

describe("WhatsApp health admin routes", () => {
  const TOKEN = "test-admin-token-for-unit-tests-only";
  beforeEach(async () => {
    await env.DB.prepare("DELETE FROM rate_limits").run();
  });

  it("reports each status field on its own, and which apps get the webhooks", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/subscribed_apps")) return json(200, { data: [] });
      const f = url.searchParams.get("fields")!;
      if (f === "messaging_limit_tier") {
        return json(400, { error: { message: "Tried accessing nonexisting field", code: 100 } });
      }
      return json(200, { [f]: f === "status" ? "CONNECTED" : `${f}-value`, id: "x" });
    });
    const res = await app.request(
      "https://sabi.test/admin/smoke/whatsapp",
      { headers: { "x-sabi-admin-token": TOKEN } },
      env,
    );
    const body = (await res.json()) as {
      phone: Record<string, unknown>;
      waba: Record<string, unknown>;
      subscribedApps: unknown;
    };
    expect(body.phone.status).toBe("CONNECTED");
    expect(body.phone.messaging_limit_tier).toMatchObject({ error: expect.any(String) });
    expect(body.waba.health_status).toBe("health_status-value");
    expect(body.subscribedApps).toEqual([]);
    expect(JSON.stringify(body)).not.toContain('"id"');
  });

  it("re-subscribes the app to the business account's webhooks", async () => {
    const calls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      calls.push(`${init?.method} ${new URL(String(input)).pathname}`);
      return json(200, { success: true });
    });
    const res = await app.request(
      "https://sabi.test/admin/whatsapp/subscribe",
      { method: "POST", headers: { "x-sabi-admin-token": TOKEN } },
      env,
    );
    expect(await res.json()).toEqual({ ok: true });
    expect(calls[0]).toMatch(/^POST \/v[\d.]+\/\d+\/subscribed_apps$/);
  });
});
