import { type Context, Hono } from "hono";

import type { SpeechTimings, SpeechTimingsResponse } from "../../shared/types";
import {
  type SpeechStream,
  streamSpeech,
  ttsCacheKey,
  ttsTimingsKey,
  verifySpeakToken,
} from "../tts";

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

/** Token check shared by both routes: the ruling it authorizes, or the error response. */
async function authorize(c: Context<{ Bindings: Env }>) {
  const token = c.req.query("token")?.trim();
  const secret = c.env.ELEVENLABS_API_KEY;
  if (!token || !secret) return { error: c.text("Unauthorized", 401) };

  const claims = await verifySpeakToken(secret, token);
  if (!claims) return { error: c.text("Unauthorized", 401) };

  const stub = c.env.RulesAgent.get(c.env.RulesAgent.idFromName(claims.s)) as unknown as {
    getSpeakableText: (id: string) => Promise<string | null>;
  };
  const text = await stub.getSpeakableText(claims.m);
  if (!text) return { error: c.text("Not found", 404) };

  return { text, cacheKey: await ttsCacheKey(text) };
}

ttsRoutes.get("/stream", async (c) => {
  const auth = await authorize(c);
  if ("error" in auth) return auth.error;
  const { text, cacheKey } = auth;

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

  let upstream: SpeechStream;
  try {
    upstream = await streamSpeech(c.env, text);
  } catch (err) {
    console.error("[tts]", err);
    return c.text("TTS upstream error", 502);
  }

  const [clientStream, cacheStream] = upstream.audio.tee();
  if (c.env.RULEBOOKS) {
    const bucket = c.env.RULEBOOKS;
    runBackground(
      c,
      new Response(cacheStream)
        .arrayBuffer()
        .then(async (buf) => {
          // Two first plays can overlap: keep the pair stored first, never a mix of both.
          if (buf.byteLength > 0 && !(await bucket.head(cacheKey))) {
            // Sidecar first, so an MP3 without one is known to have none for good. It is written
            // even when empty, to replace any left over from an earlier generation.
            await bucket
              .put(ttsTimingsKey(cacheKey), JSON.stringify(upstream.timings()), {
                httpMetadata: { contentType: "application/json" },
              })
              .catch((err: unknown) => console.error("[tts] timings", err));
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

// Never calls ElevenLabs: timings only come from a generation the audio route already paid for.
ttsRoutes.get("/timings", async (c) => {
  const auth = await authorize(c);
  if ("error" in auth) return auth.error;

  const reply = (body: SpeechTimingsResponse, status: 200 | 202 = 200) =>
    c.json(body, status, {
      "cache-control": body.status === "ready" ? "private, max-age=3600" : "no-store",
    });

  const bucket = c.env.RULEBOOKS;
  if (!bucket) return reply({ status: "none" });
  try {
    // The MP3 is written last, so without it any sidecar is unfinished or left over.
    if (!(await bucket.head(auth.cacheKey))) return reply({ status: "pending" }, 202);
    const sidecar = await bucket.get(ttsTimingsKey(auth.cacheKey));
    if (!sidecar) return reply({ status: "none" });
    const timings = await sidecar.json<SpeechTimings>();
    return reply(timings.chars.length ? { status: "ready", ...timings } : { status: "none" });
  } catch (err) {
    console.error("[tts] timings", err);
    return c.text("Timings unavailable", 503);
  }
});

export { ttsRoutes };
