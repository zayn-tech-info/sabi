# Sabi: notes for the coding agent

- **Source of truth:** `SABI_PLAN.md`. Read it before starting work. Work is tracked as GitHub issues
  in `zayn-tech-info/sabi`; issue `#N` is `ISSUE-N` from the plan (stretch `ISSUE-15b` is `#21`).
- **Issue workflow (plan Section 0):** when starting an issue, comment the BEFORE human actions in
  plain, numbered steps (explain any crypto word in one line). When done, comment the AFTER actions.
  Open one PR per issue, linked to it. Don't move on while acceptance criteria fail.
- **Secrets:** never ask the human to paste keys in chat. Keys only the Worker uses (e.g.
  `WHATSAPP_TOKEN`, `WHATSAPP_APP_SECRET`) go straight into Cloudflare: dashboard → Workers & Pages →
  sabi → Settings → Variables and Secrets → Type Secret. Check with `wrangler secret list` (names only).
  Keys the agent must call from this session use `request_credential` (proxy-injected) or env vars
  (`npm run secrets:dev` / `secrets:prod` move env vars without printing them). Declare Worker secrets
  in `src/env.d.ts`. Non-secret IDs go in `wrangler.jsonc` vars.
- **Verify live API docs** before coding against CoinGecko, Jupiter, Helius, Speko, WhatsApp,
  Phantom (plan Section 13). The `coingecko` skill and the `coingecko` / `coingecko-docs` MCP
  servers (`.mcp.json`) help with CoinGecko.
- **Checks before every commit:** `npm run typecheck && npm run lint && npm test`.
- **Stack:** Cloudflare Workers + Hono, D1, Queues, TypeScript strict, Vitest in the Workers runtime
  (`@cloudflare/vitest-plugin`). Run `npx wrangler types` after editing `wrangler.jsonc`.
- **Wrangler in the cloud env:** the Cloudflare token is a network secret the proxy injects for
  `api.cloudflare.com`, so run wrangler as `CLOUDFLARE_API_TOKEN=proxy-injected npx wrangler ...`.
  Don't use Workers static `assets`: their upload uses its own key that the proxy overwrites (401).
  Pages in `web/*.html` are imported as text (wrangler `rules`) and served by Hono routes instead.
- **Live URL:** https://sabi.zayn.codes (Workers custom domain in `wrangler.jsonc` `routes`; D1 `sabi`, queue
  `sabi-inbound`). The old https://sabi.gift-card-balance-checker.workers.dev still answers: pages there 301
  to the new address, while `/webhooks/*`, `/admin/*`, `/api/*` and `/health` stay (Meta's WhatsApp callback
  still uses the old URL; move it in the Meta App Dashboard if ever needed).
  Messages that fail all retries wait in the dead-letter queue `sabi-inbound-dlq` (no consumer yet).
  New DB changes = a new file in `migrations/`, then `wrangler d1 migrations apply sabi --remote`.
- **Live checks with Worker-only keys** (e.g. Helius, whose key goes in the URL so the proxy can't add
  it): `GET /admin/smoke/*`, locked by the `ADMIN_TOKEN` secret (header `x-sabi-admin-token`; 404 if
  unset). A new session can rotate it without printing it: generate a random value into a scratchpad file
  (umask 077), `wrangler secret put ADMIN_TOKEN < file`, then `ADMIN_TOKEN="$(cat file)" npm run smoke:helius`.
- **Claude brain** (`src/brain/`): main model `claude-sonnet-5-5`, language detection and eval judge
  `claude-haiku-5-5` (plan Section 5.1). `ANTHROPIC_API_KEY` lives only in Cloudflare, so the eval runs
  through the Worker: `ADMIN_TOKEN=... npm run eval:brain` (`POST /admin/brain`, 50 cases, costs cents).
  It must pass before merging brain or prompt changes.
- **WhatsApp:** Graph API `v27.0` (newest working on 2026-12-03). Webhook `/webhooks/whatsapp`;
  the `WHATSAPP_VERIFY_TOKEN` value is never posted on GitHub (public repo).
- **npm quirk:** some installs hit an npm bug (`reading 'edgesOut'`); `--legacy-peer-deps` works.

- **Telegram** (#46–#48, groups #52): Bot API, private chats and groups. Webhook `/webhooks/telegram`, locked by the
  `TELEGRAM_WEBHOOK_SECRET` secret (header `X-Telegram-Bot-Api-Secret-Token`; 404 if unset). The bot
  token `TELEGRAM_BOT_TOKEN` is a Worker-only secret (it goes in the URL path). After it is set, run
  `ADMIN_TOKEN=... npm run telegram:setup` once (calls `setWebhook`); `npm run telegram:status` shows
  the webhook. Users are keyed by `users.tg_id`; Telegram message ids are stored as
  `tg:<chat>:<message>` in `messages.wa_message_id`, and `InboundJob.waId` holds the chat id.
  `TELEGRAM_BOT_USERNAME` (wrangler var, no "@") turns on the t.me buttons on `/` and `/try`.
  Never log chat ids. Sabi replies in text only (voice notes in, text out) on every channel.
  Groups: Group Privacy is off (`setMySettings`, done by `telegram:setup`) so "@bot" on a reply to
  someone else reaches Sabi; `src/telegram/parse.ts` drops every group message not addressed to the
  bot before any DB write. A group is one `users` row (`is_group = 1`, negative `tg_id`); stored
  texts are "Name: …". Personal tools (wallet, swaps, alerts) are off in groups. Removing the bot
  deletes the group row.

## Current status (handoff, 10 Dec 2026)

- **All build issues are done.** Open: #16 (user testing), #18 (fixes from testing), #19 (README:
  only a token-check screenshot slot is left), #20 (demo video and submission). Closed as not
  planned: #21 (stretch features).
- **The submission kit is in `docs/submission.md`:** the steps, the demo script, the texts to paste and
  an X post draft. Follow it.
- **Swaps are in practice mode** (devnet) since 10 Dec, after the real ₦500 swaps for the demo (the
  project is submitted).
  Live swaps use Jupiter `/build` → a v0 transaction Sabi compiles (`compileV0Message`), simulated
  on mainnet; Phantom signs and sends it, and `/submit` checks the landed transaction
  (`checkLanded`: fee payer, memo code, Jupiter ran, amount received). For live again, deploy with
  `--var SWAP_MODE:live`.
- **WhatsApp stopped receiving on 9 Dec 17:07 UTC** (Meta sent no webhooks; config and health were
  fine); it works again since 10 Dec, after the re-subscribe below. `GET /admin/smoke/whatsapp` shows number status, health, subscribed apps, webhook hosts
  and the app's webhook fields; `POST /admin/whatsapp/subscribe` re-subscribes the app (done 10 Dec).
- **When the human sends the video links:** replace the "Demo video: coming soon" line near the top of
  `README.md`, and fill the "Demo video" link in `docs/submission.md`.
- **Screenshots for the README** (`docs/img/wa-*.webp`). Edit them in the scratchpad with PIL before
  committing:
  - Blur the phone number in quoted replies, every wallet address (full and short) and Solscan links
    (they show the wallet).
  - Blur one-time link tokens and scam links.
  - Paint over the header name "ZanePay"/"@_sabi_001", write "Sabi", and blur the logo.
  - Add English callouts beside Yorùbá text.
  - Strip metadata and save as WebP.
