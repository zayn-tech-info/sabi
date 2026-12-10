# Sabi: submission kit

Everything needed to finish the CoinGecko × Superteam **Long Tail** hackathon entry (Consumer Apps
track). Deadline: **15 Dec 2026, 23:59 UTC**. Target: submit on **14 Dec**.

- Listing: https://superteam.fun/earn/listing/long-tail-consumer-apps-with-coingecko-data
- Live app: https://sabi.gift-card-balance-checker.workers.dev
- Web chat (no WhatsApp needed): https://sabi.gift-card-balance-checker.workers.dev/try
- WhatsApp: https://wa.me/2347059938471?text=Hi%20Sabi
- Telegram: https://t.me/sabitgai_bot?start=hi
- Add Sabi to a Telegram group: https://t.me/sabitgai_bot?startgroup=true
- Repo: https://github.com/zayn-tech-info/sabi

## Where things stand (10 Dec 2026)

- **Built and live:**
  - WhatsApp, Telegram (private chats and groups) and the `/try` web chat;
  - prices in naira;
  - scam checks;
  - wallet worth;
  - swaps;
  - price alerts;
  - voice notes in Pidgin, English and Yorùbá;
  - privacy and "delete my data";
  - the feedback page.
- **The real swap is done:** two live ₦500 swaps confirmed on mainnet on 10 Dec. Phantom signed and
  sent them, and Sabi checked what landed.
- **Swaps are back in practice mode** (devnet, no real money) so judges and testers can't move real
  money by accident. For a live demo again: `CLOUDFLARE_API_TOKEN=proxy-injected npx wrangler deploy
--var SWAP_MODE:live`.
- **The demo video is recorded.**
- **Still to do:**
  1. upload the video;
  2. add the link to the README and below;
  3. submit.

## Steps to submit

1. **Get ready for the real swap**
   - In Phantom: Settings → Developer Settings → turn **Testnet Mode off**.
   - Put about **₦2,000 of SOL** in the wallet. That covers ₦500 for the swap and about ₦850 that Sabi
     always keeps for network fees (0.01 SOL), with some spare.
   - Clean up the WhatsApp chat with Sabi, or start the recording from a fresh part of the chat.
2. **Record the demo video** (3 minutes at most). Follow the script below.
   - Screen-record the phone, and add your voice or captions.
   - If you don't want your wallet's short address ("8n87…E7VQ") on screen, blur it while editing.
3. **Do the real swap on camera:** send "Swap ₦500 of SOL to USDC", open the link, check the summary, and
   approve in Phantom. Wait for "Done ✅" and open the Solscan receipt.
   - If the page shows an error, **nothing moved**. Open a new Claude Code session and say "the live swap
     failed at <time>". It can read the Worker logs (`swap_message_changed`, `swap_submitted`,
     `jupiter_call`).
4. **Upload the videos:** the demo video, plus Dolapo's video if it's separate.
   - Use YouTube (Unlisted), Loom or X.
   - **Open each link in a private or incognito window** to check it plays when logged out.
5. **Put Sabi back in practice mode.** Ask a new Claude Code session to "switch Sabi back to practice mode
   and add the video links to the README". It runs a normal deploy and edits the README's "Demo video"
   line, near the top.
6. **Submit on Superteam Earn**
   - Open the listing above and click **Submit Now**.
   - Paste the live link, the repo link, the video link and the texts in "Texts to paste" below.
   - Add the team's X handles.
   - Submit before 14 Dec, at 15 Dec 23:59 UTC at the latest.
7. **Post on X** with the draft below, tagging `@coingecko_api` and `@superteam`.

**Optional, if there's time:**

- **Token-check screenshot.** Paste the BONK address `DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263` to
  Sabi and screenshot the 🟢/🟡/🔴 answer. Send it to a new session: "add this token-check screenshot to
  the README slot; blur the phone number, wallet address and the ZanePay name/logo".
- **Tester feedback.** If testers filled in `/feedback`, ask a new session to "run the testing report"
  (`npm run report -- --since 2026-12-07`) and add a quote or two to the video or the README.

## Demo video script (3:00 at most)

| Time      | What's on screen                                                                                                                                | What you say (or captions)                                                                                                                                                                   |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0:00–0:20 | You, or a clip of Dolapo                                                                                                                        | "This is Dolapo. Her friends talk about crypto all day: 'ape in', '100x', 'I got rugged'. She wanted to understand, asked me, and I was too busy. She gave up. So I built her a friend."     |
| 0:20–0:45 | WhatsApp: a **voice note in Pidgin**, "Wetin my wallet worth?", then Sabi's answer in naira                                                     | "Sabi lives on WhatsApp. Talk to it in Pidgin, English or Yorùbá, by voice or text. Every number is in naira, from CoinGecko."                                                               |
| 0:45–1:20 | Forward the "mining platform" **scam message**, and Sabi says 🔴 with reasons. Then paste a token address and show the verdict with its reasons | "Somebody drops a coin or a 'double your money' link in the group. Sabi checks it: who can print or freeze the coin, the money in its pool, the top holders. Green, yellow or red, and why." |
| 1:20–2:10 | **"Swap ₦500 of SOL to USDC"** → the naira summary and price check → the link opens in Phantom → **Approve** → "Done ✅" → the Solscan receipt  | "When you're ready to buy, Sabi shows the deal in naira and checks the price isn't a rip-off. Then you approve in your own Phantom wallet. Sabi never holds your money or your keys."        |
| 2:10–2:30 | A **price alert** firing ("SOL don reach ₦…"), plus a quick Yorùbá reply                                                                        | "Tell Sabi a price, and it messages you once when it's reached."                                                                                                                             |
| 2:30–2:45 | The `/try` web chat on a laptop                                                                                                                 | "No WhatsApp? Judges can try the same Sabi in the browser."                                                                                                                                  |
| 2:45–3:00 | The README or the website                                                                                                                       | "Built on Solana with CoinGecko data, Helius and Jupiter. Sabi: the crypto friend wey sabi your language."                                                                                   |

**Tips:**

- Set the price alert a few minutes before recording, close to the current price, so it fires during
  the shoot. Or reuse a screen recording of an alert that already fired.
- Keep "Data by CoinGecko" visible in the replies.
- Practice once before the real swap: in live mode every approved swap uses real money.

## Texts to paste

### Project name

Sabi

### One-liner

The crypto friend wey sabi your language: a WhatsApp and Telegram assistant (also in Telegram
groups) that helps Nigerians new to crypto see their wallet in naira, spot scams before they buy,
and swap safely, in Pidgin, English or Yorùbá, by text or voice note.

### Description

My friend Dolapo wanted to understand crypto. Her friends talk about it all the time ("ape in", "100x",
"I got rugged"), but everything she found was in English, in dollars, and full of words nobody
explained. She asked me, I was too busy to answer well, and she gave up. Many Nigerians are in the same
place: they learn crypto in WhatsApp groups, right next to scams.

Sabi is the friend she needed. It lives on WhatsApp and Telegram, and there's also a web chat for
anyone without either. You send a text or a voice note in Pidgin, English or Yorùbá, and Sabi:

- tells you any coin's price, and your whole Solana wallet's value, **in naira**;
- checks a token or a forwarded "investment" message and gives 🟢/🟡/🔴 with plain reasons (mint and
  freeze authority, pool liquidity, top holders, age, sell pressure);
- watches prices and messages you once when your naira target is reached;
- prepares swaps with a naira summary and a price check against the market, which **you** approve in
  your own Phantom wallet.

Sabi never holds money or keys. It catches seed phrases before they're stored, and the verdicts and
numbers come from code, not from the AI's guesses.

### How the CoinGecko API is used

CoinGecko powers every price, every naira figure and most of the scam check. Every reply that uses it
ends with "Data by CoinGecko".

- `/simple/price` (ngn, usd): coin prices in naira and dollars with the 24h change; price alerts.
- `/exchange_rates`: the dollar-to-naira rate for onchain tokens and wallet totals.
- `/search` and `/onchain/search/pools`: turning "bonk" or "jup" into the right token, and asking when a
  name is ambiguous.
- `/coins/{id}`: a listed coin's Solana mint address.
- `/onchain/networks/solana/tokens/{address}`: name, price, market cap and volume for any Solana token.
- `/onchain/simple/networks/solana/token_price/{addresses}`: batch prices for wallets, swaps and alerts.
- `/onchain/networks/solana/tokens/{address}/info`: scam check (mint and freeze authority, GeckoTerminal
  trust score, honeypot flag).
- `.../tokens/{address}/top_holders`: scam check (top 10 holder share).
- `.../tokens/{address}/pools`: scam check (liquidity, token age, 24h buys vs sells).
- `/onchain/wallets/{address}/balances`: "Wetin my wallet worth?" in one call.

### How Solana is used

- **Connect a wallet safely:** the user signs a one-time message in Phantom (`signMessage`). The server
  verifies the Ed25519 signature, so no key is ever shared.
- **Swaps the user signs and sends:** Jupiter `/build` routes, a server-side price guard against the
  CoinGecko price (✅ up to 1.5%, ⚠️ 1.5–5%, ⛔ over 5%), and one-time approve links that open in
  Phantom. Sabi builds a version-0 transaction for the linked wallet only, simulates it, and Phantom
  signs and sends it. Sabi then reads the landed transaction and checks the wallet paid, Jupiter ran
  and the token arrived, and reports the real amount with a Solscan receipt. A real ₦500 swap on
  mainnet is in the demo.
- **Onchain checks with Helius:** the token's mint account (`getAccountInfo`) is cross-checked against
  CoinGecko's mint and freeze authority data; also wallet balances and transaction confirmation.
- **Practice mode on devnet (the default for testers):** the full approve flow with free test SOL. Sabi
  reads the landed transaction back to verify it.

### Links

- Live app: https://sabi.gift-card-balance-checker.workers.dev
- Try in browser: https://sabi.gift-card-balance-checker.workers.dev/try
- WhatsApp: https://wa.me/2347059938471?text=Hi%20Sabi
- Telegram: https://t.me/sabitgai_bot?start=hi
- Repo: https://github.com/zayn-tech-info/sabi
- Demo video: (add after upload)

## X post draft

```text
My friend Dolapo wanted to understand crypto. Her group chat was all "ape in", "100x", "I got rugged", and nobody explained anything. I was too busy to help, so she gave up.

So I built Sabi 🇳🇬: a WhatsApp & Telegram friend that speaks Pidgin, English & Yorùbá.

✅ Wallet worth in naira
🔴 Scam checks before you buy
🔔 Price alerts
🔄 Safe swaps you approve in Phantom

Data by @coingecko_api, built on Solana for @superteam's Long Tail hackathon.

Try it: https://sabi.gift-card-balance-checker.workers.dev
Demo: <video link>
```
