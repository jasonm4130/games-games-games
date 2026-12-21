import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const dbAllMock = vi.hoisted(() => vi.fn());
vi.mock("./db", () => ({ db: () => ({ all: dbAllMock }) }));
vi.mock("./agent", () => ({
  RulesAgent: function MockRulesAgent() {},
  MAX_OUTPUT_TOKENS: 600,
}));
vi.mock("./rag/retrieve", () => ({ retrieve: vi.fn(), retrieveDetailed: vi.fn() }));
vi.mock("ai", () => ({ generateText: vi.fn() }));
vi.mock("workers-ai-provider", () => ({ createWorkersAI: () => (model: string) => ({ model }) }));

import app from "./index";
import { GENERATION_MODEL } from "./rag/models";
import {
  parseHypeQuestionsColumn,
  parseStarterResponse,
  sampleEvenly,
  STARTER_DEFAULT_FALLBACK_TTL_MS,
  STARTER_HYPE_FALLBACK_TTL_MS,
  STARTER_TTL_MS,
  starterCacheKey,
} from "./starters";

function makeBucket() {
  const store = new Map<string, string>();
  return {
    store,
    get: vi.fn(async (key: string) => {
      const val = store.get(key);
      if (val === undefined) return null;
      return { json: async () => JSON.parse(val) };
    }),
    put: vi.fn(async (key: string, body: string) => {
      store.set(key, body);
    }),
  };
}

function makeEnv(bucket: ReturnType<typeof makeBucket>, aiRun = vi.fn()): Env {
  return {
    RULEBOOKS: bucket,
    AI: { run: aiRun },
    DB: {},
  } as unknown as Env;
}

beforeEach(() => {
  dbAllMock.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("starters pure helpers", () => {
  it("builds stable encoded R2 cache keys", () => {
    expect(starterCacheKey("flip 7/base")).toBe("starters/flip%207%2Fbase.json");
  });

  it("parses valid hype_questions JSON and rejects malformed values", () => {
    expect(parseHypeQuestionsColumn('["How do I win?", "  ", 42, "What is Flip 3?"]')).toEqual([
      "How do I win?",
      "What is Flip 3?",
    ]);
    expect(parseHypeQuestionsColumn("not-json")).toEqual([]);
    expect(parseHypeQuestionsColumn(null)).toEqual([]);
  });

  it("samples evenly across a list while preserving endpoints", () => {
    expect(sampleEvenly(["a", "b", "c", "d", "e"], 3)).toEqual(["a", "c", "e"]);
    expect(sampleEvenly(["a", "b"], 5)).toEqual(["a", "b"]);
    expect(sampleEvenly(["a", "b", "c"], 1)).toEqual(["a"]);
    expect(sampleEvenly([], 4)).toEqual([]);
  });

  it("parses JSON arrays tolerating code fences, filters invalid entries, and caps at 4", () => {
    const raw =
      '```json\n["Too short?", "How do I score the x2 multiplier card?", "how do i score the x2 multiplier card?", "Missing question mark", "What happens on a second Second Chance?", "How does Flip Three resolve immediately?", "Do modifier cards count toward Flip 7?", "Fifth valid question should be dropped?"]\n```';
    expect(parseStarterResponse(raw)).toEqual([
      "How do I score the x2 multiplier card?",
      "What happens on a second Second Chance?",
      "How does Flip Three resolve immediately?",
      "Do modifier cards count toward Flip 7?",
    ]);
    expect(parseStarterResponse("completely invalid")).toEqual([]);
  });
});

describe("GET /api/games/:id/starters", () => {
  it("returns 404 when the game does not exist", async () => {
    dbAllMock.mockResolvedValueOnce([]);
    const bucket = makeBucket();
    const res = await app.request("/api/games/missing/starters", {}, makeEnv(bucket));
    expect(res.status).toBe(404);
  });

  it("serves a cached R2 HIT without calling Workers AI", async () => {
    const future = new Date(Date.now() + 60_000).toISOString();
    const generatedAt = new Date().toISOString();
    const bucket = makeBucket();
    bucket.store.set(
      starterCacheKey("g-hit"),
      JSON.stringify({
        fingerprint: "2:2026-12-20",
        questions: [
          "How many players can play?",
          "What triggers the end of round?",
          "How does scoring work?",
        ],
        source: "llm",
        generatedAt,
        expiresAt: future,
      }),
    );
    dbAllMock.mockResolvedValueOnce([
      { id: "g-hit", name: "Flip 7", docCount: 2, latestIngest: "2026-12-20" },
    ]);
    const aiRun = vi.fn();
    const res = await app.request("/api/games/g-hit/starters", {}, makeEnv(bucket, aiRun));
    expect(res.status).toBe(200);
    expect(res.headers.get("x-starters-cache")).toBe("HIT");
    expect(res.headers.get("x-starters-source")).toBe("llm");
    expect(aiRun).not.toHaveBeenCalled();
    const body = await res.json<{ cached: boolean; source: string; questions: string[] }>();
    expect(body.cached).toBe(true);
    expect(body.source).toBe("llm");
    expect(body.questions).toHaveLength(3);
  });

  it("regenerates on fingerprint mismatch and writes a 30-day LLM cache entry", async () => {
    const now = Date.parse("2026-12-21T00:00:00.000Z");
    vi.useFakeTimers({ now });
    const bucket = makeBucket();
    bucket.store.set(
      starterCacheKey("g-stale"),
      JSON.stringify({
        fingerprint: "1:2026-12-01",
        questions: ["Old question one?", "Old question two?", "Old question three?"],
        source: "llm",
        generatedAt: "2026-12-01T00:00:00.000Z",
        expiresAt: "2027-01-01T00:00:00.000Z",
      }),
    );
    dbAllMock
      .mockResolvedValueOnce([
        { id: "g-stale", name: "Flip 7", docCount: 2, latestIngest: "2026-12-20" },
      ])
      .mockResolvedValueOnce([
        {
          hypeQuestions: JSON.stringify([
            "How does Flip Three work?",
            "When do I bust on duplicate numbers?",
          ]),
          headingPath: "Scoring",
        },
      ]);
    const aiRun = vi.fn(async () => ({
      choices: [
        {
          message: {
            content: JSON.stringify([
              "How does the x2 multiplier combine with plus cards?",
              "What happens if I draw a second Second Chance?",
              "Do modifier cards count toward Flip 7?",
              "How does Flip Three resolve with Freeze?",
            ]),
          },
        },
      ],
    }));
    const res = await app.request("/api/games/g-stale/starters", {}, makeEnv(bucket, aiRun));
    expect(res.status).toBe(200);
    expect(res.headers.get("x-starters-cache")).toBe("MISS");
    expect(res.headers.get("x-starters-source")).toBe("llm");
    expect(aiRun).toHaveBeenCalledWith(GENERATION_MODEL, expect.any(Object));
    const body = await res.json<{
      cached: boolean;
      source: string;
      expiresAt: string;
      questions: string[];
    }>();
    expect(body.cached).toBe(false);
    expect(Date.parse(body.expiresAt) - now).toBe(STARTER_TTL_MS);
    expect(bucket.put).toHaveBeenCalledOnce();
  });

  it("falls back to HyPE questions (1-day TTL) when Workers AI fails", async () => {
    const now = Date.parse("2026-12-21T00:00:00.000Z");
    vi.useFakeTimers({ now });
    const bucket = makeBucket();
    dbAllMock
      .mockResolvedValueOnce([
        { id: "g-hype", name: "The Mind", docCount: 1, latestIngest: "2026-12-20" },
      ])
      .mockResolvedValueOnce([
        {
          hypeQuestions: JSON.stringify([
            "How many lives do 3 players start with?",
            "What happens if a card is played out of order?",
            "When can players throw a shuriken star?",
          ]),
          headingPath: "Setup",
        },
      ]);
    const aiRun = vi.fn(async () => {
      throw new Error("AI unavailable");
    });
    const res = await app.request("/api/games/g-hype/starters", {}, makeEnv(bucket, aiRun));
    expect(res.status).toBe(200);
    expect(res.headers.get("x-starters-source")).toBe("hype");
    const body = await res.json<{ source: string; expiresAt: string }>();
    expect(body.source).toBe("hype");
    expect(Date.parse(body.expiresAt) - now).toBe(STARTER_HYPE_FALLBACK_TTL_MS);
  });

  it("falls back to DEFAULT_STARTERS (1-hour TTL) when there are no HyPE questions", async () => {
    const now = Date.parse("2026-12-21T00:00:00.000Z");
    vi.useFakeTimers({ now });
    const bucket = makeBucket();
    dbAllMock
      .mockResolvedValueOnce([{ id: "g-empty", name: "Blank Game", docCount: 0, latestIngest: "" }])
      .mockResolvedValueOnce([]);
    const res = await app.request("/api/games/g-empty/starters", {}, makeEnv(bucket));
    expect(res.status).toBe(200);
    expect(res.headers.get("x-starters-source")).toBe("default");
    const body = await res.json<{ source: string; expiresAt: string; questions: string[] }>();
    expect(body.source).toBe("default");
    expect(Date.parse(body.expiresAt) - now).toBe(STARTER_DEFAULT_FALLBACK_TTL_MS);
    expect(body.questions).toHaveLength(3);
  });

  it("coalesces concurrent cold misses for the same game", async () => {
    const bucket = makeBucket();
    let resolveAi: ((val: unknown) => void) | undefined;
    const aiPromise = new Promise((resolve) => {
      resolveAi = resolve;
    });
    dbAllMock
      .mockResolvedValueOnce([
        { id: "g-race", name: "Catan", docCount: 1, latestIngest: "2026-12-20" },
      ])
      .mockResolvedValueOnce([
        { id: "g-race", name: "Catan", docCount: 1, latestIngest: "2026-12-20" },
      ])
      .mockResolvedValueOnce([
        { hypeQuestions: JSON.stringify(["What happens on a 7?"]), headingPath: "Robber" },
      ]);
    const aiRun = vi.fn(async () => aiPromise);
    const env = makeEnv(bucket, aiRun);

    const p1 = app.request("/api/games/g-race/starters", {}, env);
    const p2 = app.request("/api/games/g-race/starters", {}, env);
    await new Promise((resolve) => setTimeout(resolve, 10));
    resolveAi?.({
      response: JSON.stringify([
        "What happens when a 7 is rolled?",
        "How do you break a tie for Longest Road?",
        "When can you trade with the bank at 4 to 1?",
      ]),
    });

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(aiRun).toHaveBeenCalledTimes(1);
  });
});
