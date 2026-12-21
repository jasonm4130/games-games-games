import { Hono } from "hono";

import { streamSpeech, ttsCacheKey, verifySpeakToken } from "../tts";

const ttsRoutes = new Hono<{ Bindings: Env }>();

function runBackground(
  c: { executionCtx: { waitUntil: (promise: Promise<unknown>) => void } },
  promise: Promise<unknown>,
): void {
  try {
    c.executionCtx.waitUntil(promise);
  } catch {
    // app.request() in unit tests has no ExecutionContext — run detached.
    promise.catch(() => {});
  }
}

ttsRoutes.get("/stream", async (c) => {
  const token = c.req.query("token")?.trim();
  const secret = c.env.ELEVENLABS_API_KEY;
  if (!token || !secret) return c.text("Unauthorized", 401);

  const claims = await verifySpeakToken(secret, token);
  if (!claims) return c.text("Unauthorized", 401);

  const stub = c.env.RulesAgent.get(c.env.RulesAgent.idFromName(claims.s)) as unknown as {
    getSpeakableText: (id: string) => Promise<string | null>;
  };
  const text = await stub.getSpeakableText(claims.m);
  if (!text) return c.text("Not found", 404);

  const cacheKey = await ttsCacheKey(text);
  try {
    const cached = await c.env.RULEBOOKS?.get(cacheKey);
    if (cached) {
      return new Response(cached.body, {
        status: 200,
        headers: {
          "content-type": "audio/mpeg",
          "content-length": String(cached.size),
          "cache-control": "private, max-age=3600",
          "x-tts-cache": "HIT",
        },
      });
    }
  } catch {
    // Cache read failed — fall through to live ElevenLabs stream.
  }

  let upstream: ReadableStream<Uint8Array>;
  try {
    upstream = await streamSpeech(c.env, text);
  } catch (err) {
    console.error("[tts]", err);
    return c.text("TTS upstream error", 502);
  }

  const [clientStream, cacheStream] = upstream.tee();
  if (c.env.RULEBOOKS) {
    const bucket = c.env.RULEBOOKS;
    runBackground(
      c,
      new Response(cacheStream)
        .arrayBuffer()
        .then(async (buf) => {
          if (buf.byteLength > 0) {
            await bucket.put(cacheKey, buf, { httpMetadata: { contentType: "audio/mpeg" } });
          }
          return undefined;
        })
        .catch(() => undefined),
    );
  } else {
    runBackground(
      c,
      cacheStream.cancel().catch(() => undefined),
    );
  }

  return new Response(clientStream, {
    status: 200,
    headers: {
      "content-type": "audio/mpeg",
      "cache-control": "private, max-age=3600",
      "x-tts-cache": "MISS",
    },
  });
});

export { ttsRoutes };
