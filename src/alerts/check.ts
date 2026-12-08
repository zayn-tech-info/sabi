// The price-alert check, run by a Cron Trigger every 5 minutes (wrangler.jsonc "triggers").
// One batched CoinGecko call per kind of token, then every alert that crossed its target is
// claimed (switched off) BEFORE it is sent, so it fires exactly once even if two runs overlap.
import { coinGeckoFromEnv, type CoinGeckoClient } from "../clients/coingecko";
import type { ChatClient } from "../channels/types";
import { TelegramClient, telegramConfigFromEnv } from "../clients/telegram";
import { WhatsAppClient, whatsAppConfigFromEnv } from "../clients/whatsapp";
import { trackEvent } from "../lib/events";
import { log } from "../lib/logger";
import { hasCrossed, type AlertDirection } from "./crossing";
import { sendAlert, type SentVia } from "./notify";

/** Enough for the demo; checked oldest first. */
const MAX_ALERTS_PER_RUN = 500;

export interface CheckResult {
  checked: number;
  fired: number;
  expired: number;
  via: Partial<Record<SentVia, number>>;
}

export async function checkAlerts(
  env: Env,
  deps: {
    cg?: CoinGeckoClient;
    client?: WhatsAppClient;
    telegram?: ChatClient;
    now?: number;
  } = {},
): Promise<CheckResult> {
  const now = deps.now ?? Date.now();
  const result: CheckResult = { checked: 0, fired: 0, expired: 0, via: {} };

  const expired = await env.DB.prepare(
    "UPDATE alerts SET active = 0 WHERE active = 1 AND expires_at IS NOT NULL AND expires_at <= ?",
  )
    .bind(now)
    .run();
  result.expired = expired.meta.changes ?? 0;

  const { results: alerts } = await env.DB.prepare(
    `SELECT id, user_id, token_ref, symbol, token_name, direction, target_ngn FROM alerts
     WHERE active = 1 ORDER BY created_at LIMIT ?`,
  )
    .bind(MAX_ALERTS_PER_RUN)
    .all<{
      id: string;
      user_id: string;
      token_ref: string;
      symbol: string | null;
      token_name: string | null;
      direction: AlertDirection;
      target_ngn: number;
    }>();
  result.checked = alerts.length;
  // Nothing to watch: no CoinGecko call at all.
  if (!alerts.length) return result;

  const prices = await pricesNgn(
    deps.cg ?? coinGeckoFromEnv(env),
    alerts.map((a) => a.token_ref),
  );
  let client = deps.client;
  const getClient = () => (client ??= new WhatsAppClient(whatsAppConfigFromEnv(env)));
  let telegram = deps.telegram;
  const getTelegram = () => (telegram ??= new TelegramClient(telegramConfigFromEnv(env)));

  for (const a of alerts) {
    const price = prices.get(a.token_ref);
    if (price === undefined || !hasCrossed(a.direction, a.target_ngn, price)) continue;
    // Claim first: only the run that switches it off sends it.
    const claimed = await env.DB.prepare(
      "UPDATE alerts SET active = 0, last_triggered_at = ? WHERE id = ? AND active = 1 RETURNING id",
    )
      .bind(now, a.id)
      .first<{ id: string }>();
    if (!claimed) continue;

    const symbol = a.symbol || a.token_name || "your coin";
    let via: SentVia;
    try {
      via = await sendAlert(
        env,
        {
          userId: a.user_id,
          symbol,
          direction: a.direction,
          targetNgn: a.target_ngn,
          priceNgn: price,
        },
        getClient,
        now,
        getTelegram,
      );
    } catch (err) {
      log.error("alert_send_error", { error: err instanceof Error ? err.name : "unknown" });
      via = "failed";
    }
    await env.DB.prepare("UPDATE alerts SET sent_via = ? WHERE id = ?")
      .bind(via, a.id)
      .run()
      .catch(() => {});
    result.fired++;
    result.via[via] = (result.via[via] ?? 0) + 1;
    log.info("alert_fired", { via, symbol, direction: a.direction });
    await trackEvent(env.DB, "alert_fired", {
      userId: a.user_id,
      props: { via, symbol, direction: a.direction },
    });
  }
  if (result.fired || result.expired) log.info("alerts_checked", { ...result });
  return result;
}

/**
 * Naira prices for "cg:<id>" and "sol:<mint>" refs: one /simple/price call for listed coins, and
 * onchain prices (100 per call) × the naira rate for other tokens. A failed group is skipped this
 * run (its alerts are checked again in 5 minutes).
 */
export async function pricesNgn(cg: CoinGeckoClient, refs: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const ids = [...new Set(refs.filter((r) => r.startsWith("cg:")).map((r) => r.slice(3)))];
  const mints = [...new Set(refs.filter((r) => r.startsWith("sol:")).map((r) => r.slice(4)))];

  if (ids.length) {
    try {
      const res = await cg.getSimplePrices(ids, ["ngn"]);
      for (const id of ids) {
        const p = res.data[id]?.ngn?.price;
        if (p) out.set(`cg:${id}`, p);
      }
    } catch (err) {
      log.warn("alert_prices_failed", {
        kind: "coins",
        error: err instanceof Error ? err.name : "unknown",
      });
    }
  }
  if (mints.length) {
    try {
      const [rate, res] = await Promise.all([cg.getNgnRate(), cg.getOnchainPrices(mints)]);
      for (const mint of mints) {
        const usd = res.data[mint]?.priceUsd;
        if (usd) out.set(`sol:${mint}`, usd * rate.data);
      }
    } catch (err) {
      log.warn("alert_prices_failed", {
        kind: "tokens",
        error: err instanceof Error ? err.name : "unknown",
      });
    }
  }
  return out;
}
