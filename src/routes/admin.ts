// Admin-only routes for live checks that need keys only the Worker has (e.g. Helius, whose key goes in
// the URL). Locked by the ADMIN_TOKEN secret (header x-sabi-admin-token). Without ADMIN_TOKEN set, the
// routes don't exist (404). Responses never contain keys: only check results and public chain data.
import { Hono } from "hono";
import { HeliusError, heliusFromEnv } from "../clients/helius";
import { log } from "../lib/logger";
import { checkRateLimit } from "../lib/rateLimit";
import { isValidSolanaAddress } from "../lib/solana";

export const admin = new Hono<{ Bindings: Env }>();

// Public addresses used by the smoke checks.
export const SMOKE = {
  usdc: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  bonk: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
  pyusd: "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo", // Token-2022 stablecoin
  wallet: "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM", // big public wallet
  finalizedTx:
    "5TQDoofag27J1edeH6E471Qpy2pj9EaLk9q6W4v3bcH4nZdMSKz764oME6i3x1Cfw4BQhmqQJFq1e5L6hKfvw5io",
};

admin.use("*", async (c, next) => {
  const expected = c.env.ADMIN_TOKEN;
  if (!expected || expected.length < 32) return c.notFound();
  const given = c.req.header("x-sabi-admin-token") ?? "";
  if (!(await safeEqual(given, expected))) {
    log.warn("admin_bad_token");
    return c.text("Unauthorized", 401);
  }
  const rl = await checkRateLimit(c.env.DB, "admin", 30, 60_000);
  if (!rl.allowed) return c.text("Too many requests", 429);
  await next();
});

interface Check {
  name: string;
  ok: boolean;
  detail: string;
}

/** GET /admin/smoke/helius?wallet=<address>&raw=1 — live Helius checks (read-only, no money moves). */
admin.get("/smoke/helius", async (c) => {
  const wallet = c.req.query("wallet")?.trim() || SMOKE.wallet;
  if (!isValidSolanaAddress(wallet))
    return c.json({ error: "wallet is not a Solana address" }, 400);
  const wantRaw = c.req.query("raw") === "1";

  const raw: Record<string, unknown> = {};
  const checks: Check[] = [];
  const mainnet = heliusFromEnv(c.env, "mainnet-beta");
  const devnet = heliusFromEnv(c.env, "devnet");

  async function step(name: string, fn: () => Promise<[boolean, string]>): Promise<void> {
    try {
      const [ok, detail] = await fn();
      checks.push({ name, ok, detail });
    } catch (err) {
      const e =
        err instanceof HeliusError ? `${err.status}/${err.code ?? "-"} ${err.message}` : "error";
      checks.push({ name, ok: false, detail: e });
    }
  }

  // A client that records the raw response, for test fixtures.
  const rec = (name: string) =>
    heliusFromEnv(c.env, "mainnet-beta", { onResponse: (_m, body) => (raw[name] = body) });

  await step("SOL balance", async () => {
    const b = await mainnet.getSolBalance(wallet);
    return [b.lamports >= 0, `${b.sol} SOL`];
  });

  await step("wallet tokens (DAS)", async () => {
    const a = await rec("das_assets").getFungibleAssets(wallet, { limit: 20, maxPages: 1 });
    const top = a.tokens
      .slice(0, 3)
      .map((t) => `${t.amount} ${t.symbol || t.mint.slice(0, 4)}`)
      .join(", ");
    return [
      a.sol.lamports >= 0,
      `${a.sol.sol} SOL + ${a.tokens.length} tokens (first 20 assets): ${top}`,
    ];
  });

  await step("USDC mint authorities", async () => {
    const m = await mainnet.getMintAuthorities(SMOKE.usdc);
    return [
      m.freezeAuthority !== null && m.mintAuthority !== null,
      `mint=${m.mintAuthority ? "ON" : "off"} freeze=${m.freezeAuthority ? "ON" : "off"} (normal for a stablecoin)`,
    ];
  });

  await step("BONK mint authorities", async () => {
    const m = await mainnet.getMintAuthorities(SMOKE.bonk);
    return [
      m.freezeAuthority === null && m.mintAuthority === null,
      `mint=${m.mintAuthority ? "ON" : "off"} freeze=${m.freezeAuthority ? "ON" : "off"}`,
    ];
  });

  await step("Token-2022 extensions", async () => {
    const m = await mainnet.getMintAuthorities(SMOKE.pyusd);
    return [
      m.program === "spl-token-2022" && m.extensions.permanentDelegate !== null,
      `PYUSD: ${m.program}, permanent delegate ${m.extensions.permanentDelegate ? "ON" : "off"}, ` +
        `fee ${m.extensions.transferFeeBps ?? 0} bps`,
    ];
  });

  await step("confirm signature", async () => {
    const s = await mainnet.confirmSignature(SMOKE.finalizedTx, { timeoutMs: 0 });
    return [s.status === "finalized", `status=${s.status} slot=${s.slot}`];
  });

  await step("send (rejects bad tx)", async () => {
    try {
      await mainnet.sendRawTransaction("AQID");
      return [false, "a junk transaction was accepted?!"];
    } catch (err) {
      const ok = err instanceof HeliusError && !err.retryable && err.code === -32602;
      return [ok, ok ? "rejected with -32602 as expected (no money moved)" : String(err)];
    }
  });

  await step("devnet access", async () => {
    const b = await devnet.getSolBalance(wallet);
    return [b.lamports >= 0, `devnet balance ${b.sol} SOL`];
  });

  const ok = checks.every((x) => x.ok);
  log.info("admin_smoke_helius", { ok, failed: checks.filter((x) => !x.ok).map((x) => x.name) });
  return c.json({ ok, checks, ...(wantRaw ? { raw: trimRaw(raw) } : {}) }, ok ? 200 : 500);
});

/** Keeps raw fixtures small. */
function trimRaw(raw: Record<string, unknown>): Record<string, unknown> {
  const das = raw.das_assets as { result?: { items?: unknown[] } } | undefined;
  if (das?.result?.items) das.result.items = das.result.items.slice(0, 6);
  return raw;
}

/** Constant-time comparison (hash first so different lengths don't leak). */
async function safeEqual(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  return crypto.subtle.timingSafeEqual(ha, hb);
}
