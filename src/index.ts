import { Hono } from "hono";
import { checkAlerts } from "./alerts/check";
import { handleQueueBatch } from "./queue/consumer";
import { actionsApi, servePage } from "./routes/actions";
import { admin } from "./routes/admin";
import { serveAsset } from "./routes/assets";
import { feedbackApi, serveFeedbackPage } from "./routes/feedback";
import { chatApi, serveTryPage } from "./routes/chat";
import { serveLanding, servePrivacy } from "./routes/pages";
import { log } from "./lib/logger";
import { whatsapp } from "./routes/whatsapp";
import { telegram } from "./routes/telegram";

// The Sabi Worker: web pages, API routes, the WhatsApp webhook and the queue consumer.
export const app = new Hono<{ Bindings: Env }>();

// Landing page and privacy note.
app.get("/", serveLanding);
app.get("/privacy", servePrivacy);
// Images and fonts for the pages.
app.get("/assets/:name", serveAsset);

// Simple "is the server alive?" check.
app.get("/health", (c) => c.json({ ok: true }));

// WhatsApp webhook: verification (GET) and incoming messages (POST).
app.route("/webhooks/whatsapp", whatsapp);
app.route("/webhooks/telegram", telegram);

// One-time links: the approve page (opens inside Phantom) and its API.
app.get("/a/:token", servePage);
app.route("/api/actions", actionsApi);

// Web chat for people without WhatsApp (judges): the page and its API.
app.get("/try", serveTryPage);
app.route("/api/chat", chatApi());

// Tester feedback (ISSUE-16): the form and its API.
app.get("/feedback", serveFeedbackPage);
app.route("/api/feedback", feedbackApi());

// Admin-only live checks (locked by the ADMIN_TOKEN secret; 404 when it is not set).
app.route("/admin", admin);

// Anything that throws ends here: a short JSON error for the APIs (the pages show a friendly
// message), plain text elsewhere. Never the error details.
app.onError((err, c) => {
  log.error("unhandled_error", { path: new URL(c.req.url).pathname, error: err.name });
  if (c.req.path.startsWith("/api/")) return c.json({ error: "server_error" }, 500);
  return c.text("Something went wrong. Please try again.", 500);
});

export default {
  fetch: app.fetch,
  queue: (batch, env) => handleQueueBatch(batch, env),
  // Cron Trigger (every 5 minutes): price alerts.
  scheduled: (_controller, env, ctx) => {
    ctx.waitUntil(
      checkAlerts(env).catch((err: unknown) =>
        log.error("alerts_check_failed", { error: err instanceof Error ? err.name : "unknown" }),
      ),
    );
  },
} satisfies ExportedHandler<Env>;
