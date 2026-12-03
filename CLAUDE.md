# Sabi: notes for the coding agent

- **Source of truth:** `SABI_PLAN.md`. Read it before starting work. Work is tracked as GitHub issues
  in `zayn-tech-info/sabi`; issue `#N` is `ISSUE-N` from the plan (stretch `ISSUE-15b` is `#21`).
- **Issue workflow (plan Section 0):** when starting an issue, comment the BEFORE human actions in
  plain, numbered steps (explain any crypto word in one line). When done, comment the AFTER actions.
  Open one PR per issue, linked to it. Don't move on while acceptance criteria fail.
- **Secrets:** never ask the human to paste keys in chat; they add them as environment variables in
  the cloud environment settings and start a new session. Use `npm run secrets:dev` /
  `npm run secrets:prod` to move them into `.dev.vars` / Worker secrets without printing them.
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
  New DB changes = a new file in `migrations/`, then `wrangler d1 migrations apply sabi --remote`.
- **npm quirk:** some installs hit an npm bug (`reading 'edgesOut'`); `--legacy-peer-deps` works.
