import { describe, expect, it, vi } from "vitest";

import type { DocumentKind } from "../../shared/types";
import { DENSE_OVERFETCH_N, RERANK_MIN_SCORE, RERANK_MODEL, RETRIEVAL_MIN_SCORE } from "./models";

// Drizzle row shape after the hydration JOIN (camelCase, as selected in retrieve.ts).
interface HydratedRow {
  id: string;
  documentId: string;
  ordinal: number;
  text: string;
  pageStart: number | null;
  pageEnd: number | null;
  headingPath: string | null;
  hypeQuestions: string | null;
  gameName: string;
  documentTitle: string;
  documentKind: DocumentKind;
}

// Mocked Drizzle resolves to `hoisted.rows` for the hydration JOIN and `hoisted.ftsIds` for the
// lexical (BM25) leg's raw `.all(sql)`; each test sets them via build(). The lexical leg defaults
// to [] so existing tests exercise the dense-only path unchanged. `hoisted.ftsThrows` simulates an
// FTS5 error (e.g. table missing before migration 0004) to assert graceful dense-only degradation.
const hoisted = vi.hoisted(() => ({
  rows: [] as HydratedRow[],
  ftsIds: [] as string[],
  ftsThrows: false,
  lastAllArg: null as unknown, // the SQL object passed to the lexical leg's .all(), for assertions
}));

// Mock the db() helper so retrieve() exercises its own orchestration (floor, RRF fusion, ordering,
// rerank id-mapping, skip-missing-row) without standing up a real D1 or drizzle's SQL layer. The
// select builder is chainable up to .where() (the awaited terminal of the hydration query); .all()
// is the lexical leg's terminal — it throws when ftsThrows is set, which retrieve() catches.
vi.mock("../db", () => {
  const builder = {
    select: () => builder,
    from: () => builder,
    innerJoin: () => builder,
    where: () => Promise.resolve(hoisted.rows),
    all: (arg: unknown) => {
      hoisted.lastAllArg = arg; // capture the lexical-leg SQL so a test can assert its bound params
      if (hoisted.ftsThrows) return Promise.reject(new Error("fts5: no such table: chunks_fts"));
      return Promise.resolve(hoisted.ftsIds.map((id) => ({ id })));
    },
  };
  return { db: () => builder };
});

import { retrieve, retrieveDetailed } from "./retrieve";

function row(id: string, overrides: Partial<HydratedRow> = {}): HydratedRow {
  return {
    id,
    documentId: "doc-1",
    ordinal: 0,
    text: `text for ${id}`,
    pageStart: 1,
    pageEnd: 1,
    headingPath: null,
    hypeQuestions: null,
    gameName: "Catan",
    documentTitle: "Base Game",
    documentKind: "base",
    ...overrides,
  };
}

function build(opts: {
  matches: Array<{ id: string; score: number }>;
  rows: HydratedRow[];
  ftsIds?: string[];
  ftsThrows?: boolean;
  rerank?: (contexts: unknown[]) => Array<{ id: number; score: number }>;
}) {
  hoisted.rows = opts.rows;
  // Default the lexical leg to empty/healthy so every existing test stays on the dense-only path.
  hoisted.ftsIds = opts.ftsIds ?? [];
  hoisted.ftsThrows = opts.ftsThrows ?? false;
  hoisted.lastAllArg = null;
  // env.AI.run serves two models: bge-m3 embeddings ({ data }) and the reranker ({ response }).
  // Default reranker mock is identity (ids in input order, descending scores near 1) so order is
  // preserved and the gate passes; a test may override via opts.rerank to exercise the gate.
  const aiRun = vi.fn(async (model: string, input: unknown) => {
    if (model === RERANK_MODEL) {
      const { contexts } = input as { contexts: unknown[] };
      const response = opts.rerank
        ? opts.rerank(contexts)
        : contexts.map((_, i) => ({ id: i, score: 1 - i * 0.01 }));
      return { response };
    }
    if (model === "@cf/cloudflare/clef-2") {
      const { state } = input as { state: { passages: unknown[] } };
      const answers: Record<string, unknown> = {
        answerable: { choice: "answerable", probabilities: { answerable: 0.9 } },
      };
      state.passages.forEach((_, i) => {
        answers[`p${i}`] = { score: 3 - i * 0.1 };
      });
      return { answers };
    }
    return { data: [[0.1, 0.2, 0.3]] };
  });
  const query = vi.fn(async (_vector: number[], _options: unknown) => ({
    matches: opts.matches,
    count: opts.matches.length,
  }));
  const env = {
    AI: { run: aiRun },
    RULES_IDX: { query },
  } as unknown as Env;
  return { env, aiRun, query };
}

describe("retrieve", () => {
  it("returns [] with no active Game and never touches Workers AI", async () => {
    const { env, aiRun, query } = build({ matches: [], rows: [] });
    expect(await retrieve(env, "how many cards?", {})).toEqual([]);
    expect(aiRun).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
  });

  it("returns [] for a blank question", async () => {
    const { env, aiRun } = build({ matches: [], rows: [] });
    expect(await retrieve(env, "   ", { gameId: "g1" })).toEqual([]);
    expect(aiRun).not.toHaveBeenCalled();
  });

  it("scopes the Vectorize query to the active Game", async () => {
    const { env, query } = build({ matches: [{ id: "c1", score: 0.9 }], rows: [row("c1")] });
    await retrieve(env, "q", { gameId: "g1" });
    expect(query).toHaveBeenCalledOnce();
    const options = query.mock.calls[0]?.[1] as { filter: unknown; topK: number };
    expect(options.filter).toEqual({ game_id: "g1" });
  });

  it("over-fetches the dense leg at DENSE_OVERFETCH_N (ADR 0009 D5, headroom for question-vector dupes)", async () => {
    const { env, query } = build({ matches: [{ id: "c1", score: 0.9 }], rows: [row("c1")] });
    await retrieve(env, "q", { gameId: "g1" });
    const options = query.mock.calls[0]?.[1] as { topK: number };
    expect(options.topK).toBe(DENSE_OVERFETCH_N);
  });

  it("dedupes HyPE question-vector matches (#q suffix) to the parent chunk id, keeping the best (earliest) rank and the max cosine", async () => {
    // c1 surfaces twice under question-vector ids: first at rank 0 with the lower cosine, again at
    // rank 2 with a higher cosine. Dedup must keep rank 0's position (fused order) but 0.95 as the
    // preserved score (Citation display uses max cosine across a chunk's question-vector hits).
    const { env } = build({
      matches: [
        { id: "c1#q2", score: 0.8 },
        { id: "c2", score: 0.75 },
        { id: "c1#q0", score: 0.95 },
      ],
      rows: [row("c1"), row("c2")],
    });
    const out = await retrieve(env, "q", { gameId: "g1" });
    expect(out.map((r) => r.chunk.id)).toEqual(["c1", "c2"]);
    expect(out.find((r) => r.chunk.id === "c1")?.score).toBe(0.95);
  });

  it("leaves plain (non-#q) ids unchanged by the dedupe (regression)", async () => {
    const { env } = build({
      matches: [
        { id: "c2", score: 0.9 },
        { id: "c1", score: 0.8 },
      ],
      rows: [row("c1"), row("c2")],
    });
    const out = await retrieve(env, "q", { gameId: "g1" });
    expect(out.map((r) => r.chunk.id)).toEqual(["c2", "c1"]);
    expect(out.find((r) => r.chunk.id === "c2")?.score).toBe(0.9);
    expect(out.find((r) => r.chunk.id === "c1")?.score).toBe(0.8);
  });

  it("drops matches below the grounding floor", async () => {
    const { env } = build({
      matches: [
        { id: "c1", score: RETRIEVAL_MIN_SCORE + 0.1 },
        { id: "c2", score: RETRIEVAL_MIN_SCORE - 0.1 },
      ],
      rows: [row("c1"), row("c2")],
    });
    const out = await retrieve(env, "q", { gameId: "g1" });
    expect(out.map((r) => r.chunk.id)).toEqual(["c1"]);
  });

  it("returns [] when every match is below the floor", async () => {
    const { env } = build({
      matches: [{ id: "c1", score: RETRIEVAL_MIN_SCORE - 0.01 }],
      rows: [row("c1")],
    });
    expect(await retrieve(env, "q", { gameId: "g1" })).toEqual([]);
  });

  it("hydrates from D1 and preserves score order through an identity rerank", async () => {
    const { env } = build({
      matches: [
        { id: "c2", score: 0.9 },
        { id: "c1", score: 0.8 },
      ],
      rows: [
        row("c1", { ordinal: 1, pageStart: 4, pageEnd: 5 }),
        row("c2", { ordinal: 2, gameName: "Catan", pageStart: 7, pageEnd: 7 }),
      ],
    });
    const out = await retrieve(env, "q", { gameId: "g1" });
    expect(out.map((r) => r.chunk.id)).toEqual(["c2", "c1"]);
    expect(out[0]).toMatchObject({
      chunk: { id: "c2", pageStart: 7, pageEnd: 7 },
      gameName: "Catan",
      score: 0.9,
    });
  });

  it("carries each chunk's document kind through for grounding labels", async () => {
    const { env } = build({
      matches: [
        { id: "c1", score: 0.9 },
        { id: "c2", score: 0.8 },
      ],
      rows: [
        row("c1", { documentTitle: "Base Game", documentKind: "base" }),
        row("c2", { documentTitle: "The Herb Witches", documentKind: "expansion" }),
      ],
    });
    const out = await retrieve(env, "q", { gameId: "g1" });
    expect(out.map((r) => r.documentKind)).toEqual(["base", "expansion"]);
  });

  it("skips a match that has no D1 row", async () => {
    const { env } = build({ matches: [{ id: "c1", score: 0.9 }], rows: [] });
    expect(await retrieve(env, "q", { gameId: "g1" })).toEqual([]);
  });

  it("scores a lone survivor through the default reranker (clef-2-rank, no single-survivor skip)", async () => {
    const { env, aiRun } = build({ matches: [{ id: "c1", score: 0.9 }], rows: [row("c1")] });
    const out = await retrieve(env, "q", { gameId: "g1" });
    expect(out.map((r) => r.chunk.id)).toEqual(["c1"]);
    expect(aiRun).toHaveBeenCalledWith(
      "@cf/cloudflare/clef-2",
      expect.objectContaining({ model: "clef-2" }),
    );
  });

  it("drops a bge-reranked passage that scores below the rerank gate", async () => {
    const { env } = build({
      matches: [
        { id: "c1", score: 0.9 },
        { id: "c2", score: 0.9 },
      ],
      rows: [row("c1"), row("c2")],
      rerank: () => [
        { id: 0, score: RERANK_MIN_SCORE + 0.1 },
        { id: 1, score: RERANK_MIN_SCORE - 0.1 },
      ],
    });
    const out = await retrieve(env, "q", { gameId: "g1", reranker: "bge" });
    expect(out.map((r) => r.chunk.id)).toEqual(["c1"]);
  });

  it("returns [] when every bge-reranked passage is below the gate", async () => {
    const { env } = build({
      matches: [{ id: "c1", score: 0.9 }],
      rows: [row("c1")],
      rerank: () => [{ id: 0, score: RERANK_MIN_SCORE - 0.01 }],
    });
    expect(await retrieve(env, "q", { gameId: "g1", reranker: "bge" })).toEqual([]);
  });

  it("lets a weak-cosine synonym match reach the bge reranker, which rescues it", async () => {
    // 0.40 is below the old 0.55 floor but above the new noise bound — proving the reranker,
    // not the cosine floor, is now the judge.
    const { env } = build({
      matches: [{ id: "c1", score: 0.4 }],
      rows: [row("c1")],
      rerank: () => [{ id: 0, score: RERANK_MIN_SCORE + 0.2 }],
    });
    const out = await retrieve(env, "q", { gameId: "g1", reranker: "bge" });
    expect(out.map((r) => r.chunk.id)).toEqual(["c1"]);
  });

  it("fuses a lexical-only hit (missed by the dense leg) into the reranker candidates", async () => {
    // c1 is the only dense hit; c2 surfaces solely from the BM25 leg. RRF must bring c2 into the
    // candidates hydrated + reranked, so a lexically-strong passage the dense leg ranked out still
    // reaches the final judge. (Identity rerank keeps fused order.)
    const { env } = build({
      matches: [{ id: "c1", score: 0.9 }],
      rows: [row("c1"), row("c2")],
      ftsIds: ["c2"],
    });
    const out = await retrieve(env, "q", { gameId: "g1" });
    expect(out.map((r) => r.chunk.id).toSorted()).toEqual(["c1", "c2"]);
    // A lexical-only hit had no dense cosine score, so its preserved score is 0.
    expect(out.find((r) => r.chunk.id === "c2")?.score).toBe(0);
  });

  it("scopes the lexical leg to the active Game (gameId bound into the BM25 SQL)", async () => {
    // The BM25 SQL is parameterized with d.game_id = gameId. Capture the SQL object the lexical leg
    // hands to .all() and assert the active Game id is among its bound params — proving the
    // both-legs-scoped guardrail, not just that the call returned the expected output.
    const { env } = build({
      matches: [{ id: "c1", score: 0.9 }],
      rows: [row("c1")],
      ftsIds: ["c1"],
    });
    const out = await retrieve(env, "how do I get out of jail", { gameId: "game-42" });
    expect(out.map((r) => r.chunk.id)).toEqual(["c1"]);
    expect(JSON.stringify(hoisted.lastAllArg)).toContain("game-42");
  });

  it("skips the lexical leg entirely in dense mode (lexical-only hit excluded)", async () => {
    // c1 is the only dense hit; c2 surfaces solely from the BM25 leg. In hybrid mode RRF would fuse
    // c2 in (see the test above); in dense mode the lexical leg is skipped, so c2 must NOT appear and
    // .all() is never called.
    const { env } = build({
      matches: [{ id: "c1", score: 0.9 }],
      rows: [row("c1"), row("c2")],
      ftsIds: ["c2"],
    });
    const out = await retrieve(env, "q", { gameId: "g1", mode: "dense" });
    expect(out.map((r) => r.chunk.id)).toEqual(["c1"]);
    expect(hoisted.lastAllArg).toBeNull();
  });

  it("degrades to dense-only when the lexical leg throws (no chunks_fts before migration 0004)", async () => {
    const { env } = build({
      matches: [{ id: "c1", score: 0.9 }],
      rows: [row("c1")],
      ftsThrows: true,
    });
    const out = await retrieve(env, "q", { gameId: "g1" });
    expect(out.map((r) => r.chunk.id)).toEqual(["c1"]);
  });

  it("returns [] when both legs are empty (out-of-scope refusal guardrail intact)", async () => {
    const { env } = build({ matches: [], rows: [], ftsIds: [] });
    expect(await retrieve(env, "q", { gameId: "g1" })).toEqual([]);
  });

  it("reranks against HyPE questions + prose when the chunk has questions (ADR 0009 D8)", async () => {
    // The reranker scores the user's player-phrasing against the rerank CONTEXT; prose alone tanks
    // on vocabulary mismatch (measured live 2026-07-04: Monopoly houses chunk scored 0.0036 vs the
    // 0.01 gate on "Do I need all properties before buying a house?", but 0.92 with its questions
    // prepended). Grounding/citations must still carry the untouched prose.
    const qs = JSON.stringify(["Do I need the whole color set before building houses?"]);
    const { env, aiRun } = build({
      matches: [
        { id: "c1", score: 0.9 },
        { id: "c2", score: 0.8 },
      ],
      rows: [row("c1", { hypeQuestions: qs }), row("c2")],
    });
    const out = await retrieve(env, "q", { gameId: "g1", reranker: "bge" });
    const rerankCall = aiRun.mock.calls.find(([model]) => model === RERANK_MODEL);
    expect(rerankCall).toBeDefined();
    const contexts =
      (rerankCall?.[1] as { contexts: { text: string }[] } | undefined)?.contexts ?? [];
    expect(contexts[0]?.text).toContain("Do I need the whole color set before building houses?");
    expect(contexts[0]?.text).toContain("text for c1");
    expect(contexts[1]?.text).toBe("text for c2"); // no questions -> prose only
    expect(out.find((r) => r.chunk.id === "c1")?.chunk.text).toBe("text for c1"); // citations untouched
  });

  it("falls back to prose-only rerank context on malformed hype_questions JSON", async () => {
    const { env, aiRun } = build({
      matches: [{ id: "c1", score: 0.9 }],
      rows: [row("c1", { hypeQuestions: "not valid json" })],
    });
    await retrieve(env, "q", { gameId: "g1", reranker: "bge" });
    const rerankCall = aiRun.mock.calls.find(([model]) => model === RERANK_MODEL);
    expect(rerankCall).toBeDefined();
    const contexts =
      (rerankCall?.[1] as { contexts: { text: string }[] } | undefined)?.contexts ?? [];
    expect(contexts[0]?.text).toBe("text for c1");
  });

  it("supports reranker='none' (skips reranker call and slices fused top-K)", async () => {
    const { env, aiRun } = build({
      matches: [
        { id: "c1", score: 0.9 },
        { id: "c2", score: 0.8 },
      ],
      rows: [row("c1"), row("c2")],
    });
    const res = await retrieveDetailed(env, "q", { gameId: "g1", reranker: "none" });
    expect(res.passages.map((p) => p.chunk.id)).toEqual(["c1", "c2"]);
    expect(aiRun).not.toHaveBeenCalledWith(RERANK_MODEL, expect.anything());
    expect(res.timings.totalMs).toBeGreaterThanOrEqual(0);
  });

  it("supports reranker='clef-flash' joint rerank + scope gate", async () => {
    hoisted.rows = [row("c1"), row("c2")];
    hoisted.ftsIds = [];
    hoisted.ftsThrows = false;
    const aiRun = vi.fn<(model: string) => Promise<unknown>>(async (model: string) => {
      if (model === "@cf/cloudflare/clef-flash") {
        return {
          answers: {
            p0: { score: 0.5 },
            p1: { score: 2.9 },
            answerable: { choice: "answerable", probabilities: { answerable: 0.95 } },
          },
        };
      }
      return { data: [[0.1, 0.2]] };
    });
    const env = {
      AI: { run: aiRun },
      RULES_IDX: {
        query: vi.fn(async () => ({
          matches: [
            { id: "c1", score: 0.9 },
            { id: "c2", score: 0.8 },
          ],
        })),
      },
    } as unknown as Env;
    const res = await retrieveDetailed(env, "q", { gameId: "g1", reranker: "clef-flash" });
    expect(res.passages.map((p) => p.chunk.id)).toEqual(["c2", "c1"]);
    expect(res.clefDecision?.answerable.option).toBe("answerable");

    // Unanswerable decision gates to empty passages.
    aiRun.mockImplementationOnce(async () => ({ data: [[0.1, 0.2]] }));
    aiRun.mockImplementationOnce(async () => ({
      answers: {
        p0: { score: 0.1 },
        p1: { score: 0.1 },
        answerable: { choice: "unanswerable", probabilities: { unanswerable: 0.9 } },
      },
    }));
    const gated = await retrieveDetailed(env, "best strategy?", {
      gameId: "g1",
      reranker: "clef-flash",
    });
    expect(gated.passages).toEqual([]);
    expect(gated.clefDecision?.answerable.option).toBe("unanswerable");
  });

  it("supports reranker='clef-2-rank' (ranks without hard-refusing on the gate)", async () => {
    hoisted.rows = [row("c1"), row("c2")];
    hoisted.ftsIds = [];
    hoisted.ftsThrows = false;
    const aiRun = vi.fn<(model: string) => Promise<unknown>>(async (model: string) => {
      if (model === "@cf/cloudflare/clef-2") {
        return {
          answers: {
            p0: { score: 0.4 },
            p1: { score: 2.8 },
            answerable: { choice: "unanswerable", probabilities: { unanswerable: 0.7 } },
          },
        };
      }
      return { data: [[0.1, 0.2]] };
    });
    const env = {
      AI: { run: aiRun },
      RULES_IDX: {
        query: vi.fn(async () => ({
          matches: [
            { id: "c1", score: 0.9 },
            { id: "c2", score: 0.8 },
          ],
        })),
      },
    } as unknown as Env;
    const res = await retrieveDetailed(env, "edge-case rule?", {
      gameId: "g1",
      reranker: "clef-2-rank",
    });
    expect(res.passages.map((p) => p.chunk.id)).toEqual(["c2", "c1"]);
    expect(res.clefDecision?.answerable.option).toBe("unanswerable");
  });

  it("supports reranker='bge+clef-flash' (bge ranks top-K, Clef gates)", async () => {
    hoisted.rows = [row("c1")];
    hoisted.ftsIds = [];
    hoisted.ftsThrows = false;
    const aiRun = vi.fn(async (model: string) => {
      if (model === RERANK_MODEL) return { response: [{ id: 0, score: 0.8 }] };
      if (model === "@cf/cloudflare/clef-flash") {
        return {
          answers: {
            answerable: { choice: "unanswerable", probabilities: { unanswerable: 0.85 } },
          },
        };
      }
      return { data: [[0.1, 0.2]] };
    });
    const env = {
      AI: { run: aiRun },
      RULES_IDX: {
        query: vi.fn(async () => ({ matches: [{ id: "c1", score: 0.9 }] })),
      },
    } as unknown as Env;
    const res = await retrieveDetailed(env, "who invented Catan?", {
      gameId: "g1",
      reranker: "bge+clef-flash",
    });
    expect(res.passages).toEqual([]);
    expect(res.clefDecision?.answerable.option).toBe("unanswerable");
    expect(aiRun).toHaveBeenCalledWith(RERANK_MODEL, expect.anything());
    expect(aiRun).toHaveBeenCalledWith("@cf/cloudflare/clef-flash", expect.anything());
  });
});
