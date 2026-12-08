import { generateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import { createExecutionContext, createMessageBatch, getQueueResult } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TelegramClient, TelegramError, parseTelegramMessageId } from "../src/clients/telegram";
import { app } from "../src/index";
import { handleQueueBatch, type Answerer } from "../src/queue/consumer";
import type { InboundJob } from "../src/queue/types";
import { splitForTelegram, toTelegramHtml } from "../src/telegram/format";
import { parseTelegramUpdate } from "../src/telegram/parse";

const WEBHOOK = "https://sabi.test/webhooks/telegram";
const SECRET = "x".repeat(40); // A fake webhook secret for tests.
const BOT_TOKEN = "123456:TEST-token";

afterEach(() => vi.restoreAllMocks());

let nextUpdate = 1000;
function update(message: Record<string, unknown>, chatId = 7001, type = "private") {
  nextUpdate++;
  return {
    update_id: nextUpdate,
    message: {
      message_id: nextUpdate,
      date: 1765180000,
      chat: { id: chatId, type },
      from: { id: chatId, is_bot: false, first_name: "Dolapo" },
      ...message,
    },
  };
}

function testEnv(extra: Record<string, unknown> = {}) {
  const send = vi.fn<(job: InboundJob) => Promise<void>>(async () => {});
  const e = {
    ...env,
    TELEGRAM_WEBHOOK_SECRET: SECRET,
    TELEGRAM_BOT_TOKEN: BOT_TOKEN,
    INBOUND_QUEUE: { send },
    ...extra,
  } as unknown as Env;
  return { e, send };
}

function post(payload: unknown, e: Env, secret: string | null = SECRET) {
  return app.request(
    WEBHOOK,
    {
      method: "POST",
      body: JSON.stringify(payload),
      headers: secret === null ? {} : { "X-Telegram-Bot-Api-Secret-Token": secret },
    },
    e,
  );
}

function ok(result: unknown) {
  return new Response(JSON.stringify({ ok: true, result }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

/** Records Telegram API calls (method + params). The token never appears in what's recorded. */
function mockTelegram(handler?: (method: string, params: Record<string, unknown>) => Response) {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    const method = url.split("/").pop()!;
    const params = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    calls.push({ method, params });
    if (handler) return handler(method, params);
    if (method === "sendMessage") return ok({ message_id: 900 + calls.length });
    return ok(true);
  });
  return calls;
}

describe("Telegram formatting", () => {
  it("turns WhatsApp-style bold and italic into HTML tags", () => {
    expect(toTelegramHtml("*Solana (SOL)* now: ₦84,440\n\n_Data by CoinGecko_")).toBe(
      "<b>Solana (SOL)</b> now: ₦84,440\n\n<i>Data by CoinGecko</i>",
    );
    expect(toTelegramHtml("Price check: *✅ fair*.")).toBe("Price check: <b>✅ fair</b>.");
  });

  it("leaves underscores inside addresses, links and names alone", () => {
    const text = "Open https://x.dev/a_b_c?ref=1&y=2 for token_name and snake_case_word";
    expect(toTelegramHtml(text)).toBe(
      "Open https://x.dev/a_b_c?ref=1&amp;y=2 for token_name and snake_case_word",
    );
  });

  it("escapes <, > and & so Telegram never reads them as tags", () => {
    expect(toTelegramHtml("a < b && c > d <script>")).toBe(
      "a &lt; b &amp;&amp; c &gt; d &lt;script&gt;",
    );
  });

  it("splits long replies at paragraph breaks", () => {
    const para = "x".repeat(2000);
    const parts = splitForTelegram(`${para}\n\n${para}\n\n${para}`, 3800);
    expect(parts).toHaveLength(3);
    expect(parts.every((p) => p.length <= 3800)).toBe(true);
    expect(splitForTelegram("short")).toEqual(["short"]);
  });
});

describe("Telegram update parsing", () => {
  it("reads a private text message", () => {
    const u = update({ text: "How much be SOL today?" }, 4242);
    expect(parseTelegramUpdate(u)).toEqual({
      messageId: `tg:4242:${u.message.message_id}`,
      chatId: "4242",
      chatType: "private",
      senderId: expect.any(String),
      name: "Dolapo",
      kind: "text",
      text: "How much be SOL today?",
    });
  });

  it("greets on /start and /help", () => {
    expect(parseTelegramUpdate(update({ text: "/start" }))?.text).toBe("Hi");
    expect(parseTelegramUpdate(update({ text: "/start@sabi_naija_bot hi" }))?.text).toBe("Hi");
    expect(parseTelegramUpdate(update({ text: "/help" }))?.text).toBe("Hi");
    expect(parseTelegramUpdate(update({ text: "/started something" }))?.text).toBe(
      "/started something",
    );
  });

  it("reads voice notes, audio files and forwards", () => {
    const v = parseTelegramUpdate(
      update({ voice: { file_id: "VOICE1", duration: 4, mime_type: "audio/ogg" } }),
    );
    expect(v).toMatchObject({
      kind: "audio",
      mediaId: "VOICE1",
      voice: true,
      mimeType: "audio/ogg",
    });
    const a = parseTelegramUpdate(update({ audio: { file_id: "AUD1", mime_type: "audio/mpeg" } }));
    expect(a).toMatchObject({ kind: "audio", mediaId: "AUD1", mimeType: "audio/mpeg" });
    expect(a?.voice).toBeUndefined();
    const f = parseTelegramUpdate(
      update({ text: "Buy this coin now!", forward_origin: { type: "hidden_user", date: 1 } }),
    );
    expect(f?.forwarded).toBe(true);
  });

  it("ignores groups, channels, bots and non-message updates", () => {
    expect(parseTelegramUpdate(update({ text: "hi" }, -100123, "supergroup"))).toBeNull();
    expect(parseTelegramUpdate(update({ text: "hi" }, -5, "group"))).toBeNull();
    const fromBot = update({ text: "hi" });
    (fromBot.message.from as { is_bot: boolean }).is_bot = true;
    expect(parseTelegramUpdate(fromBot)).toBeNull();
    expect(parseTelegramUpdate({ update_id: 1, edited_message: {} })).toBeNull();
    expect(parseTelegramUpdate(null)).toBeNull();
  });

  it("marks photos and stickers as unsupported", () => {
    expect(parseTelegramUpdate(update({ photo: [{ file_id: "P" }] }))?.kind).toBe("unsupported");
  });
});

describe("POST /webhooks/telegram", () => {
  it("is hidden when Telegram isn't set up", async () => {
    const { e, send } = testEnv({ TELEGRAM_WEBHOOK_SECRET: "" });
    const res = await post(update({ text: "hi" }), e);
    expect(res.status).toBe(404);
    expect(send).not.toHaveBeenCalled();
  });

  it("refuses a wrong or missing secret header", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { e, send } = testEnv();
    expect((await post(update({ text: "hi" }), e, "wrong")).status).toBe(401);
    expect((await post(update({ text: "hi" }), e, null)).status).toBe(401);
    expect(send).not.toHaveBeenCalled();
  });

  it("saves the user and message, then queues one Telegram job", async () => {
    const { e, send } = testEnv();
    const chat = 880000 + Math.floor(Math.random() * 1e5);
    const u = update({ text: "Wetin SOL worth today?" }, chat);
    const res = await post(u, e);
    expect(res.status).toBe(200);
    expect(send).toHaveBeenCalledTimes(1);
    const job = send.mock.calls[0]![0];
    expect(job).toMatchObject({
      type: "telegram_inbound",
      channel: "telegram",
      waId: String(chat),
      waMessageId: `tg:${chat}:${u.message.message_id}`,
      kind: "text",
      text: "Wetin SOL worth today?",
    });
    const user = await env.DB.prepare("SELECT id, wa_id, display_name FROM users WHERE tg_id = ?")
      .bind(String(chat))
      .first<{ id: string; wa_id: string | null; display_name: string }>();
    expect(user).toMatchObject({ id: job.userId, wa_id: null, display_name: "Dolapo" });
    const msg = await env.DB.prepare("SELECT text, direction FROM messages WHERE wa_message_id = ?")
      .bind(job.waMessageId)
      .first();
    expect(msg).toEqual({ text: "Wetin SOL worth today?", direction: "in" });
  });

  it("answers a repeated update only once, and keeps one user per chat", async () => {
    const { e, send } = testEnv();
    const chat = 770000 + Math.floor(Math.random() * 1e5);
    const u = update({ text: "hi" }, chat);
    await post(u, e);
    await post(u, e);
    await post(update({ text: "second message" }, chat), e);
    expect(send).toHaveBeenCalledTimes(2);
    const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM users WHERE tg_id = ?")
      .bind(String(chat))
      .first<{ n: number }>();
    expect(n?.n).toBe(1);
  });

  it("ignores group messages without queuing anything", async () => {
    const { e, send } = testEnv();
    const res = await post(update({ text: "Sabi check this coin" }, -100777, "supergroup"), e);
    expect(res.status).toBe(200);
    expect(send).not.toHaveBeenCalled();
  });

  it("hides a seed phrase before it is stored or queued", async () => {
    const { e, send } = testEnv();
    const words = generateMnemonic(wordlist);
    const chat = 660000 + Math.floor(Math.random() * 1e5);
    await post(update({ text: `my words: ${words}` }, chat), e);
    const job = send.mock.calls[0]![0];
    expect(job.secretWarning).toBe(true);
    expect(job.text).not.toContain(words.split(" ")[3]);
    const row = await env.DB.prepare("SELECT text FROM messages WHERE wa_message_id = ?")
      .bind(job.waMessageId)
      .first<{ text: string }>();
    expect(row?.text).not.toContain(words);
  });

  it("forgets the message if it can't be queued, so Telegram's retry is answered", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { e } = testEnv({
      INBOUND_QUEUE: {
        send: async () => {
          throw new Error("queue down");
        },
      },
    });
    const u = update({ text: "hi" }, 550001);
    const res = await post(u, e);
    expect(res.status).toBe(500);
    const row = await env.DB.prepare("SELECT 1 AS x FROM messages WHERE wa_message_id = ?")
      .bind(`tg:550001:${u.message.message_id}`)
      .first();
    expect(row).toBeNull();
  });
});

describe("Telegram replies through the queue", () => {
  async function queued(text: string, chat: number) {
    const { e, send } = testEnv();
    await post(update({ text }, chat), e);
    return { e, job: send.mock.calls.at(-1)![0] };
  }

  async function run(e: Env, job: InboundJob, brain: Answerer) {
    const batch = createMessageBatch("sabi-inbound", [
      { id: crypto.randomUUID(), timestamp: new Date(), attempts: 1, body: job },
    ]);
    const ctx = createExecutionContext();
    await handleQueueBatch(batch, e, undefined, brain);
    return getQueueResult(batch, ctx);
  }

  it("shows typing, sends the reply as Telegram HTML and stores it", async () => {
    const chat = 440000 + Math.floor(Math.random() * 1e5);
    const { e, job } = await queued("How much be SOL?", chat);
    const calls = mockTelegram();
    const seen: unknown[] = [];
    const brain: Answerer = async (_env, args) => {
      seen.push(args);
      return { text: "*Solana (SOL)* na ₦84,440 today.\n\n_Data by CoinGecko_" };
    };
    const result = await run(e, job, brain);

    expect(result.explicitAcks).toHaveLength(1);
    expect(seen[0]).toMatchObject({ channel: "telegram", text: "How much be SOL?" });
    expect(calls.map((c) => c.method)).toEqual(["sendChatAction", "sendMessage"]);
    expect(calls[0]!.params).toEqual({ chat_id: String(chat), action: "typing" });
    expect(calls[1]!.params).toMatchObject({
      chat_id: String(chat),
      parse_mode: "HTML",
      text: "<b>Solana (SOL)</b> na ₦84,440 today.\n\n<i>Data by CoinGecko</i>",
    });
    const out = await env.DB.prepare(
      "SELECT text, wa_message_id FROM messages WHERE user_id = ? AND direction = 'out'",
    )
      .bind(job.userId)
      .first<{ text: string; wa_message_id: string }>();
    expect(out?.text).toContain("*Solana (SOL)*");
    expect(parseTelegramMessageId(out!.wa_message_id)?.chatId).toBe(String(chat));
  });

  it("deletes everything after 'delete my data' then 'YES DELETE'", async () => {
    const chat = 330000 + Math.floor(Math.random() * 1e5);
    const brain: Answerer = async () => ({ text: "should not be called" });
    const first = await queued("delete my data", chat);
    const calls = mockTelegram();
    await run(first.e, first.job, brain);
    const second = await queued("YES DELETE", chat);
    await run(second.e, second.job, brain);

    const sent = calls.filter((c) => c.method === "sendMessage").map((c) => String(c.params.text));
    expect(sent).toHaveLength(2);
    const user = await env.DB.prepare("SELECT 1 AS x FROM users WHERE tg_id = ?")
      .bind(String(chat))
      .first();
    expect(user).toBeNull();
  });
});

describe("TelegramClient", () => {
  const client = new TelegramClient({ token: BOT_TOKEN });

  it("downloads a voice note through getFile", async () => {
    const urls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      urls.push(url);
      if (url.endsWith("/getFile")) return ok({ file_path: "voice/file_7.oga", file_size: 3 });
      return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
    });
    const media = await client.downloadMedia("VOICE1");
    expect(media.mimeType).toBe("audio/ogg");
    expect(media.data.byteLength).toBe(3);
    expect(urls[1]).toBe(`https://api.telegram.org/file/bot${BOT_TOKEN}/voice/file_7.oga`);
  });

  it("refuses files that are too large", async () => {
    mockTelegram(() => ok({ file_path: "voice/big.oga", file_size: 50_000_000 }));
    await expect(client.downloadMedia("BIG")).rejects.toMatchObject({ status: 413 });
  });

  it("sends plain text if Telegram can't read the formatting", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const calls = mockTelegram((method, params) =>
      params.parse_mode
        ? new Response(
            JSON.stringify({
              ok: false,
              error_code: 400,
              description: "Bad Request: can't parse entities",
            }),
            { status: 400 },
          )
        : ok({ message_id: 5 }),
    );
    expect(await client.sendText("42", "*hi*")).toBe("tg:42:5");
    expect(calls[1]!.params).toEqual({
      chat_id: "42",
      text: "*hi*",
      link_preview_options: { is_disabled: true },
    });
  });

  it("marks rate limits and outages as retryable, but not a blocked bot", () => {
    expect(new TelegramError("x", 429).retryable).toBe(true);
    expect(new TelegramError("x", 502).retryable).toBe(true);
    expect(new TelegramError("Forbidden: bot was blocked by the user", 403).retryable).toBe(false);
  });
});

describe("admin Telegram setup", () => {
  const admin = { "x-sabi-admin-token": "test-admin-token-for-unit-tests-only" };

  it("points the bot at the webhook with the secret", async () => {
    const { e } = testEnv();
    const calls = mockTelegram((method) => {
      if (method === "getMe") return ok({ id: 1, first_name: "Sabi", username: "sabi_test_bot" });
      if (method === "getWebhookInfo") {
        return ok({ url: "https://sabi.test/webhooks/telegram", pending_update_count: 0 });
      }
      return ok(true);
    });
    const res = await app.request(
      "https://sabi.test/admin/telegram/setup",
      { method: "POST", headers: admin },
      e,
    );
    const body = (await res.json()) as Record<string, unknown>;
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ ok: true, bot: "sabi_test_bot" });
    expect(JSON.stringify(body)).not.toContain(SECRET);
    const set = calls.find((c) => c.method === "setWebhook")!;
    expect(set.params).toMatchObject({
      url: new URL("/webhooks/telegram", env.PUBLIC_BASE_URL).toString(),
      secret_token: SECRET,
      allowed_updates: ["message", "my_chat_member"],
    });
    // Group Privacy off, so "@sabi" on a reply to someone else's message reaches Sabi.
    expect(calls.find((c) => c.method === "setMySettings")?.params).toEqual({
      can_read_all_group_messages: true,
    });
    expect(body).toMatchObject({ privacy: "off" });
  });

  it("is locked without the admin token", async () => {
    const { e } = testEnv();
    const res = await app.request("https://sabi.test/admin/telegram/status", {}, e);
    expect(res.status).toBe(401);
  });
});
