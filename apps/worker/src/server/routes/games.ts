import { Hono } from "hono";

import { getGameStarterQuestions } from "../starters";

const gamesRoutes = new Hono<{ Bindings: Env }>();

gamesRoutes.get("/:id/starters", async (c) => {
  const gameId = c.req.param("id").trim();
  if (!gameId) return c.text("Missing game id", 400);

  const result = await getGameStarterQuestions(c.env, gameId);
  if (result.status === "not_found") return c.text("Not found", 404);

  const { payload } = result;
  const cacheControl =
    payload.source === "llm"
      ? "public, max-age=86400, stale-while-revalidate=604800"
      : "public, max-age=300";

  return c.json(payload, 200, {
    "cache-control": cacheControl,
    "x-starters-cache": payload.cached ? "HIT" : "MISS",
    "x-starters-source": payload.source,
  });
});

export { gamesRoutes };
