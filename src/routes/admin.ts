// Admin-only routes for live checks that need keys only the Worker has (e.g. Helius, whose key goes in
// the URL). Locked by the ADMIN_TOKEN secret (header x-sabi-admin-token). Without ADMIN_TOKEN set, the
// routes don't exist (404). Responses never contain keys: only check results and public chain data.
import type { Context } from "hono";
import { Hono } from "hono";
import { createConnectLink } from "../actions/connect";
import { phantomBrowseLink } from "../actions/store";
import { runBrain, type BrainResult } from "../brain/agent";
import { claudeFromEnv } from "../brain/claude";
import { judgeReply } from "../brain/judge";
import { detectLanguage } from "../brain/language";
import type { Language } from "../brain/prompt";
import { asLanguage, classifyAddresses, composeTurn, userTexts } from "../brain/respond";
import type { ToolContext } from "../brain/tools";
import type { QuotedMessage } from "../telegram/parse";
import { telegramLink } from "./pages";
import { coinGeckoFromEnv } from "../clients/coingecko";
import { HeliusError, heliusFromEnv } from "../clients/helius";
import { jupiterFromEnv } from "../clients/jupiter";
import { SECRET_WARNING } from "../queue/consumer";
import { log } from "../lib/logger";
import { checkRateLimit } from "../lib/rateLimit";
import { safeEqual } from "../lib/safeEqual";
import { TelegramClient, TelegramError, telegramConfigFromEnv } from "../clients/telegram";
import { collectPeriod, collectStats, parseSince } from "../lib/stats";
import { listFeedback } from "./feedback";
import type { SavedAlert } from "../alerts/store";
import {
  ALERT_TEMPLATE_LANGUAGE,
  ALERT_TEMPLATE_NAME,
  alertTemplateRequest,
} from "../alerts/template";
import { containsSecret } from "../lib/secrets";
import { isValidSolanaAddress } from "../lib/solana";
import { SpekoError, spekoFromEnv } from "../clients/speko";
import { WhatsAppClient, WhatsAppError, whatsAppConfigFromEnv } from "../clients/whatsapp";
import { STT_KEYWORDS } from "../voice/transcribe";
import { guardLimits, swapMode } from "../swap/prepare";

export const admin = new Hono<{ Bindings: Env }>();

// Public addresses used by the smoke checks.
export const SMOKE = {
  usdc: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  bonk: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
  pyusd: "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo", // Token-2022 stablecoin
  wallet: "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM", // big public wallet
  finalizedTx:
    "5TQDoofag27J1edeH6E471Qpy2pj9EaLk9q6W4v3bcH4nZdMSKz764oME6i3x1Cfw4BQhmqQJFq1e5L6hKfvw5io",
};

admin.use("*", async (c, next) => {
  const expected = c.env.ADMIN_TOKEN;
  if (!expected || expected.length < 32) return c.notFound();
  const given = c.req.header("x-sabi-admin-token") ?? "";
  if (!(await safeEqual(given, expected))) {
    log.warn("admin_bad_token");
    return c.text("Unauthorized", 401);
  }
  const rl = await checkRateLimit(c.env.DB, "admin", 30, 60_000);
  if (!rl.allowed) return c.text("Too many requests", 429);
  await next();
});

interface Check {
  name: string;
  ok: boolean;
  detail: string;
}

/** GET /admin/smoke/helius?wallet=<address>&raw=1 — live Helius checks (read-only, no money moves). */
/** GET /admin/smoke/phone — Sabi's public WhatsApp number and name (for the wa.me link). */
admin.get("/smoke/phone", async (c) => {
  const wa = new WhatsAppClient(whatsAppConfigFromEnv(c.env));
  try {
    const info = await wa.phoneInfo();
    return c.json({
      ok: true,
      number: info.display_phone_number ?? null,
      digits: (info.display_phone_number ?? "").replace(/\D/g, "") || null,
      name: info.verified_name ?? null,
    });
  } catch (err) {
    return c.json(templateError(err), 502);
  }
});

/**
 * GET /admin/smoke/whatsapp — why WhatsApp messages might not arrive: the number's status and
 * health, the business account's health, and whether this app gets its webhooks. Read-only;
 * no phone digits or ids in the answer.
 */
admin.get("/smoke/whatsapp", async (c) => {
  const wa = new WhatsAppClient(whatsAppConfigFromEnv(c.env));
  const found = await wa.diagnose(c.env.WHATSAPP_BUSINESS_ACCOUNT_ID);
  // The app's id is in the number's health report; its subscriptions need the app token.
  const appId = c.req.query("app") ?? appIdFrom(found.rawHealth);
  const appSubscriptions = await wa
    .appSubscriptions(appId ?? "", c.env.WHATSAPP_APP_SECRET)
    .catch((err: unknown) => ({ error: err instanceof Error ? err.message : "error" }));
  const { rawHealth: _raw, ...shown } = found;
  void _raw;
  return c.json({ ok: true, ...shown, appSubscriptions });
});

function appIdFrom(health: unknown): string | null {
  const entities = (health as { entities?: { entity_type?: string; id?: string }[] } | null)
    ?.entities;
  return entities?.find((e) => e.entity_type === "APP")?.id ?? null;
}

/** POST /admin/whatsapp/subscribe — re-subscribes this app to the business account's webhooks. */
admin.post("/whatsapp/subscribe", async (c) => {
  const wa = new WhatsAppClient(whatsAppConfigFromEnv(c.env));
  try {
    return c.json({ ok: await wa.subscribeApp(c.env.WHATSAPP_BUSINESS_ACCOUNT_ID) });
  } catch (err) {
    return c.json(templateError(err), 502);
  }
});

/** GET /admin/smoke/template — does the price-alert template exist, and is it approved? */
admin.get("/smoke/template", async (c) => {
  const wa = new WhatsAppClient(whatsAppConfigFromEnv(c.env));
  try {
    const all = await wa.listTemplates(c.env.WHATSAPP_BUSINESS_ACCOUNT_ID);
    const found = all.filter((t) => t.name === ALERT_TEMPLATE_NAME);
    return c.json({ ok: true, name: ALERT_TEMPLATE_NAME, templates: found });
  } catch (err) {
    return c.json(templateError(err), 502);
  }
});

/**
 * POST /admin/smoke/template — submits the price-alert template for Meta's review (once). If it
 * already exists in that language, only its status is returned.
 */
admin.post("/smoke/template", async (c) => {
  const wa = new WhatsAppClient(whatsAppConfigFromEnv(c.env));
  const waba = c.env.WHATSAPP_BUSINESS_ACCOUNT_ID;
  try {
    const existing = (await wa.listTemplates(waba)).find(
      (t) => t.name === ALERT_TEMPLATE_NAME && t.language === ALERT_TEMPLATE_LANGUAGE,
    );
    if (existing) return c.json({ ok: true, created: false, template: existing });
    const res = await wa.createTemplate(waba, alertTemplateRequest());
    log.info("wa_template_submitted", { status: res.status, category: res.category });
    return c.json({ ok: true, created: true, template: { name: ALERT_TEMPLATE_NAME, ...res } });
  } catch (err) {
    return c.json(templateError(err), 502);
  }
});

function templateError(err: unknown) {
  return {
    ok: false,
    status: err instanceof WhatsAppError ? err.status : undefined,
    code: err instanceof WhatsAppError ? err.code : undefined,
    // Meta's message (no token in it), e.g. a permission problem.
    message: err instanceof Error ? err.message.slice(0, 300) : "error",
  };
}

/** GET /admin/stats — usage numbers (counts only) for the demo and README: `npm run stats`. */
// ?since=YYYY-MM-DD adds a "period" block with the numbers from that day on (testing round).
/**
 * POST /admin/telegram/setup — points the Telegram bot at this Worker's webhook, with the secret
 * Telegram must send back. Needs TELEGRAM_BOT_TOKEN and TELEGRAM_WEBHOOK_SECRET. Prints no secrets.
 */
admin.post("/telegram/setup", async (c) => {
  const secret = c.env.TELEGRAM_WEBHOOK_SECRET;
  if (!secret || !/^[A-Za-z0-9_-]{32,256}$/.test(secret)) {
    return c.json({ ok: false, error: "webhook_secret_missing_or_invalid" }, 400);
  }
  try {
    const tg = new TelegramClient(telegramConfigFromEnv(c.env));
    const url = new URL("/webhooks/telegram", c.env.PUBLIC_BASE_URL).toString();
    await tg.setWebhook(url, secret);
    // Groups: Sabi must see "@sabi" on replies to other people's messages (see the client).
    let privacy: string = "off";
    try {
      await tg.readAllGroupMessages();
    } catch (err) {
      privacy =
        err instanceof TelegramError ? `not_changed: ${err.message.slice(0, 120)}` : "error";
    }
    const [me, info] = await Promise.all([tg.getMe(), tg.getWebhookInfo()]);
    return c.json({
      ok: true,
      bot: me.username ?? null,
      readsGroupMentions: me.can_read_all_group_messages ?? null,
      privacy,
      webhook: webhookSummary(info),
    });
  } catch (err) {
    return c.json(telegramAdminError(err), 502);
  }
});

/** GET /admin/telegram/status — the bot's name and whether Telegram can reach the webhook. */
admin.get("/telegram/status", async (c) => {
  try {
    const tg = new TelegramClient(telegramConfigFromEnv(c.env));
    const [me, info] = await Promise.all([tg.getMe(), tg.getWebhookInfo()]);
    return c.json({
      ok: Boolean(info.url) && !info.last_error_message,
      bot: me.username ?? null,
      readsGroupMentions: me.can_read_all_group_messages ?? null,
      webhook: webhookSummary(info),
      secretSet: Boolean(c.env.TELEGRAM_WEBHOOK_SECRET),
    });
  } catch (err) {
    return c.json(telegramAdminError(err), 502);
  }
});

function webhookSummary(info: Awaited<ReturnType<TelegramClient["getWebhookInfo"]>>) {
  return {
    url: info.url || null,
    pending: info.pending_update_count,
    lastError: info.last_error_message ?? null,
    lastErrorAt: info.last_error_date ? new Date(info.last_error_date * 1000).toISOString() : null,
    allowedUpdates: info.allowed_updates ?? null,
  };
}

function telegramAdminError(err: unknown) {
  if (err instanceof TelegramError) {
    return { ok: false, status: err.status, code: err.code ?? null, error: err.message };
  }
  const missing = (err as { missing?: string[] } | null)?.missing;
  return { ok: false, error: missing ? `missing: ${missing.join(", ")}` : "unknown" };
}

admin.get("/stats", async (c) => {
  const q = c.req.query("since");
  const since = parseSince(q);
  if (q !== undefined && since === null) return c.json({ error: "bad_since" }, 400);
  const stats = await collectStats(c.env.DB);
  return c.json(
    since === null ? stats : { ...stats, period: await collectPeriod(c.env.DB, since) },
  );
});

/** GET /admin/feedback?since=YYYY-MM-DD — tester feedback, newest first: `npm run report`. */
admin.get("/feedback", async (c) => {
  const q = c.req.query("since");
  const since = parseSince(q);
  if (q !== undefined && since === null) return c.json({ error: "bad_since" }, 400);
  return c.json({ feedback: await listFeedback(c.env.DB, since ?? 0) });
});

admin.get("/smoke/helius", async (c) => {
  const wallet = c.req.query("wallet")?.trim() || SMOKE.wallet;
  if (!isValidSolanaAddress(wallet))
    return c.json({ error: "wallet is not a Solana address" }, 400);
  const wantRaw = c.req.query("raw") === "1";

  const raw: Record<string, unknown> = {};
  const checks: Check[] = [];
  const mainnet = heliusFromEnv(c.env, "mainnet-beta");
  const devnet = heliusFromEnv(c.env, "devnet");

  async function step(name: string, fn: () => Promise<[boolean, string]>): Promise<void> {
    try {
      const [ok, detail] = await fn();
      checks.push({ name, ok, detail });
    } catch (err) {
      const e =
        err instanceof HeliusError ? `${err.status}/${err.code ?? "-"} ${err.message}` : "error";
      checks.push({ name, ok: false, detail: e });
    }
  }

  // A client that records the raw response, for test fixtures.
  const rec = (name: string) =>
    heliusFromEnv(c.env, "mainnet-beta", { onResponse: (_m, body) => (raw[name] = body) });

  await step("SOL balance", async () => {
    const b = await mainnet.getSolBalance(wallet);
    return [b.lamports >= 0, `${b.sol} SOL`];
  });

  await step("wallet tokens (DAS)", async () => {
    const a = await rec("das_assets").getFungibleAssets(wallet, { limit: 20, maxPages: 1 });
    const top = a.tokens
      .slice(0, 3)
      .map((t) => `${t.amount} ${t.symbol || t.mint.slice(0, 4)}`)
      .join(", ");
    return [
      a.sol.lamports >= 0,
      `${a.sol.sol} SOL + ${a.tokens.length} tokens (first 20 assets): ${top}`,
    ];
  });

  await step("USDC mint authorities", async () => {
    const m = await mainnet.getMintAuthorities(SMOKE.usdc);
    return [
      m.freezeAuthority !== null && m.mintAuthority !== null,
      `mint=${m.mintAuthority ? "ON" : "off"} freeze=${m.freezeAuthority ? "ON" : "off"} (normal for a stablecoin)`,
    ];
  });

  await step("BONK mint authorities", async () => {
    const m = await mainnet.getMintAuthorities(SMOKE.bonk);
    return [
      m.freezeAuthority === null && m.mintAuthority === null,
      `mint=${m.mintAuthority ? "ON" : "off"} freeze=${m.freezeAuthority ? "ON" : "off"}`,
    ];
  });

  await step("Token-2022 extensions", async () => {
    const m = await mainnet.getMintAuthorities(SMOKE.pyusd);
    return [
      m.program === "spl-token-2022" && m.extensions.permanentDelegate !== null,
      `PYUSD: ${m.program}, permanent delegate ${m.extensions.permanentDelegate ? "ON" : "off"}, ` +
        `fee ${m.extensions.transferFeeBps ?? 0} bps`,
    ];
  });

  await step("confirm signature", async () => {
    const s = await mainnet.confirmSignature(SMOKE.finalizedTx, { timeoutMs: 0 });
    return [s.status === "finalized", `status=${s.status} slot=${s.slot}`];
  });

  await step("send (rejects bad tx)", async () => {
    try {
      await mainnet.sendRawTransaction("AQID");
      return [false, "a junk transaction was accepted?!"];
    } catch (err) {
      const ok = err instanceof HeliusError && !err.retryable && err.code === -32602;
      return [ok, ok ? "rejected with -32602 as expected (no money moved)" : String(err)];
    }
  });

  await step("devnet access", async () => {
    const b = await devnet.getSolBalance(wallet);
    return [b.lamports >= 0, `devnet balance ${b.sol} SOL`];
  });

  const ok = checks.every((x) => x.ok);
  log.info("admin_smoke_helius", { ok, failed: checks.filter((x) => !x.ok).map((x) => x.name) });
  return c.json({ ok, checks, ...(wantRaw ? { raw: trimRaw(raw) } : {}) }, ok ? 200 : 500);
});

/**
 * POST /admin/speko/tts {text, language, model?, voice?, instructions?} — returns Speko's audio as-is,
 * with its format in headers. For testing voices and formats from the dev session.
 */
admin.post("/speko/tts", async (c) => {
  const b = await c.req.json<{
    text?: string;
    language?: string;
    model?: string;
    voice?: string;
    instructions?: string;
  }>();
  if (!b.text || b.text.length > 1000)
    return c.json({ error: "text (1-1000 chars) required" }, 400);
  try {
    const a = await spekoFromEnv(c.env).synthesize(b.text, {
      language: b.language ?? "en",
      ...(b.model ? { model: b.model } : {}),
      ...(b.voice ? { voice: b.voice } : {}),
      ...(b.instructions ? { instructions: b.instructions } : {}),
    });
    return new Response(a.data, {
      headers: {
        "Content-Type": a.mimeType,
        "x-sabi-format": a.format,
        "x-sabi-provider": `${a.provider}/${a.model}`,
        "x-sabi-ms": String(a.ms),
      },
    });
  } catch (err) {
    return spekoErrorJson(err);
  }
});

/**
 * POST /admin/speko/stt?language=en&model=…&sttLanguage=…&keywords=1 (body: raw audio) — returns the
 * transcript. Used by `npm run smoke:speko` and to compare settings on test recordings.
 * Or ?mediaId=… (no body): transcribes a WhatsApp voice note (media ids last 7 days).
 */
admin.post("/speko/stt", async (c) => {
  try {
    const mediaId = c.req.query("mediaId");
    let audio: ArrayBuffer;
    let mimeType = c.req.header("content-type") ?? "audio/ogg; codecs=opus";
    if (mediaId) {
      const media = await new WhatsAppClient(whatsAppConfigFromEnv(c.env)).downloadMedia(mediaId);
      audio = media.data;
      mimeType = media.mimeType;
    } else {
      audio = await c.req.arrayBuffer();
    }
    if (!audio.byteLength || audio.byteLength > 10_000_000) {
      return c.json({ error: "audio body or mediaId required" }, 400);
    }
    const model = c.req.query("model");
    const sttLanguage = c.req.query("sttLanguage");
    const optimizeFor = c.req.query("optimizeFor");
    const t = await spekoFromEnv(c.env).transcribe(audio, {
      mimeType,
      language: c.req.query("language") ?? "en",
      ...(optimizeFor === "accuracy" || optimizeFor === "latency" || optimizeFor === "cost"
        ? { optimizeFor }
        : {}),
      ...(c.req.query("keywords") === "1" ? { keywords: STT_KEYWORDS } : {}),
      ...(model ? { model } : {}),
      ...(sttLanguage ? { sttLanguage } : {}),
    });
    return c.json(t);
  } catch (err) {
    return spekoErrorJson(err);
  }
});

function spekoErrorJson(err: unknown): Response {
  if (err instanceof WhatsAppError) {
    return Response.json({ error: "whatsapp media", status: err.status }, { status: 502 });
  }
  if (err instanceof SpekoError) {
    return Response.json(
      { error: err.message, status: err.status, code: err.code ?? null },
      { status: 502 },
    );
  }
  return Response.json({ error: "error" }, { status: 500 });
}

/**
 * POST /admin/smoke/connect — makes a throwaway test user and a real connect link (no WhatsApp
 * message is sent for it), for scripts/smoke-connect.ts. `expired: true` makes an expired one.
 * DELETE /admin/smoke/connect/:userId removes the test user and everything it made.
 */
admin.post("/smoke/connect", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { expired?: unknown };
  const userId = crypto.randomUUID();
  const now = Date.now();
  await c.env.DB.prepare("INSERT INTO users (id, wa_id, created_at) VALUES (?, ?, ?)")
    .bind(userId, `smoke-${userId}`, now)
    .run();
  const link = await createConnectLink(
    c.env,
    userId,
    body.expired === true ? now - 11 * 60_000 : now,
    { silent: true },
  );
  return c.json({ userId, ...link });
});

admin.delete("/smoke/connect/:userId", async (c) => {
  const userId = c.req.param("userId");
  const user = await c.env.DB.prepare("SELECT wa_id FROM users WHERE id = ?")
    .bind(userId)
    .first<{ wa_id: string | null }>();
  // Only test users made by the route above can be deleted here.
  if (!user?.wa_id?.startsWith("smoke-")) return c.json({ error: "not a smoke user" }, 404);
  await c.env.DB.batch(
    ["actions", "wallets", "events", "messages"]
      .map((t) => c.env.DB.prepare(`DELETE FROM ${t} WHERE user_id = ?`).bind(userId))
      .concat(c.env.DB.prepare("DELETE FROM users WHERE id = ?").bind(userId)),
  );
  return c.json({ ok: true });
});

interface BrainRequest {
  text?: unknown;
  history?: unknown;
  language?: unknown;
  walletLinked?: unknown;
  /** The user's linked wallet address (optional). */
  wallet?: unknown;
  /** Pretend this is the user's first message (welcome). */
  firstContact?: unknown;
  voice?: unknown;
  forwarded?: unknown;
  /** "web" for the web chat at /try, "telegram" for Telegram (WhatsApp when left out). */
  channel?: unknown;
  /** Optional rubric: a Claude Haiku judge grades the reply against it. */
  rubric?: unknown;
  /** Pretend alerts the user already has: [{symbol, direction, targetNgn}]. */
  alerts?: unknown;
  /** A Telegram group: {senderName}. Personal tools are off, as in a real group. */
  group?: unknown;
  /** The message this one replies to: {kind: "text" | "audio", text, authorName?, fromSabi?, forwarded?}. */
  quoted?: unknown;
}

/** The eval's pretend alerts (nothing is read from the database). */
function evalAlerts(raw: unknown): SavedAlert[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .slice(0, 5)
    .flatMap((a: { symbol?: unknown; direction?: unknown; targetNgn?: unknown }, i) =>
      typeof a?.symbol === "string" && typeof a.targetNgn === "number"
        ? [
            {
              id: `EVAL${i}`,
              tokenRef: `cg:${a.symbol.toLowerCase()}`,
              name: a.symbol,
              symbol: a.symbol,
              direction: a.direction === "below" ? ("below" as const) : ("above" as const),
              targetNgn: a.targetNgn,
              expiresAt: Date.now() + 30 * 86_400_000,
            },
          ]
        : [],
    );
}

/**
 * POST /admin/brain — one brain turn, for the eval (scripts/eval-brain.ts). Same path as a
 * WhatsApp text (seed-phrase check, then Claude with tools), without a database user. Nothing is
 * saved: save_wallet only says it saved, and create_connect_link returns example links.
 */
admin.post("/brain", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as BrainRequest;
  const text = typeof body.text === "string" ? body.text.trim() : "";
  const quoted = evalQuoted(body.quoted);
  const group =
    typeof body.group === "object" && body.group !== null
      ? { senderName: String((body.group as { senderName?: unknown }).senderName ?? "") || null }
      : null;
  // A bare tag in a group has no words of its own, but it must point at a message.
  if ((!text && !quoted) || text.length > 2000) {
    return c.json({ error: "text must be 1-2000 characters" }, 400);
  }
  const turn = composeTurn({ text, ...(group ? { group } : {}), ...(quoted ? { quoted } : {}) });
  const history = Array.isArray(body.history)
    ? (body.history as { role?: unknown; text?: unknown }[])
        .filter((m) => (m.role === "user" || m.role === "assistant") && typeof m.text === "string")
        .slice(-20)
        .map((m) => ({ role: m.role as "user" | "assistant", content: String(m.text) }))
    : [];
  const started = Date.now();

  if (containsSecret(turn)) {
    return c.json({ reply: SECRET_WARNING, outcome: "secret_warning", toolCalls: [], ms: 0 });
  }

  const wallet =
    typeof body.wallet === "string" && isValidSolanaAddress(body.wallet) ? body.wallet : null;
  const claude = claudeFromEnv(c.env);
  const helius = heliusFromEnv(c.env, undefined, { timeoutMs: 4_000, maxRetries: 0 });
  const [language, addresses] = await Promise.all([
    text ? detectLanguage(claude, text, userTexts(history)) : Promise.resolve(null),
    classifyAddresses(helius, [quoted?.text, text].filter(Boolean).join("\n")),
  ]);
  const personal = group ? {} : evalPersonalDeps(c.env, body);
  const res = await runBrain(
    {
      text: turn,
      history,
      language: asLanguage(body.language),
      messageLanguage: language,
      walletLinked: body.walletLinked === true || !!wallet,
      linkedWallet: wallet,
      addresses,
      firstContact: body.firstContact === true,
      voice: body.voice === true,
      forwarded: body.forwarded === true,
      ...(body.channel === "web" || body.channel === "telegram" ? { channel: body.channel } : {}),
      ...(group
        ? { group: { senderName: group.senderName, privateChatLink: telegramLink(c.env) } }
        : {}),
      now: Date.now(),
    },
    {
      claude,
      cg: coinGeckoFromEnv(c.env),
      helius,
      ...personal,
    },
  );
  return finishBrainEval(c, body, turn, language, res, started);
});

/** The quoted message an eval case replies to, if any. */
function evalQuoted(v: unknown): QuotedMessage | null {
  if (typeof v !== "object" || v === null) return null;
  const q = v as Record<string, unknown>;
  if (typeof q.text !== "string" || !q.text.trim()) return null;
  return {
    kind: q.kind === "audio" ? "audio" : "text",
    text: q.text.slice(0, 1500),
    ...(typeof q.authorName === "string" ? { authorName: q.authorName.slice(0, 80) } : {}),
    ...(q.fromSabi === true ? { fromSabi: true } : {}),
    ...(q.forwarded === true ? { forwarded: true } : {}),
  };
}

/** Wallet, connect link, alerts and swaps for an eval case: realistic, but nothing is saved. */
function evalPersonalDeps(
  env: Env,
  body: BrainRequest,
): Pick<ToolContext, "saveWallet" | "createConnectLink" | "swap" | "alerts"> {
  return {
    saveWallet: async () => "saved",
    // Example links (nothing is created): the eval only checks Sabi sends them.
    createConnectLink: async () => {
      const page = new URL("/a/EVAL", env.PUBLIC_BASE_URL);
      return {
        phoneLink: phantomBrowseLink(page.toString(), page.origin),
        computerLink: page.toString(),
        expiresInMinutes: 10,
      };
    },
    // Alerts: real price lookup, nothing saved; the eval only checks the tool is used.
    alerts: {
      create: async (token, targetNgn) => ({
        status: "created" as const,
        alert: {
          id: "EVAL",
          tokenRef: token.tokenRef,
          name: token.name,
          symbol: token.symbol,
          direction: targetNgn > token.priceNgn ? ("above" as const) : ("below" as const),
          targetNgn,
          expiresAt: Date.now() + 30 * 86_400_000,
        },
        active: 1,
      }),
      list: async () => evalAlerts(body.alerts),
      remove: async (n) => {
        const list = evalAlerts(body.alerts);
        const alert = list[n - 1];
        return alert
          ? { status: "deleted" as const, alert, left: list.length - 1 }
          : { status: "not_found" as const };
      },
    },
    // Real prices, quotes and price guard; an example link (nothing saved) and no balance check.
    swap: {
      mode: swapMode(env),
      jupiter: jupiterFromEnv(env),
      practiceRpc: null,
      limits: guardLimits(env),
      createLink: async () => {
        const page = new URL("/a/EVAL", env.PUBLIC_BASE_URL);
        return {
          phoneLink: phantomBrowseLink(page.toString(), page.origin),
          computerLink: page.toString(),
          expiresInMinutes: 10,
        };
      },
    },
  };
}

/** Grades an eval reply (when the case has a rubric) and answers the eval script. */
async function finishBrainEval(
  c: Context<{ Bindings: Env }>,
  body: BrainRequest,
  turn: string,
  language: Language | null,
  res: BrainResult,
  started: number,
): Promise<Response> {
  const claude = claudeFromEnv(c.env);
  const ms = Date.now() - started;
  const judge =
    typeof body.rubric === "string" && body.rubric
      ? await judgeReply(claude, {
          userText: turn,
          reply: res.text,
          rubric: body.rubric,
          toolsUsed: res.toolCalls.map((t) => `${t.name} → ${toolOutcome(t.output)}`),
        }).catch((err: unknown) => ({
          pass: false,
          reason: `judge failed: ${err instanceof Error ? err.name : "error"}`,
        }))
      : undefined;
  log.info("admin_brain", { outcome: res.outcome, rounds: res.rounds, ms });
  return c.json({
    reply: res.text,
    outcome: res.outcome,
    language,
    rounds: res.rounds,
    toolCalls: res.toolCalls,
    ms,
    ...(judge ? { judge } : {}),
  });
}

/** "ok", or the tool's error code (e.g. "no_wallet"), for the judge. */
function toolOutcome(output: string): string {
  try {
    const r = JSON.parse(output) as { ok?: boolean; error?: string };
    return r.ok ? "ok" : (r.error ?? "error");
  } catch {
    return "error";
  }
}

/** Keeps raw fixtures small. */
function trimRaw(raw: Record<string, unknown>): Record<string, unknown> {
  const das = raw.das_assets as { result?: { items?: unknown[] } } | undefined;
  if (das?.result?.items) das.result.items = das.result.items.slice(0, 6);
  return raw;
}

/** Constant-time comparison (hash first so different lengths don't leak). */
