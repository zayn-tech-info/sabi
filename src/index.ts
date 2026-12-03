import { Hono } from "hono";

// The Sabi Worker. Routes, the queue consumer and cron handlers are added issue by issue.
const app = new Hono<{ Bindings: Env }>();

// Simple "is the server alive?" check.
app.get("/health", (c) => c.json({ ok: true }));

export default app;
