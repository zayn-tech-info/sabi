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
- **Live URL:** https://sabi.gift-card-balance-checker.workers.dev (D1 `sabi`, queue `sabi-inbound`).
  Messages that fail all retries wait in the dead-letter queue `sabi-inbound-dlq` (no consumer yet).
  New DB changes = a new file in `migrations/`, then `wrangler d1 migrations apply sabi --remote`.
- **Live checks with Worker-only keys** (e.g. Helius, whose key goes in the URL so the proxy can't add
  it): `GET /admin/smoke/*`, locked by the `ADMIN_TOKEN` secret (header `x-sabi-admin-token`; 404 if
  unset). A new session can rotate it without printing it: generate a random value into a scratchpad file
  (umask 077), `wrangler secret put ADMIN_TOKEN < file`, then `ADMIN_TOKEN="$(cat file)" npm run smoke:helius`.
- **Claude brain** (`src/brain/`): main model `claude-sonnet-5-5`, language detection and eval judge
  `claude-haiku-5-5` (plan Section 5.1). `ANTHROPIC_API_KEY` lives only in Cloudflare, so the eval runs
  through the Worker: `ADMIN_TOKEN=... npm run eval:brain` (`POST /admin/brain`, ~21 cases, costs cents).
  It must pass before merging brain or prompt changes.
- **WhatsApp:** Graph API `v27.0` (newest working on 2026-12-03). Webhook `/webhooks/whatsapp`;
  the `WHATSAPP_VERIFY_TOKEN` value is never posted on GitHub (public repo).
- **npm quirk:** some installs hit an npm bug (`reading 'edgesOut'`); `--legacy-peer-deps` works.
