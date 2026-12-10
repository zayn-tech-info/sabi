import type { SendOptions } from "../channels/types";
import { requireSecrets } from "../lib/config";

// WhatsApp Cloud API client (Meta Graph API). Docs: https://developers.facebook.com/docs/whatsapp/cloud-api
// Never log the token or phone numbers. Errors carry only status, Meta's error code and a short message.

export interface WhatsAppConfig {
  token: string;
  phoneNumberId: string;
  graphVersion: string;
  /** Request timeout in ms (default 10s). */
  timeoutMs?: number;
}

/** Biggest incoming file Sabi downloads (a few minutes of voice note is well under 1 MB). */
export const MAX_MEDIA_BYTES = 10_000_000;

export interface TemplateInfo {
  id: string;
  name: string;
  status: string;
  category: string;
  language: string;
}

export class WhatsAppError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: number,
  ) {
    super(message);
    this.name = "WhatsAppError";
  }

  /** True when trying again later might work (rate limits, Meta outages, timeouts). */
  get retryable(): boolean {
    return this.status === 0 || this.status === 429 || this.status >= 500;
  }

  /**
   * Error 131047 "Re-engagement message": the user's last message is more than 24 hours old, so
   * only an approved template can be sent. Trying again won't help.
   */
  get outsideWindow(): boolean {
    return this.code === 131047;
  }

  /** 132001: the template doesn't exist in that language or isn't approved (yet). */
  get templateNotReady(): boolean {
    return this.code === 132001;
  }
}

export function whatsAppConfigFromEnv(env: Env): WhatsAppConfig {
  const { WHATSAPP_TOKEN } = requireSecrets(env, ["WHATSAPP_TOKEN"]);
  return {
    token: WHATSAPP_TOKEN,
    phoneNumberId: env.WHATSAPP_PHONE_NUMBER_ID,
    graphVersion: env.WHATSAPP_GRAPH_VERSION,
  };
}

export class WhatsAppClient {
  constructor(private readonly cfg: WhatsAppConfig) {}

  private get base(): string {
    return `https://graph.facebook.com/${this.cfg.graphVersion}`;
  }

  /** Sends a plain text message. Returns the new WhatsApp message id. */
  /** `opts.replyTo` (a wamid) makes it a reply to that message; topics don't exist on WhatsApp. */
  async sendText(to: string, body: string, opts: SendOptions = {}): Promise<string> {
    const res = await this.postMessage({
      to,
      type: "text",
      text: { body, preview_url: false },
      ...(opts.replyTo ? { context: { message_id: opts.replyTo } } : {}),
    });
    return res.messages?.[0]?.id ?? "";
  }

  /** Marks an incoming message as read (blue ticks) and shows "typing…" while Sabi works. */
  async markRead(messageId: string, opts: SendOptions & { typing?: boolean } = {}): Promise<void> {
    const showTyping = opts.typing !== false;
    await this.graph(`/${this.cfg.phoneNumberId}/messages`, {
      method: "POST",
      json: {
        messaging_product: "whatsapp",
        status: "read",
        message_id: messageId,
        ...(showTyping ? { typing_indicator: { type: "text" } } : {}),
      },
    });
  }

  /** Uploads audio (e.g. a voice note from Speko) and returns its media id. */
  async uploadMedia(
    data: ArrayBuffer | Uint8Array,
    mimeType: string,
    filename = "audio",
  ): Promise<string> {
    const form = new FormData();
    form.append("messaging_product", "whatsapp");
    form.append("type", mimeType);
    form.append("file", new Blob([data], { type: mimeType }), filename);
    const res = await this.graph<{ id?: string }>(`/${this.cfg.phoneNumberId}/media`, {
      method: "POST",
      body: form,
    });
    if (!res.id) throw new WhatsAppError("Upload returned no media id", 502);
    return res.id;
  }

  /** Sends an uploaded audio file. ogg/opus audio shows up as a voice note. */
  async sendAudio(to: string, mediaId: string): Promise<string> {
    const res = await this.postMessage({ to, type: "audio", audio: { id: mediaId } });
    return res.messages?.[0]?.id ?? "";
  }

  /**
   * Downloads incoming media (e.g. a voice note). Two steps: get a short-lived URL (valid 5 minutes),
   * then fetch it. Refuses files over `maxBytes`. If the URL has already expired (404), gets a new one.
   */
  async downloadMedia(
    mediaId: string,
    maxBytes = MAX_MEDIA_BYTES,
  ): Promise<{ data: ArrayBuffer; mimeType: string }> {
    for (let attempt = 0; ; attempt++) {
      const meta = await this.graph<{ url?: string; mime_type?: string; file_size?: number }>(
        `/${mediaId}`,
        { method: "GET" },
      );
      if (!meta.url) throw new WhatsAppError("Media has no download URL", 404);
      if ((meta.file_size ?? 0) > maxBytes) throw new WhatsAppError("Media is too large", 413);
      const res = await this.fetchWithTimeout(meta.url, {
        headers: { Authorization: `Bearer ${this.cfg.token}` },
      });
      if (res.status === 404 && attempt === 0) continue;
      if (!res.ok) throw new WhatsAppError(`Media download failed`, res.status);
      const data = await res.arrayBuffer();
      if (data.byteLength > maxBytes) throw new WhatsAppError("Media is too large", 413);
      return { data, mimeType: meta.mime_type ?? "application/octet-stream" };
    }
  }

  /**
   * Sends a pre-approved template (needed to message someone outside the 24-hour window,
   * e.g. price alerts). `params` fill {{1}}, {{2}}, … in the template body.
   */
  async sendTemplate(
    to: string,
    name: string,
    languageCode: string,
    params: string[] = [],
  ): Promise<string> {
    const res = await this.postMessage({
      to,
      type: "template",
      template: {
        name,
        language: { code: languageCode },
        ...(params.length
          ? {
              components: [
                { type: "body", parameters: params.map((text) => ({ type: "text", text })) },
              ],
            }
          : {}),
      },
    });
    return res.messages?.[0]?.id ?? "";
  }

  /** The business number's public details (the number shown to users and the approved name). */
  async phoneInfo(): Promise<{ display_phone_number?: string; verified_name?: string }> {
    return this.graph(`/${this.cfg.phoneNumberId}?fields=display_phone_number,verified_name`, {
      method: "GET",
    });
  }

  /**
   * Why messages might not reach Sabi: the number's and the business account's status fields
   * (each asked for on its own, so one field Meta doesn't know can't hide the others) and which
   * apps the business account sends its webhooks to. Read-only.
   */
  async diagnose(wabaId: string): Promise<Record<string, unknown>> {
    const field = async (id: string, name: string): Promise<unknown> => {
      try {
        const res = await this.graph<Record<string, unknown>>(`/${id}?fields=${name}`, {
          method: "GET",
        });
        return res[name] ?? null;
      } catch (err) {
        return { error: err instanceof Error ? err.message.slice(0, 200) : "error" };
      }
    };
    const phoneFields = [
      "status",
      "name_status",
      "quality_rating",
      "messaging_limit_tier",
      "account_mode",
      "platform_type",
      "code_verification_status",
      "is_official_business_account",
      "health_status",
    ];
    const wabaFields = ["account_review_status", "health_status", "business_verification_status"];
    const phone = Object.fromEntries(
      await Promise.all(
        phoneFields.map(async (f) => [f, await field(this.cfg.phoneNumberId, f)] as const),
      ),
    );
    const waba = Object.fromEntries(
      await Promise.all(wabaFields.map(async (f) => [f, await field(wabaId, f)] as const)),
    );
    let subscribedApps: unknown;
    try {
      const res = await this.graph<{
        data?: {
          whatsapp_business_api_data?: { name?: string };
          override_callback_uri?: string;
        }[];
      }>(`/${wabaId}/subscribed_apps`, { method: "GET" });
      subscribedApps = (res.data ?? []).map((a) => ({
        name: a.whatsapp_business_api_data?.name ?? "app",
        overrideHost: hostOf(a.override_callback_uri),
      }));
    } catch (err) {
      subscribedApps = { error: err instanceof Error ? err.message.slice(0, 200) : "error" };
    }
    // Where Meta sends this number's webhooks: the app's URL and any override (host only).
    const hooks = await field(this.cfg.phoneNumberId, "webhook_configuration");
    const webhookHosts =
      hooks && typeof hooks === "object" && !("error" in hooks)
        ? Object.fromEntries(
            Object.entries(hooks as Record<string, unknown>).map(([k, v]) => [k, hostOf(v)]),
          )
        : hooks;
    return {
      phone: withoutIds(phone),
      waba: withoutIds(waba),
      subscribedApps,
      webhookHosts,
      // Kept for the caller (it holds the app's id), not for display.
      rawHealth: phone.health_status,
    };
  }

  /**
   * The app's own webhook subscriptions (which objects, which fields, active or not, and the
   * callback host). Needs an app token (app id + app secret), which never leaves the Worker.
   */
  async appSubscriptions(appId: string, appSecret: string): Promise<unknown> {
    if (!/^\d{5,25}$/.test(appId)) return { error: "no app id" };
    const res = await this.fetchWithTimeout(`${this.base}/${appId}/subscriptions`, {
      method: "GET",
      headers: { Authorization: `Bearer ${appId}|${appSecret}` },
    });
    const body = (await res.json().catch(() => null)) as {
      data?: {
        object?: string;
        active?: boolean;
        callback_url?: string;
        fields?: { name?: string }[];
      }[];
      error?: { message?: string; code?: number };
    } | null;
    if (!res.ok || !body?.data) {
      return { error: (body?.error?.message ?? `HTTP ${res.status}`).slice(0, 200) };
    }
    return body.data.map((d) => ({
      object: d.object ?? null,
      active: d.active ?? null,
      callbackHost: hostOf(d.callback_url),
      fields: (d.fields ?? []).map((f) => f.name ?? "?"),
    }));
  }

  /** Points the business account's webhooks (messages, statuses) at this app again. */
  async subscribeApp(wabaId: string): Promise<boolean> {
    const res = await this.graph<{ success?: boolean }>(`/${wabaId}/subscribed_apps`, {
      method: "POST",
    });
    return res.success === true;
  }

  /** The account's message templates (name, status, category, language). Meta has no name filter. */
  async listTemplates(wabaId: string): Promise<TemplateInfo[]> {
    const out: TemplateInfo[] = [];
    let path: string | null =
      `/${wabaId}/message_templates?fields=name,status,category,language,id&limit=100`;
    // A few pages at most: Sabi only has a handful of templates.
    for (let page = 0; path && page < 5; page++) {
      const res: {
        data?: TemplateInfo[];
        paging?: { cursors?: { after?: string }; next?: string };
      } = await this.graph(path, { method: "GET" });
      out.push(...(res.data ?? []));
      const after = res.paging?.next ? res.paging.cursors?.after : undefined;
      path = after
        ? `/${wabaId}/message_templates?fields=name,status,category,language,id&limit=100&after=${encodeURIComponent(after)}`
        : null;
    }
    return out;
  }

  /** Submits a template for Meta's review. Returns its id, status and (maybe changed) category. */
  async createTemplate(
    wabaId: string,
    template: Record<string, unknown>,
  ): Promise<{ id?: string; status?: string; category?: string }> {
    return this.graph(`/${wabaId}/message_templates`, { method: "POST", json: template });
  }

  private postMessage(payload: Record<string, unknown>) {
    return this.graph<{ messages?: { id: string }[] }>(`/${this.cfg.phoneNumberId}/messages`, {
      method: "POST",
      json: { messaging_product: "whatsapp", recipient_type: "individual", ...payload },
    });
  }

  private async graph<T = unknown>(
    path: string,
    opts: { method: "GET" | "POST"; json?: unknown; body?: FormData },
  ): Promise<T> {
    const headers: Record<string, string> = { Authorization: `Bearer ${this.cfg.token}` };
    let body: BodyInit | undefined = opts.body;
    if (opts.json !== undefined) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(opts.json);
    }
    const res = await this.fetchWithTimeout(this.base + path, {
      method: opts.method,
      headers,
      body,
    });
    const data = (await res.json().catch(() => ({}))) as {
      error?: { message?: string; code?: number };
    };
    if (!res.ok) {
      throw new WhatsAppError(
        data.error?.message ?? `Graph API error`,
        res.status,
        data.error?.code,
      );
    }
    return data as T;
  }

  private async fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
    try {
      return await fetch(url, {
        ...init,
        signal: AbortSignal.timeout(this.cfg.timeoutMs ?? 10_000),
      });
    } catch (err) {
      // Network failure or timeout: status 0 marks it as retryable.
      throw new WhatsAppError(err instanceof Error ? err.name : "Network error", 0);
    }
  }
}

/** Just the host of a URL (never its path or query), or null. */
function hostOf(v: unknown): string | null {
  if (typeof v !== "string" || !v) return null;
  try {
    return new URL(v).host;
  } catch {
    return "unreadable";
  }
}

/** Drops Meta's numeric ids from a diagnosis before it is shown. */
function withoutIds(o: Record<string, unknown>): Record<string, unknown> {
  return JSON.parse(JSON.stringify(o, (k, v: unknown) => (k === "id" ? undefined : v))) as Record<
    string,
    unknown
  >;
}
