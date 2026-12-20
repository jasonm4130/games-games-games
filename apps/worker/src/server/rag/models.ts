// Workers AI model ids used by the RAG pipeline.

/**
 * Embedding model. IMMUTABLE once the Vectorize index exists unless re-indexing — the index's
 * dimensions/metric (1024, cosine) are fixed to this space. See docs/adr/0002.
 */
export const EMBEDDING_MODEL = "@cf/baai/bge-m3";
export const EMBEDDING_DIMENSIONS = 1024;

/**
 * Alternate 1024-dim cosine embedding models supported for shadow A/B evaluation without recreating
 * the Vectorize index. `qwen3-embedding-0.6b` uses asymmetric `queries`+`instruction` / `documents`
 * inputs (same 1024 dims and $0.0118/M input pricing as `bge-m3`).
 */
export const ALT_EMBEDDING_MODELS = ["@cf/qwen/qwen3-embedding-0.6b"] as const;
export type EmbeddingModel = typeof EMBEDDING_MODEL | (typeof ALT_EMBEDDING_MODELS)[number];
export const ALL_EMBEDDING_MODELS: readonly EmbeddingModel[] = [
  EMBEDDING_MODEL,
  ...ALT_EMBEDDING_MODELS,
];

export const QWEN3_QUERY_INSTRUCTION =
  "Given a tabletop board or card game rules question, retrieve the official rulebook passages that directly answer it.";

/**
 * Text-generation model used to synthesise Rulings in production. Easy to change — swap this
 * constant for any current Workers AI text-gen model after eval bake-off approval.
 */
export const GENERATION_MODEL = "@cf/deepseek-ai/deepseek-v4.1-flash-1214";

export type ReasoningEffort = "none" | "minimal" | "low" | "medium" | "high" | "xhigh";

export interface EvalModelSpec {
  id: string;
  /** Short human label for tables. */
  label: string;
  /** Provider family — used to pick a cross-family judge (no self-judging). */
  family: "meta" | "deepseek" | "openai" | "qwen" | "google" | "thinkingmachines" | "zai";
  /** Optional reasoning_effort passed directly to Workers AI for reasoning models. */
  reasoningEffort?: ReasoningEffort;
  /** Optional override for max_completion_tokens when reasoning shares the completion budget. */
  maxOutputTokens?: number;
  /** True when the model expects `max_completion_tokens` rather than legacy `max_tokens`. */
  useMaxCompletionTokens?: boolean;
  /** $/M input tokens (Workers AI pricing, checked 2026-12-20). */
  priceInPerM: number;
  /** $/M output tokens (Workers AI pricing, checked 2026-12-20). */
  priceOutPerM: number;
}

/**
 * Generation models verified live against Workers AI on 2026-12-20 for --gen bake-off.
 * (`@cf/qwen/qwen3-30b-a3b-fp8` and `@cf/nvidia/nemotron-3-120b-a12b` returned 410 deprecated
 * 2026-11-20; `@cf/zai-org/glm-5.3-flash` was deprecated 2026-11-20.)
 * Production continues to use `GENERATION_MODEL` above until explicitly cut over.
 */
export const GEN_EVAL_SPECS: readonly EvalModelSpec[] = [
  {
    id: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
    label: "llama-3.3-70b",
    family: "meta",
    priceInPerM: 0.293,
    priceOutPerM: 2.253,
  },
  {
    id: "@cf/meta/llama-4-scout-17b-16e-instruct",
    label: "llama-4-scout",
    family: "meta",
    priceInPerM: 0.27,
    priceOutPerM: 0.85,
  },
  {
    id: "@cf/deepseek-ai/deepseek-v4.1-flash-1214",
    label: "deepseek-v4.1-flash",
    family: "deepseek",
    reasoningEffort: "none",
    useMaxCompletionTokens: true,
    maxOutputTokens: 700,
    priceInPerM: 0.3,
    priceOutPerM: 1.2,
  },
  {
    id: "@cf/openai/gpt-oss-120b",
    label: "gpt-oss-120b",
    family: "openai",
    reasoningEffort: "low",
    useMaxCompletionTokens: true,
    maxOutputTokens: 1200,
    priceInPerM: 0.35,
    priceOutPerM: 0.75,
  },
  {
    id: "@cf/openai/gpt-oss-20b",
    label: "gpt-oss-20b",
    family: "openai",
    reasoningEffort: "low",
    useMaxCompletionTokens: true,
    maxOutputTokens: 1200,
    priceInPerM: 0.2,
    priceOutPerM: 0.3,
  },
  {
    id: "@cf/qwen/qwen3.8-27b",
    label: "qwen3.8-27b",
    family: "qwen",
    reasoningEffort: "low",
    useMaxCompletionTokens: true,
    maxOutputTokens: 1200,
    priceInPerM: 0.45,
    priceOutPerM: 3.2,
  },
  {
    id: "@cf/google/gemma-4-26b-a4b-it",
    label: "gemma-4-26b-a4b",
    family: "google",
    useMaxCompletionTokens: true,
    maxOutputTokens: 1200,
    priceInPerM: 0.1,
    priceOutPerM: 0.3,
  },
  {
    id: "@cf/thinkingmachines/inkling-2-small",
    label: "inkling-2-small",
    family: "thinkingmachines",
    useMaxCompletionTokens: true,
    maxOutputTokens: 1200,
    priceInPerM: 0.3,
    priceOutPerM: 1.0,
  },
  {
    id: "@cf/zai-org/glm-5.3",
    label: "glm-5.3",
    family: "zai",
    reasoningEffort: "low",
    useMaxCompletionTokens: true,
    maxOutputTokens: 900,
    priceInPerM: 1.4,
    priceOutPerM: 4.4,
  },
] as const;

export const GEN_EVAL_MODELS: readonly string[] = GEN_EVAL_SPECS.map((s) => s.id);

export function findEvalModelSpec(modelId: string): EvalModelSpec | undefined {
  return GEN_EVAL_SPECS.find((s) => s.id === modelId);
}

/**
 * Pick a cross-family judge model so no model ever judges its own outputs.
 */
export function pickCrossFamilyJudge(candidateModelId: string): string {
  const family = findEvalModelSpec(candidateModelId)?.family;
  if (family === "openai") return "@cf/deepseek-ai/deepseek-v4.1-flash-1214";
  return "@cf/openai/gpt-oss-120b";
}

/**
 * Extract assistant text from either legacy Workers AI `{ response }` or OpenAI-compatible
 * `{ choices: [{ message: { content } }] }` responses.
 */
export function extractAiText(raw: unknown): string {
  if (typeof raw === "string") return raw.trim();
  if (!raw || typeof raw !== "object") return "";
  const obj = raw as {
    response?: unknown;
    choices?: Array<{ message?: { content?: unknown } }>;
  };
  if (typeof obj.response === "string" && obj.response.trim().length > 0) {
    return obj.response.trim();
  }
  const content = obj.choices?.[0]?.message?.content;
  if (typeof content === "string") return content.trim();
  if (typeof obj.response === "string") return obj.response.trim();
  return "";
}

/**
 * Cloudflare Clef multimodal decision models on Workers AI (typed `noul`/`choice`/`score` answers,
 * zero output-token charge).
 */
export const CLEF_MODELS = {
  "clef-flash": "@cf/cloudflare/clef-flash",
  "clef-omni": "@cf/cloudflare/clef-omni",
  "clef-2": "@cf/cloudflare/clef-2",
} as const;
export type ClefShortId = keyof typeof CLEF_MODELS;
export type ClefModelId = (typeof CLEF_MODELS)[ClefShortId];

export type RerankerMode =
  | "bge"
  | "none"
  | "clef-flash"
  | "clef-flash-rank"
  | "clef-omni"
  | "clef-2"
  | "clef-2-rank"
  | "bge+clef-flash"
  | "bge+clef-2";

export const DEFAULT_RERANKER: RerankerMode = "clef-2-rank";

export const VALID_RERANKER_MODES: readonly RerankerMode[] = [
  "bge",
  "none",
  "clef-flash",
  "clef-flash-rank",
  "clef-omni",
  "clef-2",
  "clef-2-rank",
  "bge+clef-flash",
  "bge+clef-2",
] as const;

export const CHUNK_TARGET_TOKENS = 512;
export const CHUNK_MAX_TOKENS = 1024;
export const CHUNK_OVERLAP_TOKENS = 50;
export const TABLE_MAX_TOKENS = 1500;
export const MIN_CHUNK_CHARS = 20;

export const RETRIEVAL_MIN_SCORE = 0.15;
export const RERANK_MIN_SCORE = 0.01;
export const RETRIEVAL_TOP_K = 5;
export const RETRIEVAL_FETCH_N = 20;
export const DENSE_OVERFETCH_N = 60;
export const RRF_K = 15;

export const RERANK_MODEL = "@cf/baai/bge-reranker-base";
