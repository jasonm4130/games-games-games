import { CLEF_MODELS, type ClefShortId, RETRIEVAL_TOP_K } from "./models";

// Keep per-passage state bounded so 20 candidates + instructions stay well under clef-flash's
// 24,576-token context window and keep latency low.
const MAX_PASSAGE_CHARS = 900;
const MAX_CLEF_CANDIDATES = 20;

export type AnswerabilityLabel = "answerable" | "partial" | "unanswerable";

export interface ClefChoiceAnswer {
  option: AnswerabilityLabel;
  probabilities: Record<string, number>;
  confidence?: number;
}

export interface ClefDecisionResult {
  answerable: ClefChoiceAnswer;
  needsPriorContext?: number;
  scores?: number[];
  model: ClefShortId;
}

interface ClefRawResponse {
  model?: string;
  answers?: Record<string, unknown>;
}

interface RawScoreAnswer {
  score?: number;
  value?: number;
  probabilities?: number[];
  confidence?: number;
}

interface RawChoiceAnswer {
  choice?: string;
  answer?: string;
  option?: string;
  probabilities?: Record<string, number>;
  confidence?: number;
}

interface RawNoulAnswer {
  noul?: number;
  probability?: number;
  value?: number;
}

function truncateText(text: string, maxChars = MAX_PASSAGE_CHARS): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, maxChars - 1)}…`;
}

/** Extract numeric weighted score from a Clef `score` answer (tolerating SDK field-name variance). */
export function parseScoreAnswer(raw: unknown): number {
  if (typeof raw === "number") return raw;
  if (!raw || typeof raw !== "object") return 0;
  const obj = raw as RawScoreAnswer;
  if (typeof obj.score === "number") return obj.score;
  if (typeof obj.value === "number") return obj.value;
  if (Array.isArray(obj.probabilities)) {
    return obj.probabilities.reduce((sum, p, i) => sum + (typeof p === "number" ? p * i : 0), 0);
  }
  return 0;
}

/** Extract choice option + probabilities from a Clef `choice` answer. */
export function parseChoiceAnswer(raw: unknown): ClefChoiceAnswer {
  const fallback: ClefChoiceAnswer = { option: "answerable", probabilities: {} };
  if (!raw || typeof raw !== "object") return fallback;
  const obj = raw as RawChoiceAnswer;
  const probs = obj.probabilities && typeof obj.probabilities === "object" ? obj.probabilities : {};
  let option = obj.choice ?? obj.answer ?? obj.option;
  if (!option && Object.keys(probs).length > 0) {
    option = Object.entries(probs).sort((a, b) => b[1] - a[1])[0]?.[0];
  }
  const normalized: AnswerabilityLabel =
    option === "unanswerable" || option === "partial" || option === "answerable"
      ? option
      : "answerable";
  return {
    option: normalized,
    probabilities: probs,
    confidence: typeof obj.confidence === "number" ? obj.confidence : undefined,
  };
}

/** Extract binary probability [0,1] from a Clef `noul` answer. */
export function parseNoulAnswer(raw: unknown): number | undefined {
  if (typeof raw === "number") return raw;
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as RawNoulAnswer;
  if (typeof obj.noul === "number") return obj.noul;
  if (typeof obj.probability === "number") return obj.probability;
  if (typeof obj.value === "number") return obj.value;
  return undefined;
}

const ANSWERABLE_CRITERIA = {
  answerable: "Directly answered by one or more of the provided rulebook passages",
  partial: "Only part of the question is covered by the provided rulebook passages",
  unanswerable:
    "Not addressed by any passage (or asks for strategy, opinion, history, price, trivia, house rules, or info about the assistant)",
};

const RELEVANCE_RUBRIC = [
  "Unrelated to the question",
  "Mentions topic only without answering",
  "Partially answers the question",
  "Directly answers the question",
];

/**
 * Joint listwise reranker + calibrated answerability gate in a single Cloudflare Clef call.
 * Evaluates up to 20 candidate passages with per-passage `score` questions (`p0..p{N-1}`) and one
 * `answerable` `choice` question, then returns indices sorted by descending expected score
 * (tie-breaking by original RRF rank) sliced to `topK`.
 */
export interface AiRunner {
  run: (model: string, input: Record<string, unknown>) => Promise<unknown>;
}

export async function clefRerankAndGate(
  ai: AiRunner,
  params: {
    model: ClefShortId;
    gameName: string;
    query: string;
    candidates: string[];
    topK?: number;
  },
): Promise<{
  rankedIndices: number[];
  scores: number[];
  decision: ClefDecisionResult;
}> {
  const { model, gameName, query, topK = RETRIEVAL_TOP_K } = params;
  const capped = params.candidates.slice(0, MAX_CLEF_CANDIDATES);
  if (capped.length === 0) {
    return {
      rankedIndices: [],
      scores: [],
      decision: {
        answerable: { option: "unanswerable", probabilities: { unanswerable: 1 } },
        scores: [],
        model,
      },
    };
  }

  const passages = capped.map((text, i) => ({
    id: i,
    text: truncateText(text),
  }));

  const questions: Record<string, unknown> = {};
  for (let i = 0; i < passages.length; i++) {
    questions[`p${i}`] = {
      type: "score",
      instructions: `How well does passage ${i} answer the player's rules question about ${gameName}?`,
      criteria: RELEVANCE_RUBRIC,
    };
  }
  questions.answerable = {
    type: "choice",
    instructions: `Using ONLY the provided passages from ${gameName}'s rulebook (no outside knowledge), can the player's question be answered?`,
    criteria: ANSWERABLE_CRITERIA,
  };

  const modelId = CLEF_MODELS[model];
  const raw = (await (ai.run as (m: string, i: Record<string, unknown>) => Promise<unknown>)(
    modelId,
    {
      model,
      state: { game: gameName, question: query, passages },
      questions,
    },
  )) as ClefRawResponse;

  const answers = raw.answers ?? {};
  const scores = passages.map((_, i) => parseScoreAnswer(answers[`p${i}`]));
  const answerable = parseChoiceAnswer(answers.answerable);

  // Stable sort: highest expected score first, ties broken by original RRF rank (ascending index).
  const rankedIndices = passages
    .map((_, i) => i)
    .sort((a, b) => {
      const diff = (scores[b] ?? 0) - (scores[a] ?? 0);
      return diff !== 0 ? diff : a - b;
    })
    .slice(0, Math.min(topK, passages.length));

  return {
    rankedIndices,
    scores: rankedIndices.map((i) => scores[i] ?? 0),
    decision: { answerable, scores, model },
  };
}

/**
 * Lightweight scope + follow-up gate over the top-K passages only (used after `bge-reranker-base`
 * in Arm D, or standalone in `answerability-eval.ts`).
 */
export async function clefScopeGate(
  ai: AiRunner,
  params: {
    model: ClefShortId;
    gameName: string;
    query: string;
    passages: string[];
    lastGroundedQuery?: string;
  },
): Promise<ClefDecisionResult> {
  const { model, gameName, query, lastGroundedQuery } = params;
  const passages = params.passages.map((text, i) => ({
    id: i,
    text: truncateText(text, 1200),
  }));

  const questions: Record<string, unknown> = {
    answerable: {
      type: "choice",
      instructions: `Using ONLY the provided passages from ${gameName}'s rulebook (no outside knowledge), can the player's question be answered?`,
      criteria: ANSWERABLE_CRITERIA,
    },
  };
  if (lastGroundedQuery !== undefined) {
    questions.needs_prior_context = {
      type: "noul",
      instructions:
        "Is the player's latest question a terse follow-up that relies on the previous question to make sense (e.g. 'what about 2 players?', 'and if I bust?')?",
    };
  }

  const state: Record<string, unknown> = { game: gameName, question: query, passages };
  if (lastGroundedQuery) state.previous_question = lastGroundedQuery;

  const modelId = CLEF_MODELS[model];
  const raw = (await (ai.run as (m: string, i: Record<string, unknown>) => Promise<unknown>)(
    modelId,
    { model, state, questions },
  )) as ClefRawResponse;

  const answers = raw.answers ?? {};
  return {
    answerable: parseChoiceAnswer(answers.answerable),
    needsPriorContext: parseNoulAnswer(answers.needs_prior_context),
    model,
  };
}
