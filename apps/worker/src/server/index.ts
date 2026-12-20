import { Hono } from "hono";
import { agentsMiddleware } from "hono-agents";
import { MAX_OUTPUT_TOKENS } from "./agent";
import { retrieveWithFollowup } from "./agent-core";
import { formatGrounding } from "./rag/context";
import {
  ALL_EMBEDDING_MODELS,
  DEFAULT_RERANKER,
  type EmbeddingModel,
  extractAiText,
  findEvalModelSpec,
  GEN_EVAL_MODELS,
  GENERATION_MODEL,
  type ReasoningEffort,
  type RerankerMode,
  VALID_RERANKER_MODES,
} from "./rag/models";
import { buildRulesSystemPrompt } from "./rag/prompt";
import { retrieve, retrieveDetailed } from "./rag/retrieve";
import { streamSpeech, ttsCacheKey, verifySpeakToken } from "./tts";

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
});

app.get("/api/health", (c) => c.json({ ok: true }));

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

app.get("/api/tts/stream", async (c) => {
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
        })
        .catch(() => {}),
    );
  } else {
    runBackground(
      c,
      cacheStream.cancel().catch(() => {}),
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

function evalAuthorized(c: { req: { header: (n: string) => string | undefined }; env: Env }) {
  const secret = c.env.EVAL_SECRET;
  return Boolean(secret) && c.req.header("x-eval-secret") === secret;
}

function parseReranker(raw: string | undefined): RerankerMode | null {
  if (!raw) return DEFAULT_RERANKER;
  return (VALID_RERANKER_MODES as readonly string[]).includes(raw) ? (raw as RerankerMode) : null;
}

function parseEmbedModel(raw: string | undefined): EmbeddingModel | null {
  if (!raw) return undefined as unknown as EmbeddingModel;
  return (ALL_EMBEDDING_MODELS as readonly string[]).includes(raw) ? (raw as EmbeddingModel) : null;
}

app.post("/api/eval/retrieve", async (c) => {
  if (!evalAuthorized(c)) return c.notFound();
  const body = await c.req
    .json<{
      gameId?: string;
      query?: string;
      priorQuery?: string;
      mode?: "dense" | "hybrid";
      reranker?: string;
      embedModel?: string;
    }>()
    .catch(() => null);
  const gameId = body?.gameId?.trim();
  const query = body?.query?.trim();
  if (!gameId || !query) return c.text("Missing gameId or query", 400);
  const mode = body?.mode === "dense" ? "dense" : "hybrid";
  const reranker = parseReranker(body?.reranker);
  if (!reranker) return c.text(`Unknown reranker: ${body?.reranker}`, 400);
  const embedModel = body?.embedModel?.trim() ? parseEmbedModel(body.embedModel.trim()) : undefined;
  if (embedModel === null) return c.text(`Unknown embedModel: ${body?.embedModel}`, 400);

  const priorQuery = body?.priorQuery?.trim();
  if (priorQuery) {
    const t0 = performance.now();
    const { passages } = await retrieveWithFollowup(
      (q) => retrieve(c.env, q, { gameId, mode, reranker, embedModel }),
      query,
      priorQuery,
    );
    const totalMs = Math.round(performance.now() - t0);
    return c.json({
      final: passages.map((p) => p.chunk.id),
      scores: passages.map((p) => p.score),
      candidates: passages.map((p) => p.chunk.id),
      timings: { embedMs: 0, searchMs: 0, rerankMs: 0, totalMs },
    });
  }

  const { passages, candidateIds, timings, clefDecision } = await retrieveDetailed(c.env, query, {
    gameId,
    mode,
    reranker,
    embedModel,
  });
  return c.json({
    final: passages.map((p) => p.chunk.id),
    scores: passages.map((p) => p.score),
    candidates: candidateIds,
    timings,
    clefDecision,
  });
});

app.post("/api/eval/answer", async (c) => {
  if (!evalAuthorized(c)) return c.notFound();
  const body = await c.req
    .json<{
      gameId?: string;
      query?: string;
      priorQuery?: string;
      model?: string;
      reranker?: string;
      embedModel?: string;
      reasoningEffort?: ReasoningEffort;
    }>()
    .catch(() => null);
  const gameId = body?.gameId?.trim();
  const query = body?.query?.trim();
  if (!gameId || !query) return c.text("Missing gameId or query", 400);
  const model = body?.model?.trim() || GENERATION_MODEL;
  if (!(GEN_EVAL_MODELS as readonly string[]).includes(model)) {
    return c.text(`Unknown model: ${model}`, 400);
  }
  const reranker = parseReranker(body?.reranker);
  if (!reranker) return c.text(`Unknown reranker: ${body?.reranker}`, 400);
  const embedModel = body?.embedModel?.trim() ? parseEmbedModel(body.embedModel.trim()) : undefined;
  if (embedModel === null) return c.text(`Unknown embedModel: ${body?.embedModel}`, 400);

  const priorQuery = body?.priorQuery?.trim();
  let passages: Awaited<ReturnType<typeof retrieveDetailed>>["passages"];
  let retrievalTimings: Awaited<ReturnType<typeof retrieveDetailed>>["timings"];
  if (priorQuery) {
    const t0 = performance.now();
    const res = await retrieveWithFollowup(
      (q) => retrieve(c.env, q, { gameId, reranker, embedModel }),
      query,
      priorQuery,
    );
    passages = res.passages;
    retrievalTimings = {
      embedMs: 0,
      searchMs: 0,
      rerankMs: 0,
      totalMs: Math.round(performance.now() - t0),
    };
  } else {
    const res = await retrieveDetailed(c.env, query, { gameId, reranker, embedModel });
    passages = res.passages;
    retrievalTimings = res.timings;
  }

  if (passages.length === 0) {
    return c.json({
      model,
      answer: "",
      passages: [] as string[],
      latencyMs: 0,
      retrievalTimings,
    });
  }

  const grounding = formatGrounding(passages);
  const gameName = passages[0]?.gameName ?? "this game";
  const spec = findEvalModelSpec(model);
  const reasoningEffort = body?.reasoningEffort ?? spec?.reasoningEffort;
  const maxTokens = spec?.maxOutputTokens ?? MAX_OUTPUT_TOKENS;

  const payload: Record<string, unknown> = {
    messages: [
      { role: "system", content: buildRulesSystemPrompt(gameName, grounding) },
      { role: "user", content: query },
    ],
    ...(spec?.useMaxCompletionTokens
      ? { max_completion_tokens: maxTokens }
      : { max_tokens: maxTokens }),
    ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
  };

  // Call Workers AI binding directly so newer OpenAI-compatible models and `reasoning_effort`
  // work reliably (workers-ai-provider@3.1.14 is deprecated and drops reasoning params / shapes).
  const tGen = performance.now();
  const raw = await (c.env.AI.run as (m: string, i: Record<string, unknown>) => Promise<unknown>)(
    model,
    payload,
  );
  const latencyMs = Math.round(performance.now() - tGen);
  const text = extractAiText(raw);

  return c.json({
    model,
    answer: text,
    passages: passages.map((p) => p.chunk.text),
    latencyMs,
    retrievalTimings,
  });
});

app.use("*", agentsMiddleware());

app.notFound((c) => c.text("Not found", 404));

export default app;
