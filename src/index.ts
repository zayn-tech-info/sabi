import { Hono } from "hono";
import landingPage from "../web/index.html";
import { handleQueueBatch } from "./queue/consumer";
import { actionsApi, servePage } from "./routes/actions";
import { admin } from "./routes/admin";
import { whatsapp } from "./routes/whatsapp";

// The Sabi Worker: web pages, API routes, the WhatsApp webhook and the queue consumer.
export const app = new Hono<{ Bindings: Env }>();

// Landing page (placeholder until ISSUE-17).
app.get("/", (c) => c.html(landingPage));

// Simple "is the server alive?" check.
app.get("/health", (c) => c.json({ ok: true }));

// WhatsApp webhook: verification (GET) and incoming messages (POST).
app.route("/webhooks/whatsapp", whatsapp);

// One-time links: the approve page (opens inside Phantom) and its API.
app.get("/a/:token", servePage);
app.route("/api/actions", actionsApi);

// Admin-only live checks (locked by the ADMIN_TOKEN secret; 404 when it is not set).
app.route("/admin", admin);

export default {
  fetch: app.fetch,
  queue: (batch, env) => handleQueueBatch(batch, env),
} satisfies ExportedHandler<Env>;
