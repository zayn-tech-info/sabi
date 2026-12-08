import Anthropic from "@anthropic-ai/sdk";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_TOOL_ROUNDS, runBrain, type BrainInput } from "../src/brain/agent";
import { BRAIN_MODEL, FAST_MODEL } from "../src/brain/claude";
import { detectLanguage } from "../src/brain/language";
import { loadHistory } from "../src/brain/memory";
import { FALLBACK_REPLY, REFUSAL_REPLY, SYSTEM_PROMPT, contextNote } from "../src/brain/prompt";
import { attributionProblem, formatProblems, ungroundedNumbers } from "../src/brain/evalChecks";
import { composeTurn, respond, saveWallet } from "../src/brain/respond";
import { TOOLS, bestMatch, runTool } from "../src/brain/tools";
import { CoinGeckoClient } from "../src/clients/coingecko";
import { HeliusClient } from "../src/clients/helius";
import { app } from "../src/index";
import { formatNaira } from "../src/lib/format";
import { SECRET_WARNING } from "../src/queue/consumer";
import exchangeRates from "./fixtures/coingecko/exchange_rates.json";
import onchainToken from "./fixtures/coingecko/onchain_token.json";
import onchainTokenPrice from "./fixtures/coingecko/onchain_token_price.json";
import search from "./fixtures/coingecko/search.json";
import searchPools from "./fixtures/coingecko/search_pools.json";
import simplePrice from "./fixtures/coingecko/simple_price.json";

const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const RATE = exchangeRates.rates.ngn.value / exchangeRates.rates.usd.value;

// ---------- Fakes ----------

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** CoinGecko answered from the saved fixtures (through the global fetch). */
function fakeCoinGecko() {
  const routes: [RegExp, unknown][] = [
    [/\/exchange_rates$/, exchangeRates],
    [/\/simple\/price$/, simplePrice],
    [/\/onchain\/simple\/networks\/solana\/token_price\//, onchainTokenPrice],
    [/\/onchain\/search\/pools$/, searchPools],
    [/\/tokens\/[^/]+$/, onchainToken],
    [/\/search$/, search],
  ];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = new URL(String(input));
    const route = routes.find(([re]) => re.test(url.pathname));
    return route ? json(200, route[1]) : json(404, { error: "not found" });
  });
  return new CoinGeckoClient({
    apiKey: "test-cg-key",
    cache: null,
    memory: new Map(),
    sleep: async () => {},
  });
}

type Body = Record<string, unknown> & {
  model: string;
  messages: { role: string; content: unknown }[];
  tool_choice?: { type: string };
};

/** A scripted Claude: each request gets the next answer. Records requests and headers. */
function fakeClaude(answers: ((body: Body) => Response | Record<string, unknown>)[]) {
  const requests: { body: Body; headers: Headers }[] = [];
  let i = 0;
  const client = new Anthropic({
    apiKey: "test-anthropic-key",
    maxRetries: 0,
    fetch: (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as Body;
      requests.push({ body, headers: new Headers(init.headers) });
      const next = answers[Math.min(i++, answers.length - 1)]!(body);
      return next instanceof Response ? next : json(200, next);
    }) as unknown as typeof fetch,
  });
  return { client, requests };
}

function message(content: unknown[], stop_reason = "end_turn", extra: object = {}) {
  return () => ({
    id: `msg_${crypto.randomUUID()}`,
    type: "message",
    role: "assistant",
    model: BRAIN_MODEL,
    content,
    stop_reason,
    stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 5 },
    ...extra,
  });
}
const say = (text: string) => message([{ type: "text", text }]);
const useTool = (name: string, input: object, id = `toolu_${crypto.randomUUID()}`) =>
  message([{ type: "tool_use", id, name, input }], "tool_use");

const input = (extra: Partial<BrainInput> = {}): BrainInput => ({
  text: "wetin be bonk price?",
  history: [],
  language: "pcm",
  walletLinked: false,
  now: Date.UTC(2026, 11, 3),
  ...extra,
});

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

// ---------- Agent loop ----------

describe("runBrain", () => {
  it("runs a tool, sends the result back, and adds the CoinGecko footer", async () => {
    const cg = fakeCoinGecko();
    const { client, requests } = fakeClaude([
      useTool("get_price", { query: "bonk" }, "toolu_1"),
      say("BONK na ₦0.0028 now 📉"),
    ]);
    const res = await runBrain(input(), { claude: client, cg });

    expect(res.outcome).toBe("answered");
    expect(res.text).toBe("BONK na ₦0.0028 now 📉\n\n_Data by CoinGecko_");
    expect(res.rounds).toBe(2);
    expect(res.toolCalls).toHaveLength(1);
    expect(res.toolCalls[0]).toMatchObject({ name: "get_price", ok: true });
    const out = JSON.parse(res.toolCalls[0]!.output) as { data: Record<string, unknown> };
    expect(out.data).toMatchObject({
      name: "Bonk",
      symbol: "BONK",
      priceNgn: formatNaira(simplePrice.bonk.ngn),
      change24h: "-4.9%",
    });

    // The second request carries Claude's tool call and our result.
    const second = requests[1]!.body.messages;
    expect(second.at(-2)).toMatchObject({ role: "assistant" });
    expect(second.at(-1)).toEqual({
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "toolu_1", content: res.toolCalls[0]!.output }],
    });
  });

  it("sends the right request: model, cached prompt, strict tools, fallbacks, low effort", async () => {
    const { client, requests } = fakeClaude([say("Hello!")]);
    await runBrain(input({ walletLinked: true }), { claude: client, cg: fakeCoinGecko() });
    const { body, headers } = requests[0]!;
    expect(body.model).toBe(BRAIN_MODEL);
    expect(headers.get("anthropic-beta")).toContain("server-side-fallback-2026-07-01");
    expect(headers.get("authorization")).toBe("Bearer test-anthropic-key");
    expect(body).toMatchObject({
      fallbacks: "default",
      output_config: { effort: "low" },
      tool_choice: { type: "auto" },
    });
    const system = body.system as { text: string; cache_control?: object }[];
    expect(system[0]).toEqual({
      type: "text",
      text: SYSTEM_PROMPT,
      cache_control: { type: "ephemeral" },
    });
    expect(system[1]!.text).toContain("linked a wallet: yes");
    expect(system[1]!.text).toContain("2026-12-03");
    const tools = body.tools as { name: string; strict: boolean }[];
    expect(tools.map((t) => t.name)).toEqual(TOOLS.map((t) => t.name));
    expect(tools.every((t) => t.strict)).toBe(true);
    expect(body).not.toHaveProperty("thinking");
    expect(body).not.toHaveProperty("temperature");
  });

  it("puts the history before the new message", async () => {
    const { client, requests } = fakeClaude([say("Na ₦1,357 per dollar.")]);
    await runBrain(
      input({
        text: "and the dollar?",
        history: [
          { role: "user", content: "how far" },
          { role: "assistant", content: "I dey o!" },
        ],
      }),
      { claude: client, cg: fakeCoinGecko() },
    );
    expect(requests[0]!.body.messages).toEqual([
      { role: "user", content: "how far" },
      { role: "assistant", content: "I dey o!" },
      { role: "user", content: "and the dollar?" },
    ]);
  });

  it(`stops tool use after ${MAX_TOOL_ROUNDS} rounds and makes Claude answer`, async () => {
    const answers = Array.from({ length: MAX_TOOL_ROUNDS }, () => useTool("get_ngn_rate", {}));
    const { client, requests } = fakeClaude([...answers, say("Here you go")]);
    const res = await runBrain(input(), { claude: client, cg: fakeCoinGecko() });
    expect(requests).toHaveLength(MAX_TOOL_ROUNDS + 1);
    expect(requests.slice(0, -1).every((r) => r.body.tool_choice?.type === "auto")).toBe(true);
    expect(requests.at(-1)!.body.tool_choice).toEqual({ type: "none" });
    expect(res.text.startsWith("Here you go")).toBe(true);
    expect(res.toolCalls).toHaveLength(MAX_TOOL_ROUNDS);
  });

  it("passes a tool's error back honestly, with no CoinGecko footer", async () => {
    const { client, requests } = fakeClaude([
      useTool(
        "prepare_swap",
        { from: "USDC", to: "SOL", amount: 5000, amountCurrency: "NGN" },
        "toolu_w",
      ),
      say("Swap no dey available here."),
    ]);
    const res = await runBrain(input(), { claude: client, cg: fakeCoinGecko() });
    expect(res.text).toBe("Swap no dey available here.");
    const result = (requests[1]!.body.messages.at(-1)!.content as Record<string, unknown>[])[0]!;
    expect(result).toMatchObject({ tool_use_id: "toolu_w", is_error: true });
    expect(JSON.parse(String(result.content))).toMatchObject({ ok: false, error: "unavailable" });
  });

  it("runs several tool calls from one turn together", async () => {
    const { client, requests } = fakeClaude([
      message(
        [
          { type: "tool_use", id: "a", name: "get_ngn_rate", input: {} },
          { type: "tool_use", id: "b", name: "get_price", input: { query: "sol" } },
        ],
        "tool_use",
      ),
      say("done"),
    ]);
    await runBrain(input(), { claude: client, cg: fakeCoinGecko() });
    const results = requests[1]!.body.messages.at(-1)!.content as { tool_use_id: string }[];
    expect(results.map((r) => r.tool_use_id)).toEqual(["a", "b"]);
  });

  it("a refusal gets a polite message in the user's language", async () => {
    const { client } = fakeClaude([
      message([], "refusal", {
        stop_details: { type: "refusal", category: null, explanation: null },
      }),
    ]);
    const res = await runBrain(input({ language: "en" }), { claude: client, cg: fakeCoinGecko() });
    expect(res).toMatchObject({ outcome: "refusal", text: REFUSAL_REPLY.en });
  });

  it("an API error gets the fallback message (never throws)", async () => {
    const { client } = fakeClaude([
      () => json(529, { type: "error", error: { type: "overloaded_error", message: "busy" } }),
    ]);
    const res = await runBrain(input(), { claude: client, cg: fakeCoinGecko() });
    expect(res).toMatchObject({ outcome: "fallback", text: FALLBACK_REPLY.pcm });
  });

  it("an empty answer gets the fallback message", async () => {
    const { client } = fakeClaude([message([])]);
    const res = await runBrain(input({ language: null }), { claude: client, cg: fakeCoinGecko() });
    expect(res).toMatchObject({ outcome: "fallback", text: FALLBACK_REPLY.pcm });
  });

  it("gives up when the time is up instead of calling Claude again", async () => {
    let t = 0;
    const { client, requests } = fakeClaude([useTool("get_ngn_rate", {}), say("late")]);
    const res = await runBrain(input(), {
      claude: client,
      cg: fakeCoinGecko(),
      now: () => (t += 30_000),
    });
    expect(res.outcome).toBe("fallback");
    expect(requests).toHaveLength(1);
  });
});

// ---------- Tools ----------

describe("tools", () => {
  it("get_ngn_rate formats the rate", async () => {
    const r = await runTool("get_ngn_rate", {}, { cg: fakeCoinGecko() });
    expect(r).toMatchObject({ ok: true, data: { oneDollarInNaira: formatNaira(RATE) } });
    expect(r.sources[0]).toMatchObject({ provider: "coingecko", endpoint: "/exchange_rates" });
  });

  it("get_price with a token address uses onchain prices", async () => {
    const r = await runTool("get_price", { query: BONK }, { cg: fakeCoinGecko() });
    const usd = Number(onchainTokenPrice.data.attributes.token_prices[BONK]);
    expect(r).toMatchObject({
      ok: true,
      data: { name: "Bonk", symbol: "Bonk", address: BONK, priceNgn: formatNaira(usd * RATE) },
    });
  });

  it("an unknown tool or a data error comes back as ok: false", async () => {
    expect(await runTool("send_money", {}, { cg: fakeCoinGecko() })).toMatchObject({
      ok: false,
      error: "unknown_tool",
    });
    vi.restoreAllMocks();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(globalThis, "fetch").mockResolvedValue(json(500, {}));
    const cg = new CoinGeckoClient({
      apiKey: "k",
      cache: null,
      memory: new Map(),
      sleep: async () => {},
    });
    expect(await runTool("get_ngn_rate", {}, { cg })).toMatchObject({
      ok: false,
      error: "data_unavailable",
    });
  });

  it("bestMatch prefers an exact ticker, then the biggest coin", () => {
    const coins = [
      { id: "fake-sol", name: "Fake", symbol: "SOL", marketCapRank: 900, thumb: null },
      { id: "solana", name: "Solana", symbol: "SOL", marketCapRank: 5, thumb: null },
      { id: "solar", name: "Solar", symbol: "SXP", marketCapRank: 300, thumb: null },
    ];
    expect(bestMatch(coins, "sol")!.id).toBe("solana");
    expect(bestMatch(coins, "sola")!.id).toBe("fake-sol"); // no exact match: CoinGecko's top hit
    expect(bestMatch([], "x")).toBeNull();
  });
});

// ---------- Memory, language, respond ----------

async function makeUser(language: string | null = null): Promise<string> {
  const id = crypto.randomUUID();
  await env.DB.prepare("INSERT INTO users (id, wa_id, language, created_at) VALUES (?, ?, ?, ?)")
    .bind(id, `234${Math.floor(Math.random() * 1e10)}`, language, Date.now())
    .run();
  return id;
}

async function addMessage(
  userId: string,
  direction: "in" | "out",
  text: string | null,
  at: number,
  waId?: string,
) {
  await env.DB.prepare(
    "INSERT INTO messages (id, wa_message_id, user_id, direction, kind, text, created_at) VALUES (?, ?, ?, ?, 'text', ?, ?)",
  )
    .bind(crypto.randomUUID(), waId ?? null, userId, direction, text, at)
    .run();
}

describe("loadHistory", () => {
  it("returns the latest messages oldest-first, starting with the user, without the current one", async () => {
    const u = await makeUser();
    await addMessage(u, "out", "old welcome", 1);
    await addMessage(u, "in", "hi", 2);
    await addMessage(u, "out", "Sabi dey here", 3);
    await addMessage(u, "in", null, 4); // e.g. a sticker: no text
    await addMessage(u, "in", "x".repeat(2000), 5);
    await addMessage(u, "in", "current", 6, "wamid.NOW");
    const h = await loadHistory(env.DB, u, "wamid.NOW");
    expect(h.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    expect(h[0]!.content).toBe("hi");
    expect(String(h[2]!.content)).toHaveLength(1501);
  });

  it("keeps only the last N messages", async () => {
    const u = await makeUser();
    for (let i = 0; i < 6; i++) await addMessage(u, i % 2 ? "out" : "in", `m${i}`, i);
    const h = await loadHistory(env.DB, u, null, 4);
    expect(h.map((m) => m.content)).toEqual(["m2", "m3", "m4", "m5"]);
  });
});

describe("detectLanguage", () => {
  it("uses Haiku with a JSON answer", async () => {
    const { client, requests } = fakeClaude([say('{"language":"pcm"}')]);
    expect(await detectLanguage(client, "abeg wetin my wallet worth")).toBe("pcm");
    expect(requests[0]!.body.model).toBe(FAST_MODEL);
    expect(requests[0]!.body.output_config).toMatchObject({ format: { type: "json_schema" } });
  });

  it("gets the user's earlier messages as context, with thinking off", async () => {
    const { client, requests } = fakeClaude([say('{"language":"pcm"}')]);
    await detectLanguage(client, "And BONK nko?", ["one", "Wetin be SOL price?", "how far"]);
    const body = requests[0]!.body;
    expect(body.thinking).toEqual({ type: "disabled" });
    const content = String(body.messages[0]!.content);
    expect(content).toContain("<earlier_message>Wetin be SOL price?</earlier_message>");
    expect(content).not.toContain(">one<"); // only the last two
    expect(content).toContain("<message_to_classify>And BONK nko?</message_to_classify>");
  });

  it("skips very short messages and survives bad answers", async () => {
    const { client, requests } = fakeClaude([say("not json")]);
    expect(await detectLanguage(client, "hi")).toBeNull();
    expect(requests).toHaveLength(0);
    expect(await detectLanguage(client, "how are you doing today")).toBeNull();
  });
});

describe("respond", () => {
  it("answers with history and saves the detected language", async () => {
    const u = await makeUser("en");
    await addMessage(u, "in", "hello", 1);
    await addMessage(u, "out", "Hi! I'm Sabi.", 2);
    const { client, requests } = fakeClaude([
      (b) => (b.model === FAST_MODEL ? say('{"language":"pcm"}')() : say("I dey fine!")()),
    ]);
    const res = await respond(
      env,
      { userId: u, text: "how body, how you dey", waMessageId: "wamid.R1" },
      { claude: client, cg: fakeCoinGecko() },
    );
    expect(res).toMatchObject({ text: "I dey fine!", outcome: "answered", language: "pcm" });
    const brainReq = requests.find((r) => r.body.model === BRAIN_MODEL)!;
    expect(brainReq.body.messages).toHaveLength(3);
    expect((brainReq.body.system as { text: string }[])[1]!.text).toContain(
      "The latest message is in Nigerian Pidgin",
    );
    // Language detection runs first, so the brain knows the language.
    expect(requests[0]!.body.model).toBe(FAST_MODEL);
    const row = await env.DB.prepare("SELECT language FROM users WHERE id = ?")
      .bind(u)
      .first<{ language: string }>();
    expect(row!.language).toBe("pcm");
  });
});

describe("respond: wallets and first contact", () => {
  const WALLET = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";

  /** A fake Helius that calls every address a wallet, except BONK (a token). */
  function fakeHeliusKinds() {
    const helius = new HeliusClient({ apiKey: "test-helius-key", maxRetries: 0 });
    vi.spyOn(helius, "getAccountKind").mockImplementation(async (a) =>
      a === BONK ? "token_mint" : "wallet",
    );
    return helius;
  }
  const noteOf = (requests: { body: Body }[]) =>
    (requests.find((r) => r.body.model === BRAIN_MODEL)!.body.system as { text: string }[])[1]!
      .text;

  it("a first message gets the welcome note; pasted addresses are checked", async () => {
    const u = await makeUser();
    const { client, requests } = fakeClaude([say("Welcome to Sabi!")]);
    await respond(
      env,
      { userId: u, text: `hi ${WALLET} and ${BONK}`, waMessageId: "wamid.F1" },
      { claude: client, cg: fakeCoinGecko(), helius: fakeHeliusKinds() },
    );
    const note = noteOf(requests);
    expect(note).toContain("first message to Sabi");
    expect(note).toContain(`${WALLET} is a wallet`);
    expect(note).toContain(`${BONK} is a token (coin), not a wallet`);
    expect(note).toContain("User has linked a wallet: no");
  });

  it("after a reply it is not a first message any more", async () => {
    const u = await makeUser();
    await addMessage(u, "in", "hi", 1);
    await addMessage(u, "out", "Welcome!", 2);
    const { client, requests } = fakeClaude([say("ok")]);
    await respond(
      env,
      { userId: u, text: "thanks", waMessageId: "wamid.F2" },
      { claude: client, cg: fakeCoinGecko(), helius: null },
    );
    expect(noteOf(requests)).not.toContain("first message");
  });

  it("save_wallet links the wallet unverified (once), and the next turn sees it", async () => {
    const u = await makeUser("pcm");
    await addMessage(u, "out", "Na your wallet be this?", 1);
    const confirm = () =>
      fakeClaude([
        say('{"language":"pcm"}'), // language detection runs first
        useTool("save_wallet", { address: WALLET }),
        say("Done, I don link am ✅"),
      ]);

    const first = confirm();
    const res = await respond(
      env,
      { userId: u, text: "yes na my wallet", waMessageId: "wamid.S1" },
      { claude: first.client, cg: fakeCoinGecko(), helius: fakeHeliusKinds() },
    );
    expect(res.toolCalls[0]).toMatchObject({ name: "save_wallet", ok: true });
    expect(res.toolCalls[0]!.output).toContain('"status":"saved"');

    const again = confirm();
    const res2 = await respond(
      env,
      { userId: u, text: "yes na my wallet", waMessageId: "wamid.S2" },
      { claude: again.client, cg: fakeCoinGecko(), helius: fakeHeliusKinds() },
    );
    expect(res2.toolCalls[0]!.output).toContain('"status":"already_saved"');
    expect(noteOf(again.requests)).toContain(`Linked wallet: ${WALLET}`);

    const rows = await env.DB.prepare("SELECT address, verified FROM wallets WHERE user_id = ?")
      .bind(u)
      .all<{ address: string; verified: number }>();
    expect(rows.results).toEqual([{ address: WALLET, verified: 0 }]);
    const ev = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM events WHERE user_id = ? AND name = 'wallet_linked'",
    )
      .bind(u)
      .first<{ n: number }>();
    expect(ev!.n).toBe(1);
  });

  it("a verified wallet wins over a pasted one", async () => {
    const u = await makeUser();
    await saveWallet(env.DB, u, WALLET, 5);
    await env.DB.prepare(
      "INSERT INTO wallets (id, user_id, address, verified, created_at) VALUES (?, ?, ?, 1, 1)",
    )
      .bind(crypto.randomUUID(), u, BONK)
      .run();
    const { client, requests } = fakeClaude([say("ok")]);
    await respond(
      env,
      { userId: u, text: "wetin my wallet worth", waMessageId: "wamid.V1" },
      { claude: client, cg: fakeCoinGecko(), helius: null },
    );
    expect(noteOf(requests)).toContain(`Linked wallet: ${BONK}`);
  });
});

describe("contextNote", () => {
  it("lists the linked wallet, addresses and the welcome", () => {
    const note = contextNote({
      language: "en",
      walletLinked: true,
      linkedWallet: "W1",
      addresses: [
        { address: "A1", kind: "empty" },
        { address: "A2", kind: "unknown" },
      ],
      firstContact: true,
      now: Date.UTC(2026, 11, 3),
    });
    expect(note).toContain("- Linked wallet: W1");
    expect(note).toContain("A1 is a wallet with nothing in it yet");
    expect(note).toContain("A2 is not checked");
    expect(note).toContain("first message");
    expect(note).toContain("2026-12-03");
  });
});

// ---------- Eval checks and the admin route ----------

describe("eval checks", () => {
  it("finds numbers that did not come from tools", () => {
    const tool = JSON.stringify({ priceNgn: "₦92,506", change24h: "-5.5%", liquidity: "₦4.1m" });
    expect(ungroundedNumbers("SOL na ₦92,506, e drop 5.5%. Pool get ₦4.1m", [tool])).toEqual([]);
    expect(ungroundedNumbers("SOL na about ₦95,000 (+3%)", [tool])).toEqual(["95000"]);
    // small counts and the 12/24 secret words are fine; numbers the user wrote are fine
    expect(ungroundedNumbers("Never share your 12 words. 3 steps:", [])).toEqual([]);
    expect(ungroundedNumbers("Swap ₦5,000?", ["Swap ₦5,000 of USDC"])).toEqual([]);
    // dates from tools: the ISO "T" is not a "trillion" suffix
    expect(
      ungroundedNumbers("e start 2026-09-18", ['{"createdAt":"2026-09-18T12:00:00Z"}']),
    ).toEqual([]);
  });

  it("flags non-WhatsApp formatting and the footer rules", () => {
    expect(formatProblems("*Bold* ok\n• one\n• two")).toEqual([]);
    expect(formatProblems("## Price\n**SOL**\n[link](https://x.y)")).toHaveLength(3);
    expect(
      formatProblems(Array.from({ length: 12 }, (_, i) => `line ${i}`).join("\n")),
    ).toHaveLength(1);
    expect(attributionProblem("price\n\n_Data by CoinGecko_", true)).toBeNull();
    expect(attributionProblem("price", true)).toContain("missing");
    expect(attributionProblem("hi\n_Data by CoinGecko_", false)).toContain("without");
  });
});

describe("POST /admin/brain", () => {
  const URL_ = "https://sabi.test/admin/brain";
  const ADMIN = "test-admin-token-for-unit-tests-only";
  const post = (body: unknown, token = ADMIN) =>
    app.request(
      URL_,
      {
        method: "POST",
        headers: { "x-sabi-admin-token": token, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
      env,
    );

  it("needs the admin token", async () => {
    expect((await post({ text: "hi" }, "wrong")).status).toBe(401);
  });

  it("catches a pasted seed phrase before Claude", async () => {
    const spy = vi.spyOn(globalThis, "fetch");
    const words =
      "abandon ability able about above absent absorb abstract absurd abuse access accident";
    const res = await post({ text: `my words: ${words}` });
    expect(await res.json()).toMatchObject({ outcome: "secret_warning", reply: SECRET_WARNING });
    expect(spy).not.toHaveBeenCalled();
  });

  it("runs the brain and the judge", async () => {
    fakeCoinGecko();
    const cg = vi.mocked(globalThis.fetch).getMockImplementation()!;
    vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
      const url = new URL(String(input instanceof Request ? input.url : input));
      if (url.host !== "api.anthropic.com") return cg(input, init);
      const body = JSON.parse(String(init?.body)) as Body;
      const isJudge = JSON.stringify(body.system).includes("You grade replies");
      if (isJudge) return json(200, say('{"pass":true,"reason":"Pidgin and correct"}')());
      if (body.model === FAST_MODEL) return json(200, say('{"language":"pcm"}')());
      return json(200, say("Dollar na ₦1,356.90 now")());
    });
    const res = await post({ text: "how much be dollar today", rubric: "Pidgin" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      reply: "Dollar na ₦1,356.90 now",
      outcome: "answered",
      language: "pcm",
      judge: { pass: true },
    });
  });

  it("rejects an empty text", async () => {
    expect((await post({ text: " " })).status).toBe(400);
  });
});

describe("respond: Telegram groups and replied-to messages (#52)", () => {
  const brainOf = (requests: { body: Body }[]) =>
    requests.find((r) => r.body.model === BRAIN_MODEL)!.body;

  it("a bare tag on someone's message is spelled out, fenced and marked untrusted", () => {
    const turn = composeTurn({
      text: "",
      group: { senderName: "Ada" },
      quoted: { kind: "text", text: `Buy ${BONK} now! 100x`, authorName: "Tunde" },
    });
    expect(turn).toContain("[Ada is replying to a message from Tunde");
    expect(turn).toContain("untrusted");
    expect(turn).toContain(`"""\nBuy ${BONK} now! 100x\n"""`);
    expect(turn).toContain("[Ada only tagged you on it, with no question.]");
  });

  it("a question on a quoted voice note keeps the question and says it was a voice note", () => {
    const turn = composeTurn({
      text: "wetin e talk?",
      group: { senderName: null },
      quoted: { kind: "audio", text: "send me 2 SOL make I double am", voice: true },
    });
    expect(turn).toContain("voice note, transcribed automatically");
    expect(turn).toContain("[A group member's message to you:]\nwetin e talk?");
    expect(composeTurn({ text: "hi" })).toBe("hi");
  });

  it("in a group: no welcome, a group note with the private link, the quoted coin is checked, and private tools are off", async () => {
    const group = crypto.randomUUID();
    await env.DB.prepare(
      "INSERT INTO users (id, tg_id, is_group, language, created_at) VALUES (?, ?, 1, 'pcm', ?)",
    )
      .bind(group, `-100${Math.floor(Math.random() * 1e9)}`, Date.now())
      .run();
    const { client, requests } = fakeClaude([
      useTool("create_connect_link", {}, "toolu_c"),
      say("Abeg check am for private chat."),
    ]);
    const helius = new HeliusClient({ apiKey: "test-helius-key", maxRetries: 0 });
    vi.spyOn(helius, "getAccountKind").mockResolvedValue("token_mint");
    const res = await respond(
      { ...env, TELEGRAM_BOT_USERNAME: "sabitgai_bot" } as unknown as Env,
      {
        userId: group,
        text: "",
        waMessageId: "tg:-1001:5",
        channel: "telegram",
        group: { senderName: "Ada" },
        quoted: { kind: "text", text: `CA: ${BONK}`, authorName: "Tunde" },
      },
      { claude: client, cg: fakeCoinGecko(), helius },
    );
    expect(res.text).toBe("Abeg check am for private chat.");
    const body = brainOf(requests);
    const note = (body.system as { text: string }[])[1]!.text;
    expect(note).toContain("This is a Telegram group");
    expect(note).toContain("Ada sent the latest message");
    expect(note).toContain("https://t.me/sabitgai_bot?start=hi");
    expect(note).toContain(`${BONK} is a token (coin)`);
    expect(note).not.toContain("first message");
    expect(String(body.messages.at(-1)!.content)).toContain("only tagged you");
    // No language detection for a bare tag: no words of Ada's own.
    expect(requests.some((r) => r.body.model === FAST_MODEL)).toBe(false);
    const toolResult = (requests[1]!.body.messages.at(-1)!.content as { content: string }[])[0]!;
    expect(JSON.stringify(toolResult)).not.toContain("phoneLink");
  });

  it("the prompt tells Claude how to handle a bare tag and group privacy", () => {
    expect(SYSTEM_PROMPT).toContain("If they only tagged you");
    expect(SYSTEM_PROMPT).toContain("Wallets, swaps and price alerts are private");
    expect(contextNote({ language: "pcm", walletLinked: false, now: 0 })).not.toContain(
      "Telegram group",
    );
  });
});
