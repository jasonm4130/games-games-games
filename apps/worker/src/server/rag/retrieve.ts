import { eq, inArray, sql } from "drizzle-orm";
import type { RetrievedChunk } from "../../shared/types";
import { db } from "../db";
import { chunks, documents, games } from "../db/schema";
import { type ClefDecisionResult, clefRerankAndGate, clefScopeGate } from "./clef";
import { reciprocalRankFusion, sanitizeFtsQuery } from "./context";
import { embed } from "./embed";
import {
  type ClefShortId,
  DEFAULT_RERANKER,
  DENSE_OVERFETCH_N,
  type EmbeddingModel,
  RERANK_MIN_SCORE,
  RERANK_MODEL,
  RETRIEVAL_FETCH_N,
  RETRIEVAL_MIN_SCORE,
  RETRIEVAL_TOP_K,
  type RerankerMode,
  RRF_K,
} from "./models";

/** Trailing `#q<i>` suffix a HyPE question vector's id carries over its parent chunk id (ADR 0009
 * D2, `${chunkId}#q${i}`). Chunk ids are UUIDs (no `#`), so this is collision-free. */
const QUESTION_VECTOR_ID_SUFFIX = /#q\d+$/;

export interface RetrievalTimings {
  embedMs: number;
  searchMs: number;
  rerankMs: number;
  totalMs: number;
}

export interface RetrieveOptions {
  /**
   * The active Game to scope retrieval to (ADR 0004). Vectors carry `game_id` metadata at
   * upsert, so this becomes a Vectorize metadata filter. With no active Game there is nothing
   * to search, so retrieve returns [].
   */
  gameId?: string;
  /**
   * Retrieval mode (GAP 2 eval seam, default "hybrid"). "hybrid" runs both the dense ANN leg and
   * the lexical BM25 leg and fuses them; "dense" skips the lexical leg for a pure-dense baseline.
   */
  mode?: "dense" | "hybrid";
  /** Embedding model for the query vector (default: production bge-m3). */
  embedModel?: EmbeddingModel;
  /**
   * Reranker/gate arm for ablation evals (default: "bge" — preserves live production behavior).
   * - "none": RRF top-K straight to the generator (no reranker call).
   * - "bge": cross-encoder `@cf/baai/bge-reranker-base` over HyPE questions + prose.
   * - "clef-flash" | "clef-omni" | "clef-2": single-call joint listwise reranker + scope gate.
   * - "bge+clef-flash" | "bge+clef-2": bge top-20→5, then Clef scope gate on top-5 only.
   */
  reranker?: RerankerMode;
}

export interface RetrieveDetailedResult {
  passages: RetrievedChunk[];
  candidateIds: string[];
  timings: RetrievalTimings;
  clefDecision?: ClefDecisionResult;
}

/**
 * Lexical leg (GAP 1): rank chunk ids by BM25 over the FTS5 mirror `chunks_fts`, scoped to the
 * active Game via the documents join. bm25() is ascending (best = most negative). Wrapped so any
 * MATCH-syntax/binding error (or missing chunks_fts table) degrades cleanly to dense-only.
 */
async function lexicalSearch(env: Env, query: string, gameId: string): Promise<string[]> {
  const match = sanitizeFtsQuery(query);
  if (!match) return [];
  try {
    const rows = await db(env).all<{ id: string }>(sql`
      SELECT f.chunk_id AS id
      FROM chunks_fts f
      JOIN chunks c ON c.id = f.chunk_id
      JOIN documents d ON d.id = c.document_id
      WHERE chunks_fts MATCH ${match} AND d.game_id = ${gameId}
      ORDER BY bm25(chunks_fts)
      LIMIT ${RETRIEVAL_FETCH_N}
    `);
    return rows.map((r) => r.id);
  } catch {
    return [];
  }
}

async function retrieveCandidates(
  env: Env,
  question: string,
  opts: RetrieveOptions = {},
): Promise<{
  ids: string[];
  cosineById: Map<string, number>;
  embedMs: number;
  searchMs: number;
}> {
  const query = question.trim();
  if (!opts.gameId || !query) {
    return { ids: [], cosineById: new Map(), embedMs: 0, searchMs: 0 };
  }
  const gameId = opts.gameId;

  const tEmbed = performance.now();
  const [vector] = await embed(env.AI, [query], {
    model: opts.embedModel,
    role: "query",
  });
  const embedMs = Math.round(performance.now() - tEmbed);
  if (!vector) return { ids: [], cosineById: new Map(), embedMs, searchMs: 0 };

  const tSearch = performance.now();
  const [result, ftsIds] = await Promise.all([
    env.RULES_IDX.query(vector, {
      topK: DENSE_OVERFETCH_N,
      returnMetadata: "none",
      filter: { game_id: gameId },
    }),
    opts.mode === "dense" ? Promise.resolve<string[]>([]) : lexicalSearch(env, query, gameId),
  ]);
  const searchMs = Math.round(performance.now() - tSearch);

  const denseHits = result.matches.filter((match) => match.score >= RETRIEVAL_MIN_SCORE);

  const cosineById = new Map<string, number>();
  const denseIds: string[] = [];
  for (const match of denseHits) {
    const id = match.id.replace(QUESTION_VECTOR_ID_SUFFIX, "");
    const bestScore = cosineById.get(id);
    if (bestScore === undefined) {
      denseIds.push(id);
      cosineById.set(id, match.score);
    } else if (match.score > bestScore) {
      cosineById.set(id, match.score);
    }
  }

  const ids = reciprocalRankFusion([denseIds, ftsIds], RRF_K).slice(0, RETRIEVAL_FETCH_N);
  return { ids, cosineById, embedMs, searchMs };
}

/**
 * Rerank context for a chunk: its HyPE questions (player phrasing, ADR 0009 D8) prepended to the
 * prose. Falls back to prose alone when the chunk has no questions or the stored JSON is malformed.
 */
export function rerankContext(hypeQuestions: string | null, text: string): string {
  if (!hypeQuestions) return text;
  try {
    const parsed: unknown = JSON.parse(hypeQuestions);
    if (!Array.isArray(parsed)) return text;
    const questions = parsed.filter(
      (q): q is string => typeof q === "string" && q.trim().length > 0,
    );
    return questions.length > 0 ? `${questions.join("\n")}\n${text}` : text;
  } catch {
    return text;
  }
}

async function runBgeRerank(
  ai: Ai,
  query: string,
  survivors: RetrievedChunk[],
  rerankTexts: string[],
): Promise<RetrievedChunk[]> {
  const reranked = (await (ai.run as (m: string, i: Record<string, unknown>) => Promise<unknown>)(
    RERANK_MODEL,
    {
      query,
      contexts: rerankTexts.map((text) => ({ text })),
      top_k: Math.min(RETRIEVAL_TOP_K, survivors.length),
    },
  )) as { response: { id: number; score: number }[] };

  return reranked.response
    .filter(({ score }) => score >= RERANK_MIN_SCORE)
    .flatMap(({ id }) => {
      const chunk = survivors[id];
      return chunk ? [chunk] : [];
    });
}

function clefOnlyTarget(mode: RerankerMode): { model: ClefShortId; gate: boolean } | null {
  if (mode === "clef-flash" || mode === "clef-omni" || mode === "clef-2") {
    return { model: mode, gate: true };
  }
  if (mode === "clef-flash-rank") return { model: "clef-flash", gate: false };
  if (mode === "clef-2-rank") return { model: "clef-2", gate: false };
  return null;
}

function clefSuffixForHybrid(mode: RerankerMode): ClefShortId | null {
  if (mode === "bge+clef-flash") return "clef-flash";
  if (mode === "bge+clef-2") return "clef-2";
  return null;
}

/**
 * Retrieve the Chunks most relevant to a question, scoped to one Game, AND the fused candidate
 * window + timings + optional Clef decision metadata.
 */
export async function retrieveDetailed(
  env: Env,
  question: string,
  opts: RetrieveOptions = {},
): Promise<RetrieveDetailedResult> {
  const tStart = performance.now();
  const query = question.trim();
  const reranker: RerankerMode = opts.reranker ?? DEFAULT_RERANKER;
  const { ids, cosineById, embedMs, searchMs } = await retrieveCandidates(env, query, opts);
  if (ids.length === 0) {
    return {
      passages: [],
      candidateIds: [],
      timings: { embedMs, searchMs, rerankMs: 0, totalMs: Math.round(performance.now() - tStart) },
    };
  }

  const rows = await db(env)
    .select({
      id: chunks.id,
      documentId: chunks.documentId,
      ordinal: chunks.ordinal,
      text: chunks.text,
      pageStart: chunks.pageStart,
      pageEnd: chunks.pageEnd,
      headingPath: chunks.headingPath,
      hypeQuestions: chunks.hypeQuestions,
      gameName: games.name,
      documentTitle: documents.title,
      documentKind: documents.kind,
    })
    .from(chunks)
    .innerJoin(documents, eq(documents.id, chunks.documentId))
    .innerJoin(games, eq(games.id, documents.gameId))
    .where(inArray(chunks.id, ids));

  const byId = new Map(rows.map((row) => [row.id, row]));

  const survivors: RetrievedChunk[] = [];
  const rerankTexts: string[] = [];
  for (const id of ids) {
    const row = byId.get(id);
    if (!row) continue;
    survivors.push({
      chunk: {
        id: row.id,
        documentId: row.documentId,
        ordinal: row.ordinal,
        text: row.text,
        pageStart: row.pageStart,
        pageEnd: row.pageEnd,
        headingPath: row.headingPath,
      },
      gameName: row.gameName,
      documentTitle: row.documentTitle,
      documentKind: row.documentKind,
      score: cosineById.get(id) ?? 0,
    });
    rerankTexts.push(rerankContext(row.hypeQuestions, row.text));
  }

  if (survivors.length === 0) {
    return {
      passages: [],
      candidateIds: ids,
      timings: { embedMs, searchMs, rerankMs: 0, totalMs: Math.round(performance.now() - tStart) },
    };
  }

  const gameName = survivors[0]?.gameName ?? "this game";
  const tRerank = performance.now();
  let passages: RetrievedChunk[];
  let clefDecision: ClefDecisionResult | undefined;

  const clefOnly = clefOnlyTarget(reranker);
  if (reranker === "none") {
    passages = survivors.slice(0, RETRIEVAL_TOP_K);
  } else if (clefOnly) {
    const { rankedIndices, decision } = await clefRerankAndGate(
      env.AI as unknown as { run: (m: string, i: Record<string, unknown>) => Promise<unknown> },
      {
        model: clefOnly.model,
        gameName,
        query,
        candidates: rerankTexts,
        topK: RETRIEVAL_TOP_K,
      },
    );
    clefDecision = decision;
    passages =
      clefOnly.gate && decision.answerable.option === "unanswerable"
        ? []
        : rankedIndices.flatMap((idx) => {
            const c = survivors[idx];
            return c ? [c] : [];
          });
  } else {
    passages = await runBgeRerank(env.AI, query, survivors, rerankTexts);
    const gateModel = clefSuffixForHybrid(reranker);
    if (gateModel && passages.length > 0) {
      clefDecision = await clefScopeGate(
        env.AI as unknown as { run: (m: string, i: Record<string, unknown>) => Promise<unknown> },
        {
          model: gateModel,
          gameName,
          query,
          passages: passages.map((p) => p.chunk.text),
        },
      );
      if (clefDecision.answerable.option === "unanswerable") {
        passages = [];
      }
    }
  }

  const rerankMs = Math.round(performance.now() - tRerank);
  return {
    passages,
    candidateIds: ids,
    timings: { embedMs, searchMs, rerankMs, totalMs: Math.round(performance.now() - tStart) },
    clefDecision,
  };
}

/**
 * Convenience wrapper returning just the reranked passages — the agent and /api/eval/answer don't
 * need the candidate window. Delegates to retrieveDetailed so there is one retrieval implementation.
 */
export async function retrieve(
  env: Env,
  question: string,
  opts: RetrieveOptions = {},
): Promise<RetrievedChunk[]> {
  return (await retrieveDetailed(env, question, opts)).passages;
}
