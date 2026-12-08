// Usage numbers for the demo and README (GET /admin/stats, `npm run stats`). Counts only: no
// phone numbers, wallet addresses or message text ever leave the database here.

const DAY_MS = 86_400_000;

export interface Stats {
  at: string;
  users: {
    total: number;
    whatsapp: number;
    telegram: number;
    telegramGroups: number;
    web: number;
    active24h: number;
    active7d: number;
  };
  messages: {
    in: { total: number; last24h: number; voice: number };
    out: { total: number; last24h: number };
    voiceShare: number;
  };
  /** How often each brain tool ran (check_token, get_price…). */
  tools: Record<string, number>;
  /** Brain turns by outcome (answered, fallback, refusal, capped) and channel. */
  turns: Record<string, Record<string, number>>;
  wallets: { total: number; verified: number; pasted: number };
  swaps: Record<string, Record<string, number>>;
  safety: {
    secretWarnings: number;
    answerFailed: number;
    deliveryFailed: number;
    rateLimitNotices: number;
  };
  tokensToday: { day: string; input: number; output: number; calls: number; users: number };
  alerts: { active: number; fired: number; byTemplate: number };
}

type Row = Record<string, unknown>;
const n = (v: unknown): number => (typeof v === "number" ? v : Number(v) || 0);

export async function collectStats(db: D1Database, now = Date.now()): Promise<Stats> {
  const day = new Date(now).toISOString().slice(0, 10);
  const since24h = now - DAY_MS;
  const since7d = now - 7 * DAY_MS;
  const [users, messages, tools, turns, events, wallets, swaps, tokens, alerts] =
    await db.batch<Row>([
      db
        .prepare(
          `SELECT COUNT(*) AS total, SUM(wa_id IS NOT NULL) AS whatsapp, SUM(tg_id IS NOT NULL AND is_group = 0) AS telegram,
                SUM(is_group = 1) AS groups,
                SUM(wa_id IS NULL AND tg_id IS NULL) AS web,
                SUM(last_seen_at >= ?1) AS active24h, SUM(last_seen_at >= ?2) AS active7d
         FROM users`,
        )
        .bind(since24h, since7d),
      db
        .prepare(
          `SELECT direction, COUNT(*) AS total, SUM(created_at >= ?1) AS last24h,
                SUM(kind = 'audio') AS voice
         FROM messages GROUP BY direction`,
        )
        .bind(since24h),
      // WhatsApp turns log their tools in reply_sent (also before brain_turn existed); web turns
      // only have brain_turn.
      db.prepare(
        `SELECT t.value AS tool, COUNT(*) AS n
       FROM events e, json_each(json_extract(e.props_json, '$.tools')) t
       WHERE e.name = 'reply_sent'
          OR (e.name = 'brain_turn' AND json_extract(e.props_json, '$.channel') = 'web')
       GROUP BY t.value`,
      ),
      db.prepare(
        `SELECT json_extract(props_json, '$.outcome') AS outcome,
              json_extract(props_json, '$.channel') AS channel, COUNT(*) AS n
       FROM events WHERE name = 'brain_turn' GROUP BY 1, 2`,
      ),
      db.prepare(
        `SELECT name, COUNT(*) AS n FROM events
       WHERE name IN ('secret_warning_sent', 'answer_failed', 'wa_delivery_failed',
                      'rate_limit_notice')
          OR (name = 'message_in' AND json_extract(props_json, '$.channel') = 'web'
              AND json_extract(props_json, '$.secretWarning') = 1)
       GROUP BY name`,
      ),
      db.prepare("SELECT COUNT(*) AS total, SUM(verified = 1) AS verified FROM wallets"),
      db.prepare(
        `SELECT COALESCE(json_extract(payload_json, '$.mode'), 'unknown') AS mode, status,
              COUNT(*) AS n
       FROM actions WHERE kind = 'swap' GROUP BY 1, 2`,
      ),
      db
        .prepare(
          `SELECT COALESCE(SUM(input_tokens), 0) AS input, COALESCE(SUM(output_tokens), 0) AS output,
                COALESCE(SUM(calls), 0) AS calls, COUNT(*) AS users
         FROM usage_daily WHERE day = ?`,
        )
        .bind(day),
      db.prepare(
        `SELECT SUM(active = 1) AS active, SUM(last_triggered_at IS NOT NULL) AS fired,
              SUM(sent_via = 'template') AS byTemplate
       FROM alerts`,
      ),
    ]);

  const u = users!.results[0] ?? {};
  const byDir = new Map(messages!.results.map((r) => [r.direction, r]));
  const msgIn = byDir.get("in") ?? {};
  const msgOut = byDir.get("out") ?? {};
  const ev = new Map(events!.results.map((r) => [r.name, n(r.n)]));
  const w = wallets!.results[0] ?? {};
  const t = tokens!.results[0] ?? {};
  const al = alerts!.results[0] ?? {};

  return {
    at: new Date(now).toISOString(),
    users: {
      total: n(u.total),
      whatsapp: n(u.whatsapp),
      telegram: n(u.telegram),
      /** Telegram groups Sabi is in (counted in total, not as people). */
      telegramGroups: n(u.groups),
      web: n(u.web),
      active24h: n(u.active24h),
      active7d: n(u.active7d),
    },
    messages: {
      in: { total: n(msgIn.total), last24h: n(msgIn.last24h), voice: n(msgIn.voice) },
      out: { total: n(msgOut.total), last24h: n(msgOut.last24h) },
      voiceShare: n(msgIn.total) ? Math.round((n(msgIn.voice) / n(msgIn.total)) * 1000) / 1000 : 0,
    },
    tools: Object.fromEntries(tools!.results.map((r) => [String(r.tool), n(r.n)])),
    turns: nest(turns!.results, "outcome", "channel"),
    wallets: {
      total: n(w.total),
      verified: n(w.verified),
      pasted: n(w.total) - n(w.verified),
    },
    swaps: nest(swaps!.results, "mode", "status"),
    safety: {
      // WhatsApp warnings are their own event; web ones are flagged on message_in.
      secretWarnings: (ev.get("secret_warning_sent") ?? 0) + (ev.get("message_in") ?? 0),
      answerFailed: ev.get("answer_failed") ?? 0,
      deliveryFailed: ev.get("wa_delivery_failed") ?? 0,
      rateLimitNotices: ev.get("rate_limit_notice") ?? 0,
    },
    tokensToday: {
      day,
      input: n(t.input),
      output: n(t.output),
      calls: n(t.calls),
      users: n(t.users),
    },
    alerts: { active: n(al.active), fired: n(al.fired), byTemplate: n(al.byTemplate) },
  };
}

/** Rows like {outcome, channel, n} → {answered: {whatsapp: 3, web: 1}}. */
function nest(rows: Row[], outer: string, inner: string): Record<string, Record<string, number>> {
  const out: Record<string, Record<string, number>> = {};
  for (const r of rows) {
    const a = String(r[outer] ?? "unknown");
    const b = String(r[inner] ?? "unknown");
    out[a] = { ...out[a], [b]: n(r.n) };
  }
  return out;
}

/** Numbers for one period, e.g. the testing round: `GET /admin/stats?since=2026-12-10`. */
export interface PeriodStats {
  since: string;
  users: {
    new: number;
    newWhatsapp: number;
    newTelegram: number;
    newTelegramGroups: number;
    newWeb: number;
    active: number;
  };
  messages: { in: number; out: number; voice: number; voiceShare: number };
  tools: Record<string, number>;
  wallets: number;
  swaps: Record<string, Record<string, number>>;
  alerts: { created: number; fired: number };
  feedback: { count: number; avgRating: number; newToCrypto: number; quotesAllowed: number };
}

export async function collectPeriod(db: D1Database, since: number): Promise<PeriodStats> {
  const [users, messages, tools, wallets, swaps, alerts, feedback] = await db.batch<Row>([
    db
      .prepare(
        `SELECT SUM(created_at >= ?1) AS new, SUM(created_at >= ?1 AND wa_id IS NOT NULL) AS wa,
                SUM(created_at >= ?1 AND tg_id IS NOT NULL AND is_group = 0) AS tg,
                SUM(created_at >= ?1 AND is_group = 1) AS groups,
                SUM(created_at >= ?1 AND wa_id IS NULL AND tg_id IS NULL) AS web,
                SUM(last_seen_at >= ?1) AS active
         FROM users`,
      )
      .bind(since),
    db
      .prepare(
        `SELECT direction, COUNT(*) AS total, SUM(kind = 'audio') AS voice
         FROM messages WHERE created_at >= ? GROUP BY direction`,
      )
      .bind(since),
    db
      .prepare(
        `SELECT t.value AS tool, COUNT(*) AS n
         FROM events e, json_each(json_extract(e.props_json, '$.tools')) t
         WHERE e.created_at >= ?1
           AND (e.name = 'reply_sent'
                OR (e.name = 'brain_turn' AND json_extract(e.props_json, '$.channel') = 'web'))
         GROUP BY t.value`,
      )
      .bind(since),
    db.prepare("SELECT COUNT(*) AS n FROM wallets WHERE created_at >= ?").bind(since),
    db
      .prepare(
        `SELECT COALESCE(json_extract(payload_json, '$.mode'), 'unknown') AS mode, status,
                COUNT(*) AS n
         FROM actions WHERE kind = 'swap' AND created_at >= ? GROUP BY 1, 2`,
      )
      .bind(since),
    db
      .prepare(
        `SELECT SUM(created_at >= ?1) AS created, SUM(last_triggered_at >= ?1) AS fired FROM alerts`,
      )
      .bind(since),
    db
      .prepare(
        `SELECT COUNT(*) AS count, AVG(rating) AS avg, SUM(new_to_crypto = 1) AS newbies,
                SUM(quote_ok = 1) AS quotes
         FROM feedback WHERE created_at >= ?`,
      )
      .bind(since),
  ]);
  const u = users!.results[0] ?? {};
  const byDir = new Map(messages!.results.map((r) => [r.direction, r]));
  const msgIn = byDir.get("in") ?? {};
  const msgOut = byDir.get("out") ?? {};
  const al = alerts!.results[0] ?? {};
  const fb = feedback!.results[0] ?? {};
  return {
    since: new Date(since).toISOString(),
    users: {
      new: n(u.new),
      newWhatsapp: n(u.wa),
      newTelegram: n(u.tg),
      newTelegramGroups: n(u.groups),
      newWeb: n(u.web),
      active: n(u.active),
    },
    messages: {
      in: n(msgIn.total),
      out: n(msgOut.total),
      voice: n(msgIn.voice),
      voiceShare: n(msgIn.total) ? Math.round((n(msgIn.voice) / n(msgIn.total)) * 1000) / 1000 : 0,
    },
    tools: Object.fromEntries(tools!.results.map((r) => [String(r.tool), n(r.n)])),
    wallets: n(wallets!.results[0]?.n),
    swaps: nest(swaps!.results, "mode", "status"),
    alerts: { created: n(al.created), fired: n(al.fired) },
    feedback: {
      count: n(fb.count),
      avgRating: Math.round(n(fb.avg) * 10) / 10,
      newToCrypto: n(fb.newbies),
      quotesAllowed: n(fb.quotes),
    },
  };
}

/** "2026-12-10" → start of that day (UTC) in ms; null when it isn't a real date. */
export function parseSince(value: string | undefined): number | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const ms = Date.parse(`${value}T00:00:00Z`);
  return Number.isNaN(ms) ? null : ms;
}
