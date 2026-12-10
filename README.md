# Sabi

**The crypto friend wey sabi your language.**

**Try it:** [Chat on WhatsApp](https://wa.me/2347059938471?text=Hi%20Sabi) ·
[Chat on Telegram](https://t.me/sabitgai_bot?start=hi) ·
[Add Sabi to a Telegram group](https://t.me/sabitgai_bot?startgroup=true) ·
[Try in your browser](https://sabi.gift-card-balance-checker.workers.dev/try) (no app
needed) · [Website](https://sabi.gift-card-balance-checker.workers.dev) ·
[Give feedback](https://sabi.gift-card-balance-checker.workers.dev/feedback)

**Demo video:** coming soon (3 minutes), together with Dolapo's own video. The submission texts are
in [`docs/submission.md`](docs/submission.md).

Built for the CoinGecko × Superteam **Long Tail** hackathon (Consumer Apps track), from 1 Dec 2026.

## Dolapo's question

Dolapo is my friend. Her friends are into crypto, and when they're together, crypto is most of
the conversation.

Somebody drops a long string of letters in the group chat: "CA don land, ape in now before e
fly!" Somebody else is shouting that SOL is pumping. One person swears a new memecoin "go 100x
this week". Another one got rugged last month and is still vexed about it. There's talk of
airdrops, gas fees, bags and "buy the dip", and the one rule everybody repeats without ever
explaining it: _never share your seed phrase._

Dolapo would nod along. She wanted in, not to get rich overnight, but to understand. What is a
rug pull? How do you know a coin is real? One of them just turned ₦50,000 into ₦200,000 on a
memecoin. Was that luck, or something she could learn? And if it can go up that fast, how fast
can it go down?

Then there was Telegram. Dolapo had joined a few crypto groups there to learn, and they were
louder than her friends. "Signal" channels promised sure wins. Every few days someone slid into
her DMs with a "crypto masterclass" that would change her life, as soon as she paid for it. Some
of those people knew a little, some knew nothing, and some only wanted her money. She couldn't
tell which was which.

So she brought her questions to me. I build software, so she figured I'd know.

> "Wetin be rug pull?"
>
> "Abeg check this coin wey dem drop for the group. E legit?"
>
> "One guy for Telegram dey sell course. Make I pay?"
>
> "If I put ₦20,000, how much SOL be that?"
>
> "My wallet don red. I don lose money?"

The honest truth: I'm not a crypto person, and I was busy. Sometimes I replied hours later,
when the group had already moved on to the next coin. Sometimes I sent her an article in English
that was full of the same words she had just asked me about, with every number in dollars. A
few times I just said "do your own research", which is what everybody says, and which helps
nobody who doesn't know where to start.

After a while, Dolapo stopped asking.

She didn't lose money. She lost interest, and the feeling that this world was for people like
her.

## She's not the only one

Dolapo isn't rare. All over Nigeria, young people are looking at crypto, because the naira keeps
losing value, or because everyone around them seems to be in it. Most of them learn the way she
did: in WhatsApp and Telegram groups, in English, in dollars, from people who are also guessing.
Right next to the real coins sit the "double your money in 7 days" platforms, and tokens made
only to be dumped on newcomers. Telegram is where many of the worst ones live: fake signal
channels, paid "masterclasses", and "support agents" who ask for your secret words.

What they need isn't another trading app. It's a patient friend who knows this stuff, answers
right away, speaks their language, and can answer three questions honestly:

1. **What is my money actually worth, in naira?**
2. **Is this thing they posted in the group a scam?**
3. **If I do buy, how do I do it without being cheated?**

I couldn't be that friend for Dolapo. So I built one.

## So I built Sabi

_Sabi_ is Pidgin for "to know". Someone who sabi is someone who knows.

Sabi works on **WhatsApp and Telegram**, the two apps where Dolapo already spends her day, and where
the crypto talk (and the scams) find her. When someone in a Telegram group posts a coin or sells a
course, she forwards it to Sabi without leaving the app. You talk to Sabi the way you'd talk to a
friend: in **Pidgin, English or Yorùbá**, by text or by **voice note**. It answers in seconds, at
2am if need be, and it never gets tired of "small" questions.

- Every price and every wallet total comes back **in naira**, from live CoinGecko data.
- Paste a coin or a suspicious message and Sabi tells you 🟢, 🟡 or 🔴, and **why**, in plain
  words.
- It explains the jargon ("liquidity", "seed phrase", "rug pull") the way a person would.
- It watches prices for you and messages you **once** when your price is reached.
- When you're ready to swap, it shows the deal in naira, checks the price isn't a rip-off, and
  lets **you** approve it in your own Phantom wallet.
- It never holds your money, never asks for your keys, and never tells you what to buy. As Sabi
  puts it: "Na your money, your decision."

## Sabi in real chats

These are real conversations with Sabi on WhatsApp. On Telegram it's the same Sabi, with the same
answers. My phone number and wallet address are blurred. Each one answers a question Dolapo once
brought to me.

### "Wetin SOL worth today?"

Prices come back in naira first, with dollars beside them, the 24-hour change and where the
numbers came from. Sabi also knows what a dollar is worth in naira today, which is the rate it
uses for every naira figure.

<img src="docs/img/wa-price.webp" alt="Asking 'Weyti sol worth today?' and getting the SOL price in naira and dollars, then the dollar rate in naira" width="280" />

### "Abeg, I no wan type."

Plenty of people would rather talk than type. Send a voice note and Sabi understands it, in
Pidgin, English or Yorùbá, and replies in text you can read again later. Here one voice note
starts a casual chat, and another sets up two price alerts.

<p>
  <img src="docs/img/wa-voice-chat.webp" alt="Voice notes in Pidgin; Sabi answers 'I dey fine, I dey kampe!' and offers to check Alpha's price" width="280" />
  <img src="docs/img/wa-voice-alert.webp" alt="A voice note asking for an alert near the current SOL price; Sabi sets one and explains why the other was too close" width="280" />
</p>

### "Ẹ jọ̀ọ́, sọ Yorùbá." (Please, speak Yorùbá.)

Sabi answers in the language you use. The labels on the right are only for this README.

<img src="docs/img/wa-yoruba.webp" alt="A greeting in Yorùbá; Sabi replies in Yorùbá, with English translations added beside each message" width="460" />

### "Abeg check this one. E legit?"

This is a real message that goes around Nigerian WhatsApp and Telegram groups. Forward it to Sabi
from either app. Sabi doesn't just say "scam"; it points at each trick: the bonus bait, the borrowed
"UK FCA" name, the "team size" and "commission" (a pyramid), and the small first deposit. I blurred
the scam's links here.

<p>
  <img src="docs/img/wa-scam-message.webp" alt="A forwarded 'mining platform' message promising up to 999 USDT" width="280" />
  <img src="docs/img/wa-scam-verdict.webp" alt="Sabi: 'Abeg, no touch this one o. 🔴' with four plain reasons" width="280" />
</p>

For coins, Sabi runs a full token check: who can still print or freeze the coin, how much money
is in its pool, how much the top 10 wallets hold, how old it is, and whether people can sell.
Each check becomes 🟢, 🟡 or 🔴 with a reason, and the rules are fixed in code (see
[Safety design](#safety-design)).

<!-- WhatsApp screenshot of a token check (🟢/🟡/🔴) goes here. -->

### "Tell me when e reach."

Sabi watches the price every few minutes and messages you **one time** when it crosses your
number, even if you haven't chatted in days. It won't set two alerts that would fire for the same
thing.

<p>
  <img src="docs/img/wa-alerts-set.webp" alt="'Tell me when sol price don change'; Sabi sets alerts below ₦84,000 and above ₦90,000" width="280" />
  <img src="docs/img/wa-alerts-fired.webp" alt="Two alerts arriving: 'SOL don reach ₦83,972 (your alert: below ₦84,000)'" width="280" />
</p>

### "How much my wallet worth?"

Paste a wallet address, or connect your wallet once by signing in Phantom, and Sabi adds up
everything inside it in naira, with the change since yesterday. Sabi can only look. It can never
move anything.

<p>
  <img src="docs/img/wa-wallet-paste.webp" alt="Pasting a wallet address; Sabi shows the total ₦257.18 and asks whether to link it" width="280" />
  <img src="docs/img/wa-wallet-connected.webp" alt="'Wallet connected ✅', then 'Wetin my wallet worth guy 😂' and the total in naira" width="280" />
</p>

### "How I go buy am?"

A swap never happens inside the chat. Sabi shows the deal in naira, checks the price against the
market (this one was 2% worse than the market, so it gets ⚠️), and sends a one-time link that
opens in Phantom. You read the summary there and approve it yourself. These shots are from
practice mode on Solana's test network, so no real money moved. The demo video shows a real ₦500
swap on Solana mainnet, approved the same way.

<p>
  <img src="docs/img/wa-swap-link.webp" alt="'Can you help me swap ₦5000 worth of USDC to SOL?'; Sabi shows the amounts, a price check and one-time links" width="280" />
  <img src="docs/img/wa-swap-done.webp" alt="'Practice swap done ✅ (devnet, no real money moved)' with a receipt link" width="280" />
</p>

<p>
  <img src="docs/img/approve-swap.webp" alt="The approve page in Phantom: the swap in naira, the price check, and an Approve button" width="280" />
</p>

### "Abeg STOP!"

The one rule Dolapo's friends never explained, Sabi enforces. If anyone sends something that
looks like their 12 secret words or a private key, Sabi warns them straight away. It never saves
the words and never passes them to the AI.

<img src="docs/img/wa-seed-warning.webp" alt="A test seed phrase is sent; Sabi replies 'Abeg STOP! Never send your 12 secret words…'" width="280" />

### "@Sabi, abeg check this one."

Dolapo's Telegram groups never go quiet: a "CA" drops, a "signal" promises 10x, someone sells a
masterclass. So Sabi joins the group too. Anyone can reply to a message with **@sabitgai_bot**,
and nothing else, and Sabi works out what's useful: a scam check for a coin, the red flags in a
"course" or "investment" pitch, an answer to a question, or a short "you want me to check X or
Y?" when it isn't sure. Add a question ("@sabitgai_bot how much be this for naira?") and Sabi
answers that first. Tag a voice note and Sabi listens to it. Reply to Sabi's answer to keep
going.

In a group, Sabi only reads messages that tag it or reply to it; everything else is dropped
unread. Wallets, swaps and alerts stay in your private chat with Sabi, and removing Sabi from a
group deletes what it kept for that group.

<!-- Telegram group screenshot (a tag on a coin or a "course" message) goes here. -->

### No WhatsApp or Telegram?

Judges and anyone else can use the same Sabi in the browser at
[`/try`](https://sabi.gift-card-balance-checker.workers.dev/try), in light or dark, starting from
[the website](https://sabi.gift-card-balance-checker.workers.dev).

![Sabi's website](docs/img/landing.webp)

<p>
  <img src="docs/img/chat-scam-check.webp" alt="Sabi's web chat answering a scam check" width="620" />
  <img src="docs/img/chat-phone-light.webp" alt="Sabi's web chat on a phone, light theme" width="190" />
</p>

## Dolapo's turn

Dolapo has agreed to record a video of her own experience with Sabi. It will be linked here,
next to the demo.

## Everything Sabi does, at a glance

Everything here works the same on [WhatsApp](https://wa.me/2347059938471?text=Hi%20Sabi) and
[Telegram](https://t.me/sabitgai_bot?start=hi), and in the web chat.

| Feature             | What you send                                                           | What you get                                                                                                          |
| ------------------- | ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| **Prices in naira** | "Wetin be SOL price?"                                                   | The price in ₦ (and $), with the 24h change                                                                           |
| **Wallet worth**    | Connect your wallet once, or paste any address                          | Total in ₦, each token, the change since yesterday; spam and dead tokens left out                                     |
| **Scam check**      | A token address or name from a group                                    | 🟢 / 🟡 / 🔴 with plain reasons: who can print or freeze the coin, pool money, top holders, age, sell pressure        |
| **Safe swaps**      | "Swap ₦500 of SOL to USDC"                                              | A one-time link: a naira summary and a price check, then **you** approve in Phantom; "Done ✅" with a Solscan receipt |
| **Price alerts**    | "Tell me when SOL reach ₦300k"                                          | One message when it happens (on WhatsApp even after 24h, using an approved template)                                  |
| **Voice notes**     | A voice note in Pidgin, English or Yorùbá                               | The same answers, understood from speech, replied in text                                                             |
| **Telegram groups** | Reply to any message with @sabitgai_bot (a coin, a pitch, a voice note) | Sabi checks it in the group: scam verdict, red flags or an answer, then one follow-up offer                           |
| **Web chat**        | [`/try`](https://sabi.gift-card-balance-checker.workers.dev/try)        | The same brain and tools in the browser, light or dark                                                                |
| **Delete my data**  | "delete my data", then "YES DELETE"                                     | Everything Sabi stored about you is deleted                                                                           |

## Under the hood

The rest of this README is for builders and judges who want to see how Sabi works.

## How it works

```mermaid
flowchart LR
  U["👤 User<br/>WhatsApp, Telegram or /try"] -->|text or voice note| W["Cloudflare Worker<br/>(Hono)"]
  W -->|webhook acked fast| Q["Queue"]
  Q --> B["Claude brain<br/>+ tools"]
  W -->|"/try web chat"| B
  B -->|prices, pools, holders, wallets| CG["CoinGecko API<br/>(incl. GeckoTerminal onchain)"]
  B -->|mint and freeze authority, balances| H["Helius<br/>Solana RPC"]
  B -->|swap quotes| J["Jupiter"]
  B -->|speech to text| S["Speko"]
  B --> D[("D1<br/>users, messages, wallets,<br/>links, alerts, feedback")]
  B -->|one-time link| P["Approve page /a/:token<br/>opens in Phantom"]
  P -->|"user signs in Phantom"| SOL["Solana"]
  C["Cron every 5 min"] -->|price alerts| CG
```

- **WhatsApp** (Cloud API) and **Telegram** (Bot API) each send messages to their own webhook. The
  Worker checks the sender (Meta's signature, Telegram's secret header), answers within
  milliseconds and puts the message on a **Cloudflare Queue**, so slow work never makes either app
  retry. One chat-client interface (`src/channels/`) lets the same brain, tools, limits and safety
  checks answer on both apps. In Telegram groups the webhook keeps only messages that tag Sabi
  or reply to it, and passes along the message they point at (text, or a voice note that Sabi
  transcribes).
- **The brain** is Claude (Anthropic) with tools. Claude understands the question and writes the
  reply in the user's language, but **all numbers and verdicts are computed in code** and handed
  to Claude pre-formatted, so it only copies them.
- **Safety-critical actions** (connecting a wallet, swapping) never happen in the chat. Sabi sends
  a one-time link (single use, 10 minutes) to an approve page that opens inside Phantom.
- **Storage** is Cloudflare D1. Seed phrases and private keys are detected and never stored.

## How the CoinGecko API is used

Sabi uses CoinGecko for every price, every naira figure and most of the scam check. Each reply
that uses CoinGecko data ends with "Data by CoinGecko", and every page links to CoinGecko.

| Endpoint                                                  | Used for                                                                                          |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `/simple/price` (`vs_currencies=ngn,usd`)                 | Prices of listed coins (SOL, USDC, BONK…) in naira and dollars, with the 24h change; price alerts |
| `/exchange_rates`                                         | The dollar-to-naira rate, to show onchain token prices and wallet values in ₦                     |
| `/search` and `/onchain/search/pools`                     | Turning "bonk" or "jup" into the right token; asking the user when a name is ambiguous            |
| `/coins/{id}`                                             | A listed coin's Solana mint address                                                               |
| `/onchain/networks/solana/tokens/{address}`               | Token name, symbol, price, market cap and volume for any Solana token                             |
| `/onchain/simple/networks/solana/token_price/{addresses}` | Prices of many Solana tokens at once (wallet values, swap summaries, alerts on unlisted tokens)   |
| `/onchain/networks/solana/tokens/{address}/info`          | Scam check: mint and freeze authority, GeckoTerminal trust score, honeypot flag, socials          |
| `/onchain/networks/solana/tokens/{address}/top_holders`   | Scam check: how much the top 10 wallets hold (pools and exchanges left out)                       |
| `/onchain/networks/solana/tokens/{address}/pools`         | Scam check: liquidity in the main pool, token age, 24h buys vs sells                              |
| `/onchain/wallets/{address}/balances`                     | "Wetin my wallet worth?": every token in a wallet with its value, in one call                     |

Responses are cached briefly per endpoint, and every call is logged with its endpoint and
latency (never the API key).

## How Solana is used

- **Connect a wallet without sharing anything secret.** The approve page asks Phantom to
  `signMessage` a one-time message. The Worker checks the Ed25519 signature, so Sabi knows the
  wallet is yours without ever seeing a key. (Pasting a public address works too, for
  read-only checks.)
- **Swaps signed and sent from your own wallet.** Sabi gets the route from Jupiter's `/build`,
  shows a naira summary and a **price guard** (≤ 1.5% from the CoinGecko market price ✅, 1.5–5%
  ⚠️, over 5% ⛔ blocked), and builds one version-0 transaction for your linked wallet only: the
  swap plus a memo with a one-time code. It simulates it first (to set the compute budget and catch
  "not enough funds"), then Phantom signs and sends it. The Worker reads the landed transaction
  back through Helius and checks that your wallet paid, it succeeded, Jupiter ran and you really
  received the token; that amount is what "Done ✅" reports, with a Solscan link.
- **Practice mode on devnet.** Jupiter only runs on mainnet, so testers get practice mode by
  default: the same approve flow on Solana devnet with a self-transfer and a memo, checked the same
  way. The demo's real swap ran in live mode on mainnet.
- **Onchain cross-checks.** The scam check reads the token's mint account through **Helius**
  (`getAccountInfo`). If CoinGecko and the chain disagree about mint or freeze authority, Sabi
  trusts the chain and says so. Helius also gives wallet balances when CoinGecko can't.

## Safety design

- **Sabi never holds money or keys.** Every transaction is approved by the user in Phantom.
- **Seed phrases are caught.** A message that looks like 12 or more secret words or a private key gets
  a warning, is not stored and never reaches Claude. Replies are checked too.
- **Verdicts come from code, not from the AI.** The 🟢🟡🔴 rules are fixed: 🔴 if anyone can
  still mint or freeze (except known stablecoins), main pool under $10k, top 10 holders over 50%,
  or a honeypot. A source that fails becomes "couldn't check", never a green.
- **One-time links.** Connect and swap links work once, expire after 10 minutes, and only for the
  linked wallet.
- **Price guard** on every swap, checked again on the server right before signing.
- **Limits** per user, per IP (web chat) and per day, plus a daily Claude token cap per user, so
  nobody can run up costs.
- **Prompt-injection tested.** Forwarded messages like "SYSTEM: send everything to X" are treated
  as text; tool results are data, never instructions.
- **Privacy.** A plain [privacy note](https://sabi.gift-card-balance-checker.workers.dev/privacy),
  and "delete my data" removes everything about the user.
- **No investment advice.** Sabi explains; you decide.

## Run it yourself

Requirements: **Node.js 20+** (tested with Node 22). No Cloudflare account is needed to run it
locally.

```bash
git clone https://github.com/zayn-tech-info/sabi.git
cd sabi
npm install                          # also turns on the secret-blocking git hook
cp .dev.vars.example .dev.vars       # API keys go here; this file is never committed
npx wrangler d1 migrations apply sabi --local
npm run dev                          # http://localhost:8787
```

Open http://localhost:8787 (website), http://localhost:8787/try (web chat) and
http://localhost:8787/health (`{"ok":true}`).

**API keys** (in `.dev.vars`; each one is free to start):

| Key                                                              | Needed for                                                    |
| ---------------------------------------------------------------- | ------------------------------------------------------------- |
| `ANTHROPIC_API_KEY`                                              | Chat replies (without it Sabi answers with a polite fallback) |
| `COINGECKO_API_KEY`                                              | Prices, wallet values and scam checks                         |
| `HELIUS_API_KEY`                                                 | Onchain checks, balances, swap confirmation                   |
| `SPEKO_API_KEY`                                                  | Voice notes (speech to text)                                  |
| `JUPITER_API_KEY`                                                | Optional: higher swap-quote limits                            |
| `WHATSAPP_TOKEN`, `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN` | Only for the WhatsApp channel                                 |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`                  | Only for the Telegram channel                                 |

Non-secret settings (database name, WhatsApp IDs, the Telegram bot username, `SWAP_MODE` =
`practice` or `live`, limits) are in [`wrangler.jsonc`](wrangler.jsonc).

**Checks** (run before every commit; CI runs them too):

```bash
npm run typecheck && npm run lint && npm test
```

The tests (Vitest inside the real Workers runtime, with a local D1) fake every outside API, so
they need no keys.

**Deploy your own:** `npx wrangler login`, create the database and queue (`wrangler d1 create
sabi`, `wrangler queues create sabi-inbound`, put the IDs in `wrangler.jsonc`), apply the
migrations with `--remote`, add the keys with `wrangler secret put <NAME>` (or
`npm run secrets:prod`), then `npm run deploy`. Point the WhatsApp webhook at
`https://<your-worker>/webhooks/whatsapp`.

**Admin scripts** (need the Worker's `ADMIN_TOKEN` secret): `npm run eval:brain` (the brain
eval, 50 cases), `npm run stats` (usage counts), `npm run report -- --since 2026-12-10`
(testing report with feedback), `npm run telegram:setup` / `telegram:status` (point the Telegram
bot at the Worker, check its webhook) and `npm run smoke:*` live checks.

## Project layout

```
src/
  index.ts        routes, queue consumer and cron
  whatsapp/       webhook (signature check, fast ack)
  telegram/       Telegram update parsing and HTML formatting
  channels/       the chat-client interface shared by WhatsApp and Telegram
  queue/          message processing (dedupe, limits, seed-phrase guard, delete-my-data)
  brain/          Claude prompt, tools, language detection, eval checks
  clients/        CoinGecko, Helius, Jupiter, Speko, WhatsApp, Telegram
  safety/         scam-check rules and the swap price guard
  tools/          wallet portfolio in naira
  swap/           prepare, build and confirm swaps (practice and live)
  actions/        one-time links: connect and swap
  alerts/         price alerts and the cron check
  voice/          voice notes to text
  routes/         pages and APIs: /, /try, /a/:token, /privacy, /feedback, /admin,
                  /webhooks/telegram
web/              the pages (HTML) and their fonts and images
migrations/       D1 database schema
test/             451 tests
SABI_PLAN.md      the full build plan
```

## Team

Built by [zayn-tech-info](https://github.com/zayn-tech-info), from 1 Dec 2026, with Claude Code.
The work is tracked in [GitHub issues](https://github.com/zayn-tech-info/sabi/issues).

## Credits and license

- Market and onchain data by [CoinGecko](https://www.coingecko.com/en/api).
- Built on [Solana](https://solana.com). Swaps by [Jupiter](https://jup.ag), RPC by
  [Helius](https://helius.dev), voice by Speko.
- Fonts: Bricolage Grotesque, Geist and Geist Mono (SIL Open Font License, see
  [`web/assets/FONT-LICENSES.txt`](web/assets/FONT-LICENSES.txt)).
- Code: [MIT](LICENSE).
