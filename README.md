# Sabi

**The crypto friend that speaks your language.**

Sabi is a WhatsApp assistant for Nigerians who are new to crypto. Send a voice note or text in
Pidgin, English or Yoruba to see your Solana wallet's value in **naira**, check whether a token is
a scam **before** you buy, and swap safely. Every number comes from CoinGecko data, and every
action is signed in your own Phantom wallet. Sabi never holds your money or your keys.

> 🚧 Work in progress for the CoinGecko × Superteam **Long Tail** hackathon (Consumer Apps track).
> Built from 1 Dec 2026. The full plan is in [`SABI_PLAN.md`](SABI_PLAN.md) and the work is tracked in
> [GitHub issues](https://github.com/zayn-tech-info/sabi/issues).

## Quick start (developers)

Requirements: Node.js 20+.

```bash
npm install          # also turns on the secret-blocking git hook
cp .dev.vars.example .dev.vars   # then fill in values (this file is never committed)
npm run dev          # local Worker at http://localhost:8787 (try /health)
```

Checks:

```bash
npm run typecheck && npm run lint && npm test
```

## Secrets

API keys are **never** committed. They live in environment variables (see
[`.env.example`](.env.example)). `npm run secrets:dev` writes them to `.dev.vars` for local
development, and `npm run secrets:prod` uploads them as Cloudflare Worker secrets. A gitleaks
pre-commit hook and a CI scan block anything that looks like a key.

## Data

Market data by [CoinGecko](https://www.coingecko.com/en/api).

## License

[MIT](LICENSE)
