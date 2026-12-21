import { Hono } from "hono";
import { agentsMiddleware } from "hono-agents";

import { evalRoutes } from "./routes/eval";
import { gamesRoutes } from "./routes/games";
import { ttsRoutes } from "./routes/tts";

// The DurableObject class must be a named export of the Worker's main module.
export { RulesAgent } from "./agent";

const app = new Hono<{ Bindings: Env }>();

app.use("/agents/*", async (c, next) => {
  const ip = c.req.header("cf-connecting-ip") ?? "unknown";
  const { success } = await c.env.IP_LIMITER.limit({ key: ip });
  if (!success) {
    return c.text("Too Many Requests", 429, { "Retry-After": "60" });
  }
  await next();
  return undefined;
});

app.get("/api/health", (c) => c.json({ ok: true }));

app.route("/api/tts", ttsRoutes);
app.route("/api/games", gamesRoutes);
app.route("/api/eval", evalRoutes);

app.use("*", agentsMiddleware());

app.notFound((c) => c.text("Not found", 404));

export default app;
