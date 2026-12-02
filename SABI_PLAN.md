# SABI — Master Build Plan (for the coding agent)

> **Read this whole file before doing anything.** It is the single source of truth for building Sabi for the CoinGecko × Superteam **Long Tail** hackathon (Consumer Apps track).
>
> **Your first job:** turn Section 10 ("Issues") into GitHub issues, one issue per `ISSUE-xx` block, copying its Goal, Agent tasks, Human actions, Acceptance criteria and Test steps. Then work through them in order, testing as you go.

---

## 0. How to work with this plan (rules for the agent)

1. **Read everything first**, then create the GitHub labels and milestones (Section 10.0), then create the issues in order.
2. **Every issue has a `👤 Human actions` section** with two parts:
   - **BEFORE build:** things the human must do before you can start (create an account, copy a key, change a setting).
   - **AFTER build:** things the human must do to test or finish (send a WhatsApp message, approve in Phantom, record a clip).
   When you start an issue, **post a comment telling the human exactly which BEFORE actions are needed now**, in plain simple English with numbered steps. When you finish, post the AFTER actions. The human is new to crypto/web3, so explain any crypto word you use in one short line.
3. **Never ask the human to paste secrets into chat or into code.** Secrets go into the environment (see Section 7). Never commit a secret. Leaked keys disqualify the entry.
4. **External APIs change.** Before coding against any API, verify the current endpoint, parameters and response shape from the live docs listed in Section 13 (use the CoinGecko Docs MCP, `llms.txt` files, or fetch the docs). If something in this plan is outdated, follow the live docs and note the change in the issue.
5. **Small, working steps.** Each issue must end with something the human can see working (a WhatsApp reply, a page, a passing test). Commit often with clear messages. Open a PR per issue (or per small group of issues) and link it to the issue.
6. **Test as you go** (Section 11). Do not move on from an issue whose acceptance criteria fail.
7. **Keep it simple.** Hackathon deadline is fixed. Prefer the simplest thing that works reliably over clever architecture. Stretch issues are only done after all P0 issues pass.
8. **Write for a beginner.** Code comments, README and human-facing instructions should be clear to someone who has never used a crypto wallet before.

---

## 1. Hackathon context (what we are competing in)

| Item | Detail |
|---|---|
| Hackathon | **Long Tail** — a two-week Solana hackathon by CoinGecko API and Superteam |
| Track | **Consumer Apps with CoinGecko Data** |
| Listing | https://superteam.fun/earn/listing/long-tail-consumer-apps-with-coingecko-data |
| Build window | 1 Dec 2026 → **15 Dec 2026, 23:59 UTC** (submission deadline). **Our target: submit on 14 Dec.** |
| Results | 22 Dec 2026 |
| Prize (1st) | $3,000 USDC + 1-year CoinGecko Lite API plan |
| API access | Complimentary CoinGecko **Analyst** plan key (500k calls, 500 RPM, REST + WebSocket, exclusive endpoints) valid until 31 Dec 2026. Already claimed by the human. |
| Builder help | Builders Telegram: https://t.me/+uEoXo_kXpe84NjM9 · Builder Kit: https://faint-thicket-5vqq.here.now/ |
| Build in public | Post progress on X tagging `@coingecko_api` and `@superteam` |

### 1.1 What judges score (all tracks)
1. **Usefulness:** a real problem for a specific user. Would someone use it next week?
2. **CoinGecko data at work:** the data drives the product and is used well.
3. **Execution:** works end to end, and **a judge can run it from the README**.
4. **Solana integration:** meaningful use of Solana (onchain data, wallets, payments, programs, Actions/Blinks).
5. **Design and demo:** clear UX and a clear 3-minute story.
6. **Consumer track lens:** *could someone new to crypto use it without help?*

### 1.2 Hard rules (breaking these = not considered)
- Must be **built from 1 Dec 2026**.
- **CoinGecko API data must be a core part of the product.**
- **Must use Solana** (onchain data, or the user connects a Solana wallet, signs, pays, or uses a program).
- **One project, one track.** Sabi is entered in Consumer Apps only.
- **Never commit API keys.** Leaked keys or fabricated results = disqualified.
- Not considered: slides/mock-ups without a working build; a Builder Kit recipe with a new skin.
- **CoinGecko data must be attributed wherever it is shown** (follow the CoinGecko attribution guide; e.g. "Data by CoinGecko" with link).

### 1.3 What must be submitted (on Superteam Earn, by the human)
- Link to the live app/demo.
- **Public GitHub repo** (MIT license).
- **Demo video ≤ 3 minutes** (YouTube/Loom/X), viewable by anyone with the link.
- **README** with: setup steps, `.env.example` (no real keys), a **"How CoinGecko API is used"** section, a **"How Solana is used"** section, **2–4 screenshots or GIFs**.

---

## 2. The product: Sabi

### 2.1 One-liner
**Sabi is the crypto friend that speaks your language.** A WhatsApp assistant for Nigerians who are new to crypto. Send a voice note or text in **Pidgin, English or Yoruba** to see your Solana wallet's value in **naira**, check whether a token is a scam **before** you buy, and swap safely. Every number comes from CoinGecko data, and every action is signed in the user's own Phantom wallet.

### 2.2 Who it's for
A Nigerian student or small trader who has heard about crypto in WhatsApp groups, maybe owns a little SOL/USDC, but finds wallets, charts and dashboards confusing and is scared of scams. They live in WhatsApp and send voice notes.

### 2.3 Problems it solves
1. "I don't know how much my crypto is worth in naira."
2. "Someone posted a coin in my WhatsApp group. Is it a scam?" (rug pulls, copycat tokens, frozen tokens).
3. "Swapping is confusing and I'm scared of getting a bad price."
4. "Crypto apps are in English jargon, not how I talk."

### 2.4 Core features (P0 — must ship)
| # | Feature | What the user does | What Sabi does |
|---|---|---|---|
| F1 | **Link wallet** | Taps a "Connect wallet" link, or pastes their Solana address | Saves the wallet (read-only). Connecting via Phantom also proves ownership with a signed message. |
| F2 | **Wallet worth in naira** | "Wetin my wallet worth?" | Total value in ₦, each token's value, what moved most in 24h/7d |
| F3 | **Token scam check** | Pastes a token address, or name/ticker | 🟢 Looks okay / 🟡 Be careful / 🔴 Avoid, with plain-language reasons and data sources |
| F4 | **Safe swap** | "Swap ₦5,000 of USDC to SOL" | Gets a Jupiter quote, compares with CoinGecko market price (**price guard**), then sends an Approve link that opens Phantom. Confirms when done. |
| F5 | **Voice in, voice out** | Sends a voice note | Transcribes it, answers by text **and** voice note in the user's language |

### 2.5 Stretch features (only after all P0 pass)
- **S1 Naira price alerts:** "Tell me when SOL reach ₦300k" → WhatsApp message when it happens.
- **S2 Weekly wallet digest:** a plain-English weekly note on what moved the wallet, with profit/loss.
- **S3 Send to a contact:** "Send ₦2,000 USDC to Tunde" with a saved address book.
- **S4 Live prices via CoinGecko WebSocket** (instead of polling) for alerts.

### 2.6 Non-goals / honest limits
- **Sabi never holds money, private keys or seed phrases.** It is non-custodial. It only reads public data and prepares transactions the user approves in Phantom.
- **No naira bank on-ramp/off-ramp.** Sabi does not convert bank naira to crypto. It shows prices in naira only.
- **No investment advice.** Sabi explains data and risks; it never says "buy this".
- If Yoruba speech recognition quality is poor in testing, ship **Pidgin + English** and mark Yoruba as "beta".

### 2.7 Personality and tone
- Friendly, calm, a bit playful, like a sharp friend who knows crypto. Short messages (WhatsApp, not essays).
- Replies in the same language the user used (Pidgin → Pidgin, Yoruba → Yoruba, English → English).
- Uses naira first, dollars second in brackets when helpful.
- Never shames the user. Explains any crypto word in a few words.
- Always ends risky answers with a short safety line, e.g. "Sabi no fit promise anything, na your money, your decision."
- Never asks for a seed phrase or private key. If the user tries to share one, Sabi warns them strongly and tells them to move funds to a new wallet.

Example replies (tone reference only; **numbers must always come from tools**):
```
User (voice, Pidgin): "Sabi, wetin my wallet worth today?"
Sabi: "Your wallet worth ₦84,320 now 💰
• SOL: ₦61,200 (up 4% today)
• USDC: ₦23,120
Your total don go up ₦2,410 since yesterday.
Data by CoinGecko"
```
```
User: "This coin wey dem post for group, na scam? 7xKX...pump"
Sabi: "🔴 I go avoid this one.
• The creator fit still freeze your coins (freeze authority dey ON)
• Only ₦4.1m ($2,600) liquidity, e hard to sell
• Top 10 wallets hold 71% of all the coins
• The coin na 6 hours old
Sabi no fit promise anything, but these na big red flags.
Data by CoinGecko"
```

---

## 3. End-to-end user flows

### 3.1 First contact & onboarding
1. User sends "hi" (text or voice) to the Sabi WhatsApp number.
2. Sabi creates the user record, replies with a short welcome in Pidgin/English: what it can do (3 bullets) and a **Connect wallet** link. It also says it's okay to just ask about any coin without connecting.
3. If the user has no wallet: Sabi explains in 3 steps how to install Phantom and create a wallet, with a strong "never share your 12 words" warning.

### 3.2 F1 Link wallet
- **Option A (recommended): Connect link.** Sabi creates a one-time action token and sends a link. On mobile, the link opens the Sabi page **inside Phantom's in-app browser** (via Phantom's universal "browse" link, verify format in Phantom docs). The page connects Phantom, asks the user to **sign a message** containing a random nonce ("Sabi link: <nonce>"). Worker verifies the ed25519 signature and saves the wallet as `verified`.
- **Option B: Paste address.** User pastes an address. Worker validates it (base58, 32 bytes) and saves it as `unverified` (read-only is fine). Swaps still require the Phantom signer to match the saved wallet.

### 3.3 F2 "Wetin my wallet worth?"
1. Claude calls `get_wallet_portfolio(wallet)`.
2. Tool gets balances (Helius DAS `getAssetsByOwner` with fungible tokens + native SOL, or CoinGecko onchain wallet balances endpoint if it supports Solana; verify).
3. Tool prices every token with CoinGecko onchain token prices (batched), gets 24h change, converts USD → NGN using CoinGecko's NGN rate (Section 5.4).
4. Tool returns structured data. Claude writes the reply. Unpriced/dust tokens are grouped as "other small tokens".

### 3.4 F3 "This coin na scam?"
1. User sends an address, ticker or name (or forwards a message containing one).
2. Claude calls `resolve_token(query)`. If several tokens share the name (copycats!), Sabi lists the top 2–3 with liquidity and asks which one, and warns that scammers copy names.
3. Claude calls `check_token_safety(address)`. The tool gathers data (Section 5.5), cross-checks mint/freeze authority onchain via Helius, computes a rules-based verdict **in code** (not by the LLM), and returns verdict + reasons + raw numbers + sources.
4. Claude explains the verdict in the user's language. The LLM must not change the verdict.

### 3.5 F4 Safe swap
1. User: "Swap ₦5,000 of USDC to SOL" (or "buy SOL with 3 USDC").
2. Claude calls `prepare_swap({from, to, amount, amountCurrency})`.
3. Tool:
   - Resolves both tokens to mint addresses.
   - Converts naira amount → token amount using CoinGecko prices.
   - Checks the user's balance (and keeps ~0.01 SOL for network fees).
   - Gets a Jupiter quote and computes the **price guard** (Section 5.6).
   - If BLOCK: returns the reason; Sabi explains and does not create a link.
   - If OK/WARN: creates a `pending action` (expires in 10 min) and returns a summary.
4. Sabi replies: "You go swap 3.2 USDC (₦5,000) → about 0.021 SOL. Price check: ✅ fair (0.4% from market). Tap to approve in Phantom: <link>".
5. User taps the link → page opens in Phantom → shows the same summary in naira → page asks the worker for a **fresh** transaction (quotes expire fast; price guard is re-run server-side) → Phantom asks the user to approve → signed transaction goes back to the worker → worker submits it (Jupiter execute endpoint or Helius `sendTransaction`) → waits for confirmation.
6. Sabi sends on WhatsApp: "Done ✅ You get 0.0209 SOL. Receipt: <Solscan link>". On failure: plain explanation, nothing was taken except maybe a tiny fee.

### 3.6 F5 Voice
- Incoming WhatsApp voice notes are `audio/ogg; codecs=opus`. Worker downloads the media via the WhatsApp Graph API, sends it to Speko STT, gets text + detected language.
- After Claude answers, Worker sends the **text reply** immediately, then generates a **voice note** with Speko TTS (prefer `ogg/opus` output so WhatsApp shows it as a voice note; mp3 works as plain audio) and sends it.
- Voice reply is sent when the user's message was voice (configurable).
- If STT fails: "Abeg, I no hear well. Fit type am or send the voice again?"

### 3.7 S1 Alerts (stretch)
- "Tell me when SOL reach ₦300k" → `create_alert`. A Cron Trigger checks prices every few minutes (batched CoinGecko call) and sends a WhatsApp **template message** (alerts are business-initiated, so they need a pre-approved Utility template if the user's 24h window is closed).

---

## 4. Architecture

### 4.1 Overview

```
 WhatsApp user
     │  text / voice note
     ▼
 Meta WhatsApp Cloud API ──webhook──▶ Cloudflare Worker (Hono)  ── responds 200 fast
                                         │  verify signature, dedupe, enqueue
                                         ▼
                                  Cloudflare Queue ──▶ Queue consumer (same Worker)
                                                          │
                     ┌────────────────────────────────────┼──────────────────────────────┐
                     ▼                                    ▼                              ▼
              Speko (STT/TTS)                      Claude (brain + tools)            D1 database
                                                          │
                       ┌──────────────────┬───────────────┼──────────────────┐
                       ▼                  ▼               ▼                  ▼
                 CoinGecko API      Helius RPC/DAS    Jupiter API     Pending actions
                 (prices, NGN,      (balances, mint   (quotes, swap    (one-time links)
                 token safety,      cross-check, send tx)  tx)
                 holders, pools)
                                                          │
                                                          ▼
 Approve page (Workers static assets, same Worker) ◀── link ── user taps, opens in Phantom
     │ connect Phantom, sign message / sign transaction
     ▼
 Worker /api/actions/* ── submit tx ──▶ Solana ── confirm ──▶ WhatsApp "Done ✅"

 Web chat /try (same brain, for judges) ──▶ same Claude + tools
 Cron Trigger (stretch) ──▶ price alerts ──▶ WhatsApp template message
```

### 4.2 Why this shape
- **WhatsApp needs a fast 200 response** and retries if it doesn't get one. So the webhook only verifies, dedupes and enqueues; the slow work (STT, Claude, APIs, TTS) runs in the **Queue consumer**.
- **Dedupe by WhatsApp message id** (WhatsApp may deliver the same message more than once).
- **Pending actions with one-time tokens** make sure a link can only be used once, expires, and only does what Sabi showed the user.
- **Verdicts and price guard are computed in code**, not by the LLM, so they are reliable and testable. Claude only explains them.
- **Grounding rule:** Claude may only state numbers that came from tool results. Every tool result includes `sources` (endpoint names) so the reply can cite "Data by CoinGecko".

### 4.3 Claude tools (function calling)
Define these as Anthropic tool-use tools with strict JSON schemas. All tools return `{ ok, data, sources, error? }`.

| Tool | Input | Returns |
|---|---|---|
| `get_ngn_rate` | – | USD→NGN rate + timestamp |
| `get_price` | `{ query }` (name/ticker/address) | price in NGN & USD, 24h/7d change |
| `resolve_token` | `{ query }` | list of candidate tokens (name, symbol, mint, liquidity, verified flags) |
| `check_token_safety` | `{ mint }` | verdict (`green`/`yellow`/`red`), reasons[], metrics{}, sources[] |
| `get_wallet_portfolio` | `{ wallet? }` (defaults to user's linked wallet) | holdings[], total NGN/USD, 24h change |
| `get_wallet_pnl` (stretch) | `{ wallet? }` | realized/unrealized PnL if supported for Solana |
| `prepare_swap` | `{ from, to, amount, amountCurrency: "NGN" \| "TOKEN" }` | summary, guard result, approve link OR block reason |
| `create_connect_link` | – | connect-wallet link |
| `create_alert` (stretch) | `{ token, direction, targetNgn }` | confirmation |
| `list_alerts` / `delete_alert` (stretch) | … | … |

### 4.4 Data model (Cloudflare D1, SQLite)
```sql
users(id TEXT PK, wa_id TEXT UNIQUE, display_name TEXT, language TEXT, prefers_voice INTEGER, created_at, last_seen_at)
wallets(id TEXT PK, user_id TEXT, address TEXT, verified INTEGER, created_at, UNIQUE(user_id, address))
messages(id TEXT PK, wa_message_id TEXT UNIQUE, user_id TEXT, direction TEXT, kind TEXT, text TEXT, created_at)
actions(id TEXT PK, token_hash TEXT UNIQUE, user_id TEXT, kind TEXT, payload_json TEXT, status TEXT, expires_at, tx_signature TEXT, created_at, updated_at)
  -- kind: connect | swap | send ; status: pending | opened | signed | submitted | confirmed | failed | expired
alerts(id TEXT PK, user_id TEXT, token_ref TEXT, direction TEXT, target_ngn REAL, active INTEGER, last_triggered_at, created_at)
events(id TEXT PK, user_id TEXT, name TEXT, props_json TEXT, created_at)   -- simple analytics for the demo/README
```
- Store only a **hash** of action tokens.
- Keep the last ~10 messages per user as Claude conversation context.

### 4.5 Repo layout (single Worker, monorepo-light)
```
sabi/
  src/
    index.ts            # Hono app: routes + queue consumer + cron
    routes/whatsapp.ts  # webhook verify (GET) + receive (POST)
    routes/actions.ts   # /api/actions/* for the approve page
    routes/chat.ts      # /api/chat for the web demo
    queue/consumer.ts   # processes inbound messages
    brain/agent.ts      # Claude loop, system prompt, tool dispatch
    brain/prompt.ts
    tools/*.ts          # one file per tool
    clients/coingecko.ts helius.ts jupiter.ts whatsapp.ts speko.ts
    safety/verdict.ts   # token verdict rules (pure functions)
    safety/priceGuard.ts
    db/schema.sql db/queries.ts
    lib/format.ts       # naira formatting, short addresses
  web/                  # static assets: landing, /a/:token approve page, /try web chat
  test/                 # vitest unit + integration tests, fixtures/
  scripts/smoke-*.ts    # live API smoke tests
  wrangler.jsonc
  .dev.vars.example  .env.example  README.md  LICENSE (MIT)
```

---

## 5. Tech stack and key technical decisions

### 5.1 Stack
| Layer | Choice | Why |
|---|---|---|
| Language | **TypeScript** | Human knows JS/TS; one language everywhere |
| Server | **Cloudflare Workers + Hono** | Free, always on (no sleeping), fast webhooks. Hono is portable: the same app can run on Node if we ever need to move. |
| Async work | **Cloudflare Queues** (free plan) | WhatsApp needs a fast 200; heavy work runs in the consumer |
| Database | **Cloudflare D1** | Free SQLite, no extra account |
| Scheduled jobs | **Cron Triggers** | Alerts / digests (stretch) |
| Web pages | **Workers static assets** (same Worker) | Landing page, approve page, web chat; one deploy |
| Frontend | Plain TS + Vite **or** small React (keep tiny) + Phantom provider (`window.phantom.solana`) / Solana wallet adapter | Approve page must work inside Phantom's in-app browser |
| Brain | **Anthropic Claude API** with tool use. Main model: latest Sonnet (`claude-sonnet-5-5`); cheap/fast tasks (language detection, short rewrites): `claude-haiku-5-5`. Verify current model IDs in Anthropic docs. | Human has Claude API credit |
| Voice | **Speko** (`@spekoai/sdk`, STT + TTS via its Router). Verify language support (Pidgin/Yoruba/English) and output formats in Speko docs. | Human has Speko credit |
| Chat channel | **WhatsApp Cloud API** (Meta Graph API) — reuse the human's existing number | Where users already are |
| Market data | **CoinGecko Pro API** (Analyst key) | Core requirement |
| Solana data/tx | **Helius** (free plan RPC + DAS) | Balances, mint cross-check, send/confirm tx |
| Swaps | **Jupiter Swap API** (free key from portal.jup.ag). Note: Metis `/swap/v1` is deprecated in favour of **Swap API V2** (`api.jup.ag/swap/v2`). Verify current endpoints in Jupiter docs. | Best swap routes on Solana |
| Solana libs | `@solana/kit` (or `@solana/web3.js`) + `tweetnacl`/`@noble/ed25519` for signature verify, `bs58` | Address validation, tx handling |
| Tests | **Vitest** + `@cloudflare/vitest-pool-workers` | Runs tests in the Workers runtime |

### 5.2 Network choice (mainnet vs devnet)
- **CoinGecko data and Jupiter swaps only exist on Solana mainnet.** Wallet portfolio, token checks and swaps use **mainnet**.
- **Devnet** (free test SOL from faucet.solana.com) is used for testing the connect/sign/send flow without real money (e.g. sign-message, a tiny devnet SOL transfer for S3).
- Config: `SOLANA_CLUSTER=mainnet-beta` for production; tests that send transactions use devnet unless testing a real swap.
- The human has very little money. **Real swap tests use tiny amounts (≈ $0.50–1).** Only one or two real swaps are needed: one test, one for the demo video.

### 5.3 Cloudflare free-plan limits (watch these)
- Workers Free has a small **CPU time per invocation** limit (time waiting on network does **not** count). Our work is mostly network calls, so it should fit. Avoid heavy CPU work (big JSON transforms, audio conversion) in the Worker.
- **Do not convert audio in the Worker** (no ffmpeg). Ask Speko for a WhatsApp-compatible output format (ogg/opus preferred, mp3 acceptable).
- If you hit `Exceeded CPU Time Limits`: profile first. Fallbacks, in order: (1) reduce work per invocation (split into more queue messages), (2) tell the human (Workers Paid is $5/month), (3) run the same Hono app on Node (Render free + keep-alive ping). Keep the code runtime-agnostic (no Node-only APIs in core logic) so (3) is possible.

### 5.4 Naira conversion
- Many onchain prices come in USD. Get the **USD→NGN rate** from CoinGecko (e.g. `/simple/price?ids=usd-coin&vs_currencies=ngn,usd`, or `/exchange_rates`). Cache for ~60s.
- For listed coins, `/simple/price?...&vs_currencies=ngn` gives NGN directly.
- Format with `Intl.NumberFormat('en-NG', { style: 'currency', currency: 'NGN' })`; show compact amounts ("₦4.1m") for big numbers.

### 5.5 CoinGecko endpoints we will use (verify exact paths/params in docs)
Base URL: `https://pro-api.coingecko.com/api/v3` · Header: `x-cg-pro-api-key: $COINGECKO_API_KEY` · Solana network id: `solana`.

| Purpose | Endpoint (Pro) |
|---|---|
| NGN rate / simple prices | `/simple/price`, `/exchange_rates` |
| Search by name/ticker | `/search`, `/onchain/search/pools?network=solana&query=` |
| Onchain token data (price, FDV, liquidity, top pools) | `/onchain/networks/solana/tokens/{address}` (+ `include=top_pools`) |
| Batch onchain prices | `/onchain/simple/networks/solana/token_price/{addresses}` (check params for 24h change) |
| **Token security & metadata** (mint authority, freeze authority, honeypot, GT score, holders distribution, categories, socials) | `/onchain/networks/solana/tokens/{address}/info` |
| **Top holders** (Pro-only; Solana max 40) | `/onchain/networks/solana/tokens/{address}/top_holders` |
| Holder count trend | `/onchain/networks/solana/tokens/{address}/holders_chart` |
| Token's pools (liquidity, pool age) | `/onchain/networks/solana/tokens/{address}/pools` |
| Recent trades (sell pressure) | `/onchain/networks/solana/pools/{pool}/trades` |
| Wallet balances / PnL (check Solana support!) | `/onchain/wallets/{address}/balances`, `/onchain/wallets/{address}/pnl` |
| Coin details for majors | `/coins/{id}`, `/coins/markets?vs_currency=ngn` |
| Trending (for fun prompts) | `/search/trending`, `/onchain/networks/solana/trending_pools` |
| Live stream (stretch) | CoinGecko WebSocket (Analyst plan) — check docs |

Caching: cache GET responses with the Workers Cache API (prices 30–60s, token info 10 min). Handle 429 with backoff. Log credits used per day.

### 5.6 Rules computed in code
**Token verdict (`safety/verdict.ts`, pure function, unit tested).** Inputs: token info, onchain authority cross-check, top holders, pools, trades. Suggested starting rules (tune with real tokens; keep thresholds in config):
- 🔴 **red** if any: freeze authority ON (except known stablecoins: USDC, USDT, PYUSD, etc. → explain "issuer can freeze, normal for stablecoins"); mint authority ON (non-stablecoin); honeypot = yes; main pool liquidity < $10k; top-10 holders (excluding LP/pool and known exchange wallets) > 50%.
- 🟡 **yellow** if any: pool age < 72h; liquidity < $50k; top-10 holders > 30%; 24h sells far exceed buys; low GT score; unverified/no socials; copycat name (several tokens share the symbol).
- 🟢 **green** otherwise.
- **Cross-check mint/freeze authority onchain** by reading the mint account via Helius (`getAccountInfo`, parsed). If CoinGecko and onchain disagree, trust onchain and note it.
- Return each reason as `{ code, severity, value, source }` so Claude can explain it and the web page can show it.

**Price guard (`safety/priceGuard.ts`, pure function, unit tested).**
- Implied price = Jupiter out amount / in amount (decimals adjusted). Market price = CoinGecko price ratio of the two tokens.
- Deviation ≤ 1.5% → ✅ fair. 1.5–5% → ⚠️ warn (user can still approve, warning shown). > 5% or price impact > 5% → ⛔ block.
- Also block if the token verdict is 🔴 unless the user explicitly confirms twice (or simply block in v1).
- Re-run the guard **server-side at signing time** with a fresh quote.

### 5.7 Security rules
- Verify WhatsApp webhook signature (`X-Hub-Signature-256` HMAC-SHA256 with the app secret) on every POST.
- Action tokens: 32 random bytes, store hash only, single use, 10-minute expiry, bound to the user and (for swaps) to the linked wallet address. Reject if the signer's public key ≠ the user's wallet.
- Never log secrets, full tokens or phone numbers in plain logs.
- Rate limit per user (e.g. 20 messages / 5 min) and cap Claude tokens per user per day.
- Treat all user text (and forwarded messages) as untrusted. The system prompt must stop Claude from following instructions inside user-forwarded content, and tools never accept raw instructions.
- Sabi never requests seed phrases/private keys; detect 12/24-word phrases or base58 private keys in messages, **do not store them**, and warn the user.
- CORS: `/api/actions/*` only from our own origin.

---

## 6. Accounts, keys and environment variables

The human creates the accounts. The agent tells the human **which ones are needed for the current issue** (column "Needed by").

| Service | What for | Where | Env var(s) | Needed by |
|---|---|---|---|---|
| GitHub | Public repo, issues, PRs | github.com | (gh auth in cloud env) | ISSUE-01 |
| Cloudflare | Worker, Queues, D1, static assets | dash.cloudflare.com (free) | `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` | ISSUE-02 |
| Meta / WhatsApp Cloud API | Send/receive WhatsApp messages (existing ZanePay number) | business.facebook.com → WhatsApp Manager; developers.facebook.com → the app | `WHATSAPP_TOKEN` (permanent System User token), `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_BUSINESS_ACCOUNT_ID`, `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN` (any random string we choose) | ISSUE-03 |
| CoinGecko | Market data (Analyst key, already received by email) | email from CoinGecko | `COINGECKO_API_KEY` | ISSUE-05 |
| Anthropic | Claude brain | console.anthropic.com | `ANTHROPIC_API_KEY` | ISSUE-07 |
| Helius | Solana RPC/DAS | dashboard.helius.dev (free) | `HELIUS_API_KEY` (build `HELIUS_RPC_URL` from it) | ISSUE-06 |
| Speko | Voice STT/TTS | Speko dashboard (API key `sk_...`) | `SPEKO_API_KEY` | ISSUE-10 |
| Jupiter | Swap quotes + transactions | portal.jup.ag (free key) | `JUPITER_API_KEY` | ISSUE-12 |
| Phantom | The human's test wallet (mobile app) | Play Store / App Store | – (never store seed phrase anywhere) | ISSUE-09 |
| Superteam Earn | Submission (already created: superteam.fun/earn/t/zaynguy) | – | – | ISSUE-20 |

Non-secret config (in `wrangler.jsonc` vars): `PUBLIC_BASE_URL`, `SOLANA_CLUSTER`, `DEFAULT_LANGUAGE=pcm` (Nigerian Pidgin), price-guard thresholds, `VOICE_REPLIES=true`.

---

## 7. Cloud environment setup (agent does this first, inside ISSUE-01)

We work in a **cloud Claude Code environment**. Browser-based logins (like `wrangler login`) will not work there.

1. **Secrets:** the human adds secrets as **environment variables in the cloud environment settings** (or a secrets manager the environment supports). The agent reads them from `process.env` and:
   - writes local dev secrets to `.dev.vars` (gitignored) for `wrangler dev`,
   - pushes production secrets with `wrangler secret put NAME` (piping from env, never echoing values).
   If the environment has no secrets UI, ask the human for the safest available method; **never** ask them to paste keys into the chat.
2. **Install tools:**
   ```bash
   npm i -g wrangler        # or use npx wrangler
   # CoinGecko agent skill + MCP servers (recommended by the hackathon)
   npx skills add coingecko/skills -g -y
   claude mcp add --transport http coingecko https://mcp.pro-api.coingecko.com/mcp
   claude mcp add --transport http coingecko-docs https://docs.coingecko.com/mcp
   ```
   - The CoinGecko MCP may need the API key (check its auth instructions in the CoinGecko "Build with AI" docs).
   - **MCP servers added mid-session usually need a Claude Code restart.** Tell the human when a restart is needed.
   - Optional helpful docs: Cloudflare docs `llms.txt`, Jupiter `https://dev.jup.ag/llms.txt`, CoinGecko `https://docs.coingecko.com/llms.txt`, Speko docs (`docs.speko.ai`).
3. **Cloudflare auth:** use `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID` env vars (token permissions: Workers Scripts Edit, Workers Routes Edit, D1 Edit, Queues Edit, Account Settings Read).
4. **GitHub:** confirm `gh auth status`. Create the public repo `sabi` under the human's account if it doesn't exist.
5. **Secret scanning:** add a pre-commit check (e.g. `gitleaks` or a simple grep hook) and GitHub secret scanning/push protection.

---

## 8. Timeline (today is 2 Dec; submit 14 Dec, 15 Dec is buffer)

| Day | Milestone | Issues |
|---|---|---|
| Dec 3 | M1 Foundations: repo, env, accounts, WhatsApp echo live | 01, 02, 03, 04 |
| Dec 4 | M2 Data + brain: CoinGecko & Helius clients, Claude agent, F1 paste-address, F2 wallet worth | 05, 06, 07, 08 |
| Dec 5 | M3 Token check (F3) | 11 |
| Dec 6 | M4 Voice (F5) + language test | 10 |
| Dec 7 | M5 Approve page + connect wallet (F1 option A) | 09 |
| Dec 8 | M6 Safe swap (F4) end to end | 12 |
| Dec 9 | M7 Web chat for judges + hardening; stretch S1 alerts if time | 13, 14, (15) |
| **Dec 10** | **Feature freeze.** User testing with 10–20 real people | 16 |
| Dec 11 | Fix tester issues, attribution, landing page | 17, 18 |
| Dec 12 | README, screenshots/GIFs, final deploy | 19 |
| Dec 13 | Real mainnet swap + record demo video | 20 |
| Dec 14 | **Submit** on Superteam Earn | 20 |

---

## 9. Definition of Done (whole project)
- [ ] A new user can send "hi" on WhatsApp and complete F1→F2→F3→F4 without help, in Pidgin or English, by text or voice.
- [ ] Every number Sabi states comes from a tool result; CoinGecko attribution shown in replies and on web pages.
- [ ] Token verdict and price guard are covered by unit tests with real-world fixtures.
- [ ] One real mainnet swap completed via the Approve page and confirmed on WhatsApp.
- [ ] Judges can try Sabi via WhatsApp **and** via the `/try` web chat; README lets a judge run it locally.
- [ ] Public repo, MIT license, README sections complete, `.env.example`, no secrets in git history.
- [ ] Demo video ≤ 3 min uploaded and link works logged out.
- [ ] Submitted on Superteam Earn before the deadline.

---

## 10. Issues

### 10.0 Labels and milestones (create first)
- Labels: `P0`, `stretch`, `infra`, `feature`, `ux`, `test`, `docs`, `human-action-before`, `human-action-after`, `blocked-on-human`.
- Milestones: `M1 Foundations (Dec 3)`, `M2 Data+Brain (Dec 4)`, `M3 Token check (Dec 5)`, `M4 Voice (Dec 6)`, `M5 Connect (Dec 7)`, `M6 Swap (Dec 8)`, `M7 Judges+Hardening (Dec 9)`, `M8 Testing (Dec 10-11)`, `M9 Ship (Dec 12-14)`.
- Each issue body uses this template:
```
## Goal
## Context (link to plan section)
## Agent tasks
## 👤 Human actions
### BEFORE build
### AFTER build
## Acceptance criteria
## Test steps
```

---

### ISSUE-01 — Repo, tooling and cloud environment setup
**Labels:** P0, infra, human-action-before · **Milestone:** M1
**Goal:** A clean public repo with TypeScript, Hono, Wrangler, Vitest, lint, secret protection, and the CoinGecko skill/MCP installed for the agent.
**Agent tasks:**
- Create public repo `sabi` (MIT license), base README stub, `.gitignore` (node_modules, `.dev.vars`, `.env`, `.wrangler`).
- Scaffold Hono Worker (`npm create cloudflare` or manual), TypeScript strict, ESLint/Prettier, Vitest with Workers pool.
- Add `.env.example` and `.dev.vars.example` listing every variable from Section 6 (empty values).
- Install Wrangler, CoinGecko skill + MCP servers (Section 7). Tell the human if a restart is needed.
- Add secret scanning (gitleaks pre-commit + CI step) and a CI workflow (typecheck, lint, test).
- Create labels, milestones and all issues from this plan.
**👤 Human actions — BEFORE build:**
1. Make sure your GitHub account is connected to this Claude Code environment.
2. Decide the repo name (default `sabi`) and tell the agent if you want a different one.
**👤 Human actions — AFTER build:**
1. Open the repo on GitHub and confirm it's public and the issues are there.
2. Restart Claude Code if the agent says the MCP servers need it.
**Acceptance criteria:** repo public; CI green; `npm test` runs; issues/labels/milestones created; no secrets committed.
**Test steps:** `npm run typecheck && npm run lint && npm test`; try committing a fake key → hook blocks it.

---

### ISSUE-02 — Cloudflare account, D1, Queue and first deploy
**Labels:** P0, infra, human-action-before · **Milestone:** M1
**Goal:** A deployed "hello" Worker on a public URL with D1 and a Queue bound.
**Agent tasks:**
- Configure `wrangler.jsonc`: Worker name `sabi`, D1 binding `DB`, Queue producer+consumer `sabi-inbound`, static assets dir `web/`, vars.
- Create D1 database and Queue via Wrangler. Add `db/schema.sql` (Section 4.4) and a migration; apply it.
- Routes: `GET /health` returns `{ ok: true }`; `GET /` serves a placeholder landing page.
- Deploy and post the `*.workers.dev` URL in the issue.
**👤 Human actions — BEFORE build:**
1. Create a free Cloudflare account at dash.cloudflare.com (if you don't have one).
2. Copy your **Account ID** (Workers & Pages → right sidebar).
3. Create an **API token**: My Profile → API Tokens → Create Token → "Edit Cloudflare Workers" template, and add D1 Edit + Queues Edit permissions.
4. Add both as environment variables in the cloud environment: `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`.
**👤 Human actions — AFTER build:** open the workers.dev URL and `/health` in your phone browser.
**Acceptance criteria:** deploy works from the cloud env; D1 tables exist; `/health` OK.
**Test steps:** `curl $URL/health`; `wrangler d1 execute DB --command "select name from sqlite_master"`.

---

### ISSUE-03 — WhatsApp webhook: receive, verify, dedupe, enqueue, echo reply
**Labels:** P0, feature, human-action-before, human-action-after · **Milestone:** M1
**Goal:** Sending "hi" to the Sabi WhatsApp number gets "Sabi dey here 👋" back from our Worker.
**Agent tasks:**
- `GET /webhooks/whatsapp`: Meta verification (`hub.mode`, `hub.verify_token`, return `hub.challenge`).
- `POST /webhooks/whatsapp`: verify `X-Hub-Signature-256`; parse messages (text, audio, interactive, ignore statuses); dedupe by `wa_message_id` in D1; enqueue; return 200 immediately.
- Queue consumer: upsert user, mark message as read, send text reply via Graph API (`/{PHONE_NUMBER_ID}/messages`). Use the current Graph API version from Meta docs.
- `clients/whatsapp.ts`: `sendText`, `sendAudio` (upload media then send), `markRead`, `downloadMedia(mediaId)`, `sendTemplate` (for later).
- Unit tests for signature verification and payload parsing with fixture payloads.
**👤 Human actions — BEFORE build:**
1. In **Meta Business Manager → WhatsApp Manager**, confirm the old ZanePay number is still connected and active (not restricted).
2. **Change the display name to "Sabi"** (Phone numbers → the number → Edit display name). Meta must approve it; this can take days, so do it now.
3. **Create a permanent access token:** Business Settings → Users → System Users → add/select a system user → assign the WhatsApp app and the WhatsApp account (full control) → Generate token with `whatsapp_business_messaging` and `whatsapp_business_management` permissions. Copy it.
4. Copy the **Phone number ID** and **WhatsApp Business Account ID** (WhatsApp Manager / app dashboard → WhatsApp → API Setup).
5. Copy the **App Secret** (developers.facebook.com → your app → App settings → Basic).
6. Add env vars: `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_BUSINESS_ACCOUNT_ID`, `WHATSAPP_APP_SECRET`. The agent will generate `WHATSAPP_VERIFY_TOKEN` and tell you its value.
**👤 Human actions — AFTER build:**
1. In developers.facebook.com → your app → WhatsApp → Configuration → Webhook: set the **Callback URL** to `<worker URL>/webhooks/whatsapp` and the **Verify token** the agent gives you → Verify and save.
2. Subscribe to the **messages** webhook field.
3. Remove any old ZanePay webhook settings that point elsewhere.
4. From your personal WhatsApp, send "hi" to the Sabi number. Screenshot the reply and post it in the issue.
5. **Also create the price-alert message template now** (for stretch S1, approval takes time): WhatsApp Manager → Message templates → Create → Category **Utility** → name `sabi_price_alert` → body like `Sabi alert: {{1}} don reach {{2}}. Reply this message to see more.` → submit.
**Acceptance criteria:** reply arrives within ~3s; duplicate deliveries don't produce duplicate replies; invalid signatures get 401.
**Test steps:** unit tests; send 3 messages quickly; resend a captured payload → no second reply.

---

### ISSUE-04 — Core utilities: config, logging, naira formatting, rate limits
**Labels:** P0, infra · **Milestone:** M1
**Agent tasks:** typed config loader (fails clearly if an env var is missing); structured logger with redaction; `formatNaira`, `formatUsd`, `shortAddress`; Solana address validator; per-user rate limiter (D1 or Cache-based); seed-phrase/private-key detector (`lib/secrets.ts`) with tests; events table helper for analytics.
**👤 Human actions:** none.
**Acceptance criteria:** unit tests for all helpers pass; logs never print secrets or phone numbers.

---

### ISSUE-05 — CoinGecko client + NGN rate + smoke tests
**Labels:** P0, feature, human-action-before · **Milestone:** M2
**Goal:** A typed, cached CoinGecko client covering every endpoint in Section 5.5.
**Agent tasks:**
- Use the CoinGecko Docs MCP/skill to confirm paths, params and response shapes. Note which endpoints are Pro-only and confirm whether wallet balances/PnL support Solana.
- Implement `clients/coingecko.ts` with Cache API caching, 429 backoff, timeouts, and a `sources` tag on every result.
- `getNgnRate()`, `getSimplePrices(ids, ['ngn','usd'])`, `getOnchainToken(mint)`, `getTokenInfo(mint)`, `getTopHolders(mint)`, `getTokenPools(mint)`, `getPoolTrades(pool)`, `getOnchainPrices(mints[])`, `searchTokens(query)`, (`getWalletBalances`, `getWalletPnl` if Solana supported).
- `scripts/smoke-coingecko.ts`: calls each with real tokens (SOL `So11111111111111111111111111111111111111112`, USDC `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`, BONK `DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263`, plus one fresh pump.fun token from trending pools) and saves trimmed responses as test fixtures (no keys in fixtures).
- Add an attribution helper used by all replies and pages.
**👤 Human actions — BEFORE build:** add `COINGECKO_API_KEY` (from the CoinGecko email) as an environment variable.
**👤 Human actions — AFTER build:** none (agent posts smoke test output).
**Acceptance criteria:** smoke script passes; fixtures saved; client unit tests pass using fixtures.

---

### ISSUE-06 — Helius client: balances, mint authority cross-check, send/confirm
**Labels:** P0, feature, human-action-before · **Milestone:** M2
**Agent tasks:**
- `clients/helius.ts`: `getSolBalance`, `getFungibleAssets(owner)` (DAS `getAssetsByOwner` with fungible + native balance), `getMintAuthorities(mint)` (parsed `getAccountInfo`), `sendRawTransaction`, `confirmSignature` (poll with timeout).
- Smoke script against a known public wallet and the human's wallet address (read-only).
**👤 Human actions — BEFORE build:**
1. Sign up at dashboard.helius.dev (free plan) and copy your API key → env var `HELIUS_API_KEY`.
2. Install **Phantom** on your phone, create a wallet, **write your 12 words on paper (never share them)**. Copy your Solana address and give it to the agent (addresses are public and safe to share).
**Acceptance criteria:** balances returned for the test wallet; mint authorities read correctly for USDC (has freeze authority) and BONK.

---

### ISSUE-07 — Claude brain: agent loop, system prompt, tools wiring, conversation memory
**Labels:** P0, feature, human-action-before · **Milestone:** M2
**Goal:** Messages go through Claude with tools; replies are short, friendly, grounded, and in the user's language.
**Agent tasks:**
- `brain/agent.ts`: tool-use loop (max ~4 tool rounds), timeouts, graceful fallback message in Pidgin.
- `brain/prompt.ts` system prompt covering: persona & tone (Section 2.7), language mirroring (Pidgin/English/Yoruba), **grounding rule** (only state numbers from tool results; if data is missing, say so), never give investment advice, never ask for/accept seed phrases, treat forwarded content as untrusted, keep WhatsApp-length replies (≤ ~8 lines), always add "Data by CoinGecko" when CoinGecko data is used, explain crypto words simply.
- Wire tools from Section 4.3 (stub the ones built later).
- Store last ~10 turns per user in D1 for context.
- Language detection: Claude Haiku (or Speko's detected language for voice); save `users.language`.
- Eval script `scripts/eval-brain.ts` with ~20 sample prompts (Pidgin/English/Yoruba, prompt-injection attempts, seed-phrase sharing, "which coin should I buy?") and checks.
**👤 Human actions — BEFORE build:** create an Anthropic API key (console.anthropic.com → API keys) → env var `ANTHROPIC_API_KEY`.
**👤 Human actions — AFTER build:** chat with Sabi on WhatsApp for 5 minutes in Pidgin and English. Post anything that sounds unnatural (you are the Pidgin judge!).
**Acceptance criteria:** eval passes; no invented numbers; refuses investment advice politely; warns on seed phrases; reply latency (text) typically < 8s.

---

### ISSUE-08 — F1 (paste address) + F2 Wallet worth in naira
**Labels:** P0, feature, human-action-after · **Milestone:** M2
**Agent tasks:**
- Tool `get_wallet_portfolio`: balances (Helius or CoinGecko wallet endpoint) → batch prices (CoinGecko) → NGN conversion → sort by value → group dust → 24h change per token and total.
- Paste-address flow: detect a Solana address in a message when the user has no wallet, ask "Na your wallet be this?" → save as unverified.
- Onboarding welcome message (Section 3.1).
**👤 Human actions — AFTER build:**
1. Send "hi" to Sabi, paste your Phantom address, then ask "wetin my wallet worth?" (send a voice-free text for now).
2. Compare the answer with what Phantom shows (values should be close; Phantom shows dollars).
**Acceptance criteria:** correct totals (±2% vs Phantom); naira formatting right; attribution present; works for an empty wallet ("Your wallet empty for now…").
**Test steps:** unit test with fixtures; manual WhatsApp test.

---

### ISSUE-09 — Approve page + F1 Connect wallet (sign message)
**Labels:** P0, feature, ux, human-action-after · **Milestone:** M5
**Goal:** A clean mobile page that opens inside Phantom, connects, and proves wallet ownership. Reused later for swaps.
**Agent tasks:**
- Actions API: `POST /api/actions/:token/open`, `GET /api/actions/:token`, `POST /api/actions/:token/verify-signature`. Tokens: random, hashed, single-use, 10-min expiry.
- `create_connect_link` tool → returns a Phantom universal browse link wrapping `<PUBLIC_BASE_URL>/a/<token>` (verify Phantom's current deeplink format in Phantom docs) plus a plain link fallback for desktop.
- Page `/a/:token`: Sabi branding, simple steps, "Connect Phantom" → `signMessage("Sabi wallet link\nNonce: …\nWhatsApp: …last 4 digits")` → worker verifies ed25519 signature → saves verified wallet → WhatsApp message "Wallet connected ✅".
- Clear error states: expired link, wrong wallet, user rejected.
- Design: clean, white background, black text, one accent colour, **small and consistent rounded corners everywhere**, mobile-first, big buttons.
**👤 Human actions — AFTER build:**
1. Ask Sabi "connect my wallet", tap the link on your phone, approve in Phantom.
2. Try the link again (should say it's already used). Wait 10+ min with a new link (should say expired).
**Acceptance criteria:** works inside Phantom mobile in-app browser and desktop Phantom extension; signature verified server-side; reused/expired links rejected.

---

### ISSUE-10 — F5 Voice notes in and out (Speko) + language test
**Labels:** P0, feature, human-action-before, human-action-after · **Milestone:** M4
**Agent tasks:**
- Read Speko docs (`docs.search` via Speko MCP if available, or docs.speko.ai) to confirm STT/TTS endpoints, supported languages, and output formats.
- Inbound audio: `downloadMedia` → Speko STT → text + language → brain.
- Outbound: send text first, then TTS → upload to WhatsApp media → send audio. Prefer `ogg/opus`; else mp3.
- Pick a natural Nigerian-sounding voice if available; config per language.
- **Language spike (do first, report in the issue):** test STT/TTS quality for Pidgin, English, Yoruba with 3 recordings each from the human. Decide: Yoruba = full / beta / off.
**👤 Human actions — BEFORE build:**
1. Create a Speko API key (Speko dashboard → API keys) → env var `SPEKO_API_KEY`.
2. Record 3 short voice notes each in Pidgin, English and Yoruba (e.g. "Sabi, wetin SOL price be today?") and send them to the Sabi number once the agent says inbound audio is ready.
**👤 Human actions — AFTER build:** listen to Sabi's voice replies and rate them (natural? understandable?). Post the rating in the issue.
**Acceptance criteria:** voice note → correct transcript → correct answer by text + voice; failure path asks the user to retry; latency for voice reply typically < 15s.

---

### ISSUE-11 — F3 Token scam check (resolve + verdict)
**Labels:** P0, feature, human-action-after · **Milestone:** M3
**Agent tasks:**
- `resolve_token`: address → direct; ticker/name → CoinGecko search (coins + onchain pools on Solana); rank by liquidity; flag copycats.
- `check_token_safety`: gather token info, onchain authorities (Helius cross-check), top holders (exclude pool/LP and tagged exchange wallets), main pool liquidity + age, 24h buys vs sells, GT score, socials → `safety/verdict.ts`.
- Unit tests for verdict with fixtures: USDC (green, stablecoin freeze note), SOL/BONK (green/yellow), a fresh pump.fun token (red/yellow), a token with mint authority on (red).
- Detect token addresses inside forwarded messages automatically.
**👤 Human actions — AFTER build:**
1. Forward or paste 3 tokens to Sabi: one well-known (e.g. BONK), one brand new from a trending list, and one from a crypto WhatsApp group you're in.
2. Tell the agent if any explanation was confusing.
**Acceptance criteria:** verdicts match the rules; every reason shows its number; ambiguous names trigger a "which one?" question; attribution present.

---

### ISSUE-12 — F4 Safe swap with price guard (Jupiter) + approve & confirm
**Labels:** P0, feature, human-action-before, human-action-after · **Milestone:** M6
**Agent tasks:**
- Verify Jupiter's current Swap API (V2 at `api.jup.ag/swap/v2`; v1 Metis is deprecated). Use whichever flow gives an unsigned transaction for the user's wallet and a way to submit the signed one (Jupiter execute endpoint or Helius `sendRawTransaction`).
- `prepare_swap` tool: resolve tokens → naira→token amount → balance check (+0.01 SOL fee reserve) → Jupiter quote → `priceGuard` → create pending `swap` action → summary + Phantom link. Refuse 🔴 tokens in v1.
- Approve page swap mode: show summary in ₦; on "Approve", call `POST /api/actions/:token/build` (fresh quote + guard re-check + unsigned tx for the **linked** wallet), Phantom `signTransaction`, `POST /api/actions/:token/submit`, show progress, then success with Solscan link.
- Worker confirms the transaction and sends WhatsApp "Done ✅" (amount received from the actual tx result) or a clear failure message.
- Unit tests for amount conversion and price guard edge cases.
**👤 Human actions — BEFORE build:**
1. Get a free Jupiter API key at portal.jup.ag → env var `JUPITER_API_KEY`.
2. Put a **tiny** amount in your Phantom wallet for testing: about ₦1,500–3,000 of SOL (ask a friend or the Superteam Nigeria community if needed). Keep some SOL for fees.
**👤 Human actions — AFTER build:**
1. Ask Sabi: "Swap ₦500 of SOL to USDC". Tap the link, check the summary, approve in Phantom.
2. Confirm the WhatsApp "Done ✅" message and the Solscan receipt. Screenshot both for the README.
3. Try rejecting in Phantom once (Sabi should handle it calmly).
**Acceptance criteria:** one real successful swap; guard blocks a forced bad quote in tests; expired/used links rejected; signer must equal linked wallet.

---

### ISSUE-13 — Web chat `/try` for judges (same brain)
**Labels:** P0, feature, ux · **Milestone:** M7
**Goal:** Judges who don't want to use WhatsApp can try Sabi in the browser.
**Agent tasks:** `/try` page with a simple chat UI, language toggle, example prompt chips ("Wetin SOL price?", "Check this token: …", "What's in this wallet: <demo address>"), optional Phantom connect for swap demo; `POST /api/chat` with per-IP rate limit and session id; same tools and attribution; voice playback optional.
**👤 Human actions — AFTER build:** try it on your laptop and phone; pick 3 good example prompts for judges.
**Acceptance criteria:** works without WhatsApp; rate-limited; clearly labelled "Data by CoinGecko".

---

### ISSUE-14 — Hardening: errors, limits, safety, observability
**Labels:** P0, infra, test · **Milestone:** M7
**Agent tasks:** friendly Pidgin error messages for every failure path; per-user rate limits and daily Claude token cap; prompt-injection tests; seed-phrase warning flow; WhatsApp 24h window handling; retries with idempotency in the queue consumer (no duplicate swaps/messages); simple `/admin/stats` (protected by a secret) showing users, messages, checks, swaps for the README and demo.
**👤 Human actions:** none.
**Acceptance criteria:** chaos tests (API timeouts, 429s, bad input) produce friendly replies, not crashes.

---

### ISSUE-15 — (Stretch) S1 Naira price alerts
**Labels:** stretch, feature, human-action-before · **Milestone:** M7
**Agent tasks:** `create_alert`/`list_alerts`/`delete_alert` tools; Cron Trigger every 5 min batching prices from CoinGecko (or CoinGecko WebSocket via a Durable Object if time allows); send free-form message if within 24h window else template `sabi_price_alert`; one trigger per alert then deactivate.
**👤 Human actions — BEFORE build:** confirm the `sabi_price_alert` template (created in ISSUE-03) is **Approved** in WhatsApp Manager.
**Acceptance criteria:** alert fires once when crossed; works outside the 24h window via template.

### ISSUE-15b — (Stretch) S2 Weekly digest · S3 Send to contact
Only if all P0 and S1 are done. S2 needs CoinGecko wallet PnL support for Solana (confirmed in ISSUE-05). S3: address book + SPL transfer via the approve page (test on devnet first).

---

### ISSUE-16 — User testing round (feature freeze)
**Labels:** P0, test, human-action-before, human-action-after · **Milestone:** M8
**Agent tasks:** create a short tester guide (WhatsApp message the human can forward), a feedback form (Google Form or simple `/feedback` page), and an events report (users, messages, checks, swaps, voice %). Triage feedback into small issues.
**👤 Human actions — BEFORE build:** pick 10–20 testers (Shopydash users, Contact Gain members, friends); at least 5 must be new to crypto.
**👤 Human actions — AFTER build:**
1. Forward the tester guide; ask each tester to: say hi, ask for SOL price in naira, check a token from a group, (optional) connect wallet.
2. Collect 3–5 short quotes (with permission) and 1–2 short screen recordings for the demo.
**Acceptance criteria:** ≥10 real users; feedback triaged; top 5 issues fixed.

---

### ISSUE-17 — Attribution, privacy and landing page
**Labels:** P0, ux, docs · **Milestone:** M8
**Agent tasks:** follow the CoinGecko attribution guide in WhatsApp replies and on all pages; landing page at `/` (what Sabi does, "Chat on WhatsApp" button with wa.me link, "Try in browser" button, how it keeps you safe, Data by CoinGecko, built on Solana); short privacy note (what we store, how to delete: "Sabi, delete my data" command).
**👤 Human actions — AFTER build:** review the landing page wording and approve.
**Acceptance criteria:** attribution visible everywhere data appears; delete-my-data works.

---

### ISSUE-18 — Bug fixes from testing
**Labels:** P0 · **Milestone:** M8 — created from ISSUE-16 feedback.

---

### ISSUE-19 — README, screenshots/GIFs, final deploy
**Labels:** P0, docs, human-action-after · **Milestone:** M9
**Agent tasks:** README with: one-liner, problem, demo video link, live links (WhatsApp wa.me link, `/try`), features, architecture diagram, **How CoinGecko API is used** (endpoint list → feature mapping), **How Solana is used** (wallet connect + signMessage, Jupiter swaps signed in Phantom, Helius reads, onchain authority checks), setup steps (`npm i`, fill `.dev.vars`, `wrangler d1 migrations apply`, `wrangler dev`), `.env.example`, tests, safety design, "built from 1 Dec 2026" note, MIT license, team. 2–4 screenshots/GIFs.
**👤 Human actions — AFTER build:** provide WhatsApp screenshots (welcome, wallet worth, token check, swap done); proofread the README.
**Acceptance criteria:** a fresh clone runs locally following the README only (agent tests this in a clean directory).

---

### ISSUE-20 — Demo video and submission
**Labels:** P0, human-action-before, human-action-after · **Milestone:** M9
**Agent tasks:** write a 3-minute demo script + shot list (below), prepare demo data (wallet, tokens), produce the submission text (project description, "How CoinGecko is used", "How Solana is used") for the human to paste, and a final pre-submission checklist (Section 9).
**Demo script outline (≤ 3:00):**
1. 0:00–0:15 Hook: a real person in Ogbomoso who's new to crypto; "scams in WhatsApp groups are everywhere".
2. 0:15–0:45 Voice note in Pidgin → Sabi answers wallet worth in naira (text + voice).
3. 0:45–1:30 Forward a scam token from a group → 🔴 verdict with reasons (show CoinGecko data).
4. 1:30–2:15 "Swap ₦500 of SOL to USDC" → price guard ✅ → Approve in Phantom → "Done ✅" + Solscan.
5. 2:15–2:40 Real tester numbers + quotes; web `/try` for everyone.
6. 2:40–3:00 How it's built (CoinGecko endpoints, Solana, non-custodial) + call to action.
**👤 Human actions — BEFORE build:** charge phone, clean WhatsApp chat, have a tester ready on camera, keep ~₦1,000 SOL for the live swap.
**👤 Human actions — AFTER build:**
1. Record and upload the video (YouTube unlisted/Loom/X) → check the link works when logged out.
2. On Superteam Earn → Long Tail: Consumer Apps → **Submit Now**: paste live link, repo link, video link, and the texts the agent prepared; add team members' X handles.
3. Post the launch thread on X tagging `@coingecko_api` and `@superteam`.
**Acceptance criteria:** submitted before 15 Dec 23:59 UTC (target 14 Dec); every Section 1.3 item present.

---

## 11. Testing strategy
- **Unit tests (Vitest):** verdict rules, price guard, naira formatting, address/seed detection, webhook signature, payload parsing, amount conversion. Use saved fixtures from real API responses.
- **Integration tests (Workers pool):** webhook → queue → consumer with mocked external APIs; actions API lifecycle (create → open → build → submit → confirm/expire).
- **Live smoke scripts:** `npm run smoke:coingecko`, `smoke:helius`, `smoke:jupiter` (quote only), `smoke:speko` — run before each deploy.
- **Brain eval:** `npm run eval:brain` with the prompt set from ISSUE-07; must pass before merging brain changes.
- **Manual WhatsApp checklist** (in `docs/manual-tests.md`): onboarding, wallet worth, token check (3 tokens), voice (3 languages), connect wallet, swap (approve + reject), errors.
- **Money safety:** only real swaps ≤ $1; never automate mainnet transactions in CI.

## 12. Glossary (for the human)
- **Wallet / Phantom:** the app that holds your crypto. Your 12 words = the master key. Never share them.
- **Wallet address:** public "account number". Safe to share.
- **SOL / USDC:** Solana's coin / a digital dollar.
- **Token / mint address:** unique ID of a coin on Solana. Names can be copied; addresses can't.
- **Mint authority:** someone can still create more of the coin (can crash the price).
- **Freeze authority:** someone can freeze your coins so you can't sell.
- **Liquidity / pool:** money available to trade the coin. Low liquidity = hard to sell.
- **Swap:** exchanging one coin for another (via Jupiter).
- **Signing / approving:** you confirm a transaction in Phantom. Nothing moves without it.
- **Mainnet / devnet:** real network / practice network with free fake SOL.
- **RPC (Helius):** your server's door into the Solana blockchain.
- **Webhook:** WhatsApp calling our server whenever a message arrives.

## 13. Reference links (verify details here)
- Hackathon listing: https://superteam.fun/earn/listing/long-tail-consumer-apps-with-coingecko-data
- Builder Kit: https://faint-thicket-5vqq.here.now/
- CoinGecko API docs: https://docs.coingecko.com (index: https://docs.coingecko.com/llms.txt)
- CoinGecko endpoint overview & onchain docs: https://docs.coingecko.com/reference/endpoint-overview
- CoinGecko attribution guide: linked from the hackathon listing / CoinGecko API docs
- Jupiter docs: https://dev.jup.ag (index: https://dev.jup.ag/llms.txt), keys: https://portal.jup.ag
- Helius docs: https://www.helius.dev/docs
- WhatsApp Cloud API: https://developers.facebook.com/docs/whatsapp/cloud-api
- Cloudflare Workers / Queues / D1: https://developers.cloudflare.com/workers/ (llms.txt available)
- Anthropic API (tool use, models): https://docs.claude.com
- Speko docs: https://docs.speko.ai
- Phantom developer docs (deeplinks, provider): https://docs.phantom.com
- Solscan (tx receipts): https://solscan.io
