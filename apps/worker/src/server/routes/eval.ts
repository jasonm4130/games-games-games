import { Hono } from "hono";

import { MAX_OUTPUT_TOKENS } from "../agent";
import { retrieveWithFollowup } from "../agent-core";
import { formatGrounding } from "../rag/context";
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
} from "../rag/models";
import { buildRulesSystemPrompt } from "../rag/prompt";
import { retrieve, retrieveDetailed } from "../rag/retrieve";

const evalRoutes = new Hono<{ Bindings: Env }>();

function evalAuthorized(c: { req: { header: (n: string) => string | undefined }; env: Env }) {
  const secret = c.env.EVAL_SECRET;
  return Boolean(secret) && c.req.header("x-eval-secret") === secret;
}

function parseReranker(raw: string | undefined): RerankerMode | null {
  if (!raw) return DEFAULT_RERANKER;
  return (VALID_RERANKER_MODES as readonly string[]).includes(raw) ? (raw as RerankerMode) : null;
}

function parseEmbedModel(raw: string | undefined): EmbeddingModel | undefined | null {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  return (ALL_EMBEDDING_MODELS as readonly string[]).includes(trimmed)
    ? (trimmed as EmbeddingModel)
    : null;
}

evalRoutes.post("/retrieve", async (c) => {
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
  const embedModel = parseEmbedModel(body?.embedModel);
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

evalRoutes.post("/answer", async (c) => {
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
  if (!GEN_EVAL_MODELS.includes(model)) {
    return c.text(`Unknown model: ${model}`, 400);
  }
  const reranker = parseReranker(body?.reranker);
  if (!reranker) return c.text(`Unknown reranker: ${body?.reranker}`, 400);
  const embedModel = parseEmbedModel(body?.embedModel);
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

export { evalRoutes };
