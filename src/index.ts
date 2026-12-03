import { Hono } from "hono";
import landingPage from "../web/index.html";

// The Sabi Worker: web pages, API routes, and (from ISSUE-03) the WhatsApp webhook and queue consumer.
export const app = new Hono<{ Bindings: Env }>();

// Landing page (placeholder until ISSUE-17).
app.get("/", (c) => c.html(landingPage));

// Simple "is the server alive?" check.
app.get("/health", (c) => c.json({ ok: true }));

// Queue consumer. ISSUE-03 replaces this stub with real WhatsApp message processing.
// For now it just confirms ("acks") each message so nothing piles up. It logs only a count, never content.
export async function queue(batch: MessageBatch<unknown>): Promise<void> {
  for (const message of batch.messages) message.ack();
  console.log(JSON.stringify({ event: "queue_batch", count: batch.messages.length }));
}

export default {
  fetch: app.fetch,
  queue,
} satisfies ExportedHandler<Env>;
