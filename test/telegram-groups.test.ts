// #52: Sabi in Telegram groups. Only messages that tag Sabi (or reply to it) are read; a tag on
// someone else's message brings that message along; tagged voice notes are transcribed; replies
// land under the asker's message in the same topic; leaving a group deletes its data.
import { generateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import { createExecutionContext, createMessageBatch, getQueueResult } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../src/index";
import { handleQueueBatch, type Answerer } from "../src/queue/consumer";
import type { InboundJob } from "../src/queue/types";
import type { RespondArgs } from "../src/brain/respond";
import {
  parseMembershipUpdate,
  parseTelegramUpdate,
  type BotIdentity,
} from "../src/telegram/parse";

const WEBHOOK = "https://sabi.test/webhooks/telegram";
const SECRET = "x".repeat(40); // A fake webhook secret for tests.
const BOT_TOKEN = "123456:TEST-token";
const BOT: BotIdentity = { username: "sabitgai_bot", id: "123456" };
const BOT_USER = { id: 123456, is_bot: true, first_name: "Sabi", username: "sabitgai_bot" };
const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const ADA = { id: 55, is_bot: false, first_name: "Ada" };
const TUNDE = { id: 66, is_bot: false, first_name: "Tunde" };

let logs: string[] = [];
beforeEach(() => {
  logs = [];
  const keep = (...a: unknown[]) => void logs.push(a.map(String).join(" "));
  vi.spyOn(console, "log").mockImplementation(keep);
  vi.spyOn(console, "warn").mockImplementation(keep);
  vi.spyOn(console, "error").mockImplementation(keep);
});
afterEach(() => vi.restoreAllMocks());

let next = 5000;
const newGroup = () => -1_000_000_000 - Math.floor(Math.random() * 1e8);

/** A group message. `text` gets a mention entity for every "@sabitgai_bot" in it. */
function groupUpdate(
  chatId: number,
  message: Record<string, unknown> & { text?: string },
  from: Record<string, unknown> = ADA,
) {
  next++;
  const entities =
    typeof message.text === "string"
      ? [...message.text.matchAll(/@\w+/g)].map((m) => ({
          type: "mention",
          offset: m.index,
          length: m[0].length,
        }))
      : undefined;
  return {
    update_id: next,
    message: {
      message_id: next,
      date: 1765180000,
      chat: { id: chatId, type: "supergroup", title: "Lagos Crypto Gang" },
      from,
      ...(entities?.length ? { entities } : {}),
      ...message,
    },
  };
}

const tundeSays = (text: string) => ({ message_id: 1, date: 1, chat: {}, from: TUNDE, text });

function testEnv() {
  const send = vi.fn<(job: InboundJob) => Promise<void>>(async () => {});
  const e = {
    ...env,
    TELEGRAM_WEBHOOK_SECRET: SECRET,
    TELEGRAM_BOT_TOKEN: BOT_TOKEN,
    TELEGRAM_BOT_USERNAME: "sabitgai_bot",
    SPEKO_API_KEY: "sk_test",
    INBOUND_QUEUE: { send },
  } as unknown as Env;
  return { e, send };
}

const post = (payload: unknown, e: Env) =>
  app.request(
    WEBHOOK,
    {
      method: "POST",
      body: JSON.stringify(payload),
      headers: { "X-Telegram-Bot-Api-Secret-Token": SECRET },
    },
    e,
  );

const ok = (result: unknown) =>
  new Response(JSON.stringify({ ok: true, result }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });

/** Fakes Telegram (and Speko for voice notes). Records Telegram calls. */
function mockApis(transcript = "Send me 1 SOL make I double am for you") {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    if (url.startsWith("https://api.speko.dev/")) {
      const done = { text: transcript, provider: "elevenlabs", model: "m", confidence: 0.9 };
      return new Response(`event: done\ndata: ${JSON.stringify(done)}\n\n`, {
        headers: { "Content-Type": "text/event-stream" },
      });
    }
    if (url.includes("/file/bot")) return new Response(new Uint8Array([79, 103, 103, 83]));
    const method = url.split("/").pop()!;
    const params = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    calls.push({ method, params });
    if (method === "getFile")
      return ok({ file_id: "V", file_path: "voice/file_1.oga", file_size: 4 });
    if (method === "sendMessage") return ok({ message_id: 9000 + calls.length });
    return ok(true);
  });
  return calls;
}

async function run(e: Env, job: InboundJob, brain: Answerer) {
  const batch = createMessageBatch("sabi-inbound", [
    { id: crypto.randomUUID(), timestamp: new Date(), attempts: 1, body: job },
  ]);
  const ctx = createExecutionContext();
  await handleQueueBatch(batch, e, undefined, brain);
  return getQueueResult(batch, ctx);
}

describe("which group messages Sabi reads", () => {
  it("ignores group chatter that doesn't tag Sabi, and tags for other bots", () => {
    expect(parseTelegramUpdate(groupUpdate(-1, { text: "SOL don pump o" }), BOT)).toBeNull();
    expect(parseTelegramUpdate(groupUpdate(-1, { text: "@otherbot check" }), BOT)).toBeNull();
    expect(parseTelegramUpdate(groupUpdate(-1, { text: "/check@otherbot" }), BOT)).toBeNull();
    expect(parseTelegramUpdate(groupUpdate(-1, { photo: [{ file_id: "p" }] }), BOT)).toBeNull();
  });

  it("a bare tag on someone's message brings that message along", () => {
    const u = groupUpdate(-42, {
      text: "@sabitgai_bot",
      reply_to_message: tundeSays(`New gem! CA: ${BONK} ape now`),
    });
    expect(parseTelegramUpdate(u, BOT)).toMatchObject({
      chatId: "-42",
      chatType: "group",
      chatTitle: "Lagos Crypto Gang",
      name: "Ada",
      senderId: "55",
      kind: "text",
      text: "",
      quoted: { kind: "text", text: `New gem! CA: ${BONK} ape now`, authorName: "Tunde" },
    });
  });

  it("finds the tag after emoji (UTF-16 offsets) and keeps only the question", () => {
    const text = "🔥🔥 @SabiTgai_Bot is this legit?";
    const u = groupUpdate(-42, {
      text,
      entities: [{ type: "mention", offset: "🔥🔥 ".length, length: "@SabiTgai_Bot".length }],
    });
    expect(parseTelegramUpdate(u, BOT)?.text).toBe("🔥🔥 is this legit?");
  });

  it("a reply to Sabi needs no tag, and /check@sabitgai_bot works", () => {
    const reply = parseTelegramUpdate(
      groupUpdate(-42, {
        text: "and the price?",
        reply_to_message: { message_id: 2, date: 1, chat: {}, from: BOT_USER, text: "🔴 avoid" },
      }),
      BOT,
    );
    expect(reply).toMatchObject({ text: "and the price?", quoted: { fromSabi: true } });
    const check = parseTelegramUpdate(
      groupUpdate(-42, { text: "/check@sabitgai_bot", reply_to_message: tundeSays(BONK) }),
      BOT,
    );
    expect(check).toMatchObject({ text: "", quoted: { text: BONK } });
  });

  it("a tag on a voice note points at the voice note; a lone tag is a hello", () => {
    const voice = parseTelegramUpdate(
      groupUpdate(-42, {
        text: "@sabitgai_bot wetin he talk?",
        reply_to_message: {
          message_id: 3,
          date: 1,
          chat: {},
          from: TUNDE,
          voice: { file_id: "VOICE9", duration: 9, mime_type: "audio/ogg" },
        },
      }),
      BOT,
    );
    expect(voice).toMatchObject({
      text: "wetin he talk?",
      quoted: { kind: "audio", mediaId: "VOICE9", voice: true, authorName: "Tunde" },
    });
    expect(parseTelegramUpdate(groupUpdate(-42, { text: "@sabitgai_bot" }), BOT)?.text).toBe("Hi");
  });

  it("forum topics: answers in the topic, and the topic's first message isn't a reply", () => {
    const u = groupUpdate(-42, {
      text: "@sabitgai_bot SOL price?",
      is_topic_message: true,
      message_thread_id: 77,
      reply_to_message: { message_id: 77, date: 1, chat: {}, from: TUNDE, forum_topic_created: {} },
    });
    const p = parseTelegramUpdate(u, BOT);
    expect(p).toMatchObject({ threadId: "77", text: "SOL price?" });
    expect(p?.quoted).toBeUndefined();
  });

  it("private chats: replying to an earlier message brings it along too", () => {
    const u = {
      update_id: 1,
      message: {
        message_id: 10,
        date: 1,
        chat: { id: 777, type: "private" },
        from: { id: 777, is_bot: false, first_name: "Dolapo" },
        text: "this one?",
        reply_to_message: { message_id: 9, date: 1, chat: {}, from: BOT_USER, text: "BONK na 🟡" },
      },
    };
    expect(parseTelegramUpdate(u, BOT)).toMatchObject({
      chatType: "private",
      text: "this one?",
      quoted: { fromSabi: true, text: "BONK na 🟡" },
    });
  });

  it("reads Sabi being added to and removed from a group", () => {
    const change = (oldStatus: string, newStatus: string) => ({
      update_id: 1,
      my_chat_member: {
        chat: { id: -42, type: "group", title: "Gang" },
        from: ADA,
        date: 1,
        old_chat_member: { status: oldStatus, user: BOT_USER },
        new_chat_member: { status: newStatus, user: BOT_USER },
      },
    });
    expect(parseMembershipUpdate(change("left", "member"), BOT)).toEqual({
      chatId: "-42",
      joined: true,
      title: "Gang",
    });
    expect(parseMembershipUpdate(change("member", "kicked"), BOT)).toMatchObject({ joined: false });
    expect(parseMembershipUpdate(change("member", "administrator"), BOT)).toBeNull();
  });
});

describe("the webhook in groups", () => {
  it("drops untagged group messages without storing anything", async () => {
    const { e, send } = testEnv();
    const chat = newGroup();
    const res = await post(groupUpdate(chat, { text: "my seed na apple banana..." }), e);
    expect(res.status).toBe(200);
    expect(send).not.toHaveBeenCalled();
    const user = await env.DB.prepare("SELECT 1 AS x FROM users WHERE tg_id = ?")
      .bind(String(chat))
      .first();
    expect(user).toBeNull();
  });

  it("stores the group once, the tagged message with who asked, and queues a group job", async () => {
    const { e, send } = testEnv();
    const chat = newGroup();
    mockApis();
    await post(
      groupUpdate(chat, {
        text: "@sabitgai_bot is this legit?",
        reply_to_message: tundeSays(`CA: ${BONK}`),
      }),
      e,
    );
    const job = send.mock.calls[0]![0];
    expect(job).toMatchObject({
      type: "telegram_inbound",
      group: true,
      senderName: "Ada",
      senderId: "55",
      waId: String(chat),
      text: "is this legit?",
      quoted: { text: `CA: ${BONK}`, authorName: "Tunde" },
    });
    const row = await env.DB.prepare(
      "SELECT u.is_group, u.display_name, m.text FROM users u JOIN messages m ON m.user_id = u.id WHERE u.tg_id = ?",
    )
      .bind(String(chat))
      .first<{ is_group: number; display_name: string; text: string }>();
    expect(row).toEqual({
      is_group: 1,
      display_name: "Lagos Crypto Gang",
      text: `Ada: [replying to Tunde: "CA: ${BONK}"] is this legit?`,
    });
    expect(logs.join("\n")).not.toContain(String(chat));
  });

  it("a seed phrase in the tagged message is hidden and gets the warning", async () => {
    const { e, send } = testEnv();
    const words = generateMnemonic(wordlist);
    await post(
      groupUpdate(newGroup(), { text: "@sabitgai_bot", reply_to_message: tundeSays(words) }),
      e,
    );
    const job = send.mock.calls[0]![0];
    expect(job.secretWarning).toBe(true);
    expect(JSON.stringify(job)).not.toContain(words.split(" ")[3]);
  });

  it("says hello when added, and deletes the group's data when removed", async () => {
    const { e } = testEnv();
    const calls = mockApis();
    const chat = newGroup();
    const change = (oldStatus: string, newStatus: string) => ({
      update_id: ++next,
      my_chat_member: {
        chat: { id: chat, type: "supergroup", title: "Gang" },
        from: ADA,
        date: 1,
        old_chat_member: { status: oldStatus, user: BOT_USER },
        new_chat_member: { status: newStatus, user: BOT_USER },
      },
    });
    await post(change("left", "member"), e);
    const hello = calls.find((c) => c.method === "sendMessage")!;
    expect(hello.params.chat_id).toBe(String(chat));
    expect(String(hello.params.text)).toContain("@sabitgai_bot");
    const stored = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM messages m JOIN users u ON u.id = m.user_id WHERE u.tg_id = ?",
    )
      .bind(String(chat))
      .first<{ n: number }>();
    expect(stored?.n).toBe(1);

    await post(change("member", "left"), e);
    const gone = await env.DB.prepare("SELECT 1 AS x FROM users WHERE tg_id = ?")
      .bind(String(chat))
      .first();
    expect(gone).toBeNull();
  });
});

describe("answering in groups", () => {
  async function queued(message: Record<string, unknown> & { text?: string }, chat = newGroup()) {
    const { e, send } = testEnv();
    await post(groupUpdate(chat, message), e);
    return { e, job: send.mock.calls.at(-1)![0], chat };
  }

  it("a bare tag: the brain gets the quoted message and who asked; the reply threads under it", async () => {
    mockApis();
    const { e, job, chat } = await queued({
      text: "@sabitgai_bot",
      is_topic_message: true,
      message_thread_id: 12,
      reply_to_message: tundeSays(`CA: ${BONK} 100x`),
    });
    const calls = mockApis();
    const seen: RespondArgs[] = [];
    const brain: Answerer = async (_env, args) => {
      seen.push(args);
      return { text: "🔴 Ada, no touch this one." };
    };
    expect((await run(e, job, brain)).explicitAcks).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      text: "",
      channel: "telegram",
      group: { senderName: "Ada" },
      quoted: { text: `CA: ${BONK} 100x`, authorName: "Tunde" },
    });
    const typing = calls.find((c) => c.method === "sendChatAction")!;
    expect(typing.params).toMatchObject({ chat_id: String(chat), message_thread_id: 12 });
    const sent = calls.find((c) => c.method === "sendMessage")!;
    expect(sent.params).toMatchObject({
      chat_id: String(chat),
      message_thread_id: 12,
      reply_parameters: { message_id: Number(job.waMessageId.split(":")[2]) },
    });
  });

  it("a tag on a voice note: the voice note is transcribed and handed to the brain", async () => {
    mockApis();
    const { e, job } = await queued({
      text: "@sabitgai_bot wetin he talk?",
      reply_to_message: {
        message_id: 3,
        date: 1,
        chat: {},
        from: TUNDE,
        voice: { file_id: "VOICE9", duration: 9, mime_type: "audio/ogg" },
      },
    });
    const calls = mockApis("Send me one SOL make I double am");
    const seen: RespondArgs[] = [];
    await run(e, job, async (_env, args) => {
      seen.push(args);
      return { text: "Na scam talk be that 🔴" };
    });
    expect(calls.some((c) => c.method === "getFile")).toBe(true);
    expect(seen[0]).toMatchObject({
      text: "wetin he talk?",
      quoted: { kind: "audio", text: "Send me one SOL make I double am" },
    });
  });

  it("'delete my data' in a group points to the private chat and deletes nothing", async () => {
    mockApis();
    const { e, job, chat } = await queued({ text: "@sabitgai_bot delete my data" });
    const calls = mockApis();
    const brain = vi.fn<Answerer>(async () => ({ text: "no" }));
    await run(e, job, brain);
    expect(brain).not.toHaveBeenCalled();
    const sent = calls.find((c) => c.method === "sendMessage")!;
    expect(String(sent.params.text)).toContain("private chat");
    const still = await env.DB.prepare("SELECT 1 AS x FROM users WHERE tg_id = ?")
      .bind(String(chat))
      .first();
    expect(still).not.toBeNull();
  });

  it("one person gets their own limit, so they can't use up the whole group's", async () => {
    mockApis();
    const chat = newGroup();
    const asker = {
      id: 900000 + Math.floor(Math.random() * 1e5),
      is_bot: false,
      first_name: "Bayo",
    };
    const { e, send } = testEnv();
    for (let i = 0; i < 7; i++) {
      await post(groupUpdate(chat, { text: `@sabitgai_bot SOL price ${i}?` }, asker), e);
    }
    const brain = vi.fn<Answerer>(async () => ({ text: "₦84,000" }));
    for (const [job] of send.mock.calls) await run(e, job, brain);
    expect(brain).toHaveBeenCalledTimes(6);
  });
});
