import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChunkInput } from "worker/shared/types";
import {
  buildChunkInsertSql,
  expandChunkIdsWithQuestionSuffixes,
  HYPE_QUESTIONS_PER_CHUNK,
  hypeQuestions,
  mapWithConcurrency,
  parseHypeQuestions,
} from "./ingest";

function chunk(text: string, headingPath: string | null = null): ChunkInput {
  return { text, embedText: text, pageStart: null, pageEnd: null, headingPath, isTable: false };
}

const jsonResponse = (body: string) =>
  new Response(JSON.stringify({ choices: [{ message: { content: body } }] }), { status: 200 });

describe("parseHypeQuestions", () => {
  it("parses a clean JSON array", () => {
    expect(parseHypeQuestions('["a?", "b?"]')).toEqual(["a?", "b?"]);
  });

  it("tolerates surrounding prose / code fences", () => {
    expect(parseHypeQuestions('Sure, here:\n```json\n["a?", "b?"]\n```')).toEqual(["a?", "b?"]);
  });

  it("returns null for malformed JSON", () => {
    expect(parseHypeQuestions("not json at all")).toBeNull();
    expect(parseHypeQuestions('["a?", ')).toBeNull();
  });

  it("returns null for a non-array or all-empty array", () => {
    expect(parseHypeQuestions('{"a": 1}')).toBeNull();
    expect(parseHypeQuestions("[]")).toBeNull();
    expect(parseHypeQuestions('["", "  "]')).toBeNull();
  });

  it("drops non-string/empty entries and caps at HYPE_QUESTIONS_PER_CHUNK", () => {
    const valid = Array.from({ length: HYPE_QUESTIONS_PER_CHUNK + 3 }, (_, i) => `q${i}?`);
    const raw = JSON.stringify(["", 3, ...valid]);
    const result = parseHypeQuestions(raw);
    expect(result).toEqual(valid.slice(0, HYPE_QUESTIONS_PER_CHUNK));
    expect(result).toHaveLength(HYPE_QUESTIONS_PER_CHUNK);
  });
});

describe("expandChunkIdsWithQuestionSuffixes", () => {
  it("expands each id into itself plus #q0..#q{n-1}", () => {
    expect(expandChunkIdsWithQuestionSuffixes(["a"], 5)).toEqual([
      "a",
      "a#q0",
      "a#q1",
      "a#q2",
      "a#q3",
      "a#q4",
    ]);
  });

  it("expands multiple ids independently at the default (current constant) suffix count", () => {
    const result = expandChunkIdsWithQuestionSuffixes(["a", "b"]);
    expect(result).toHaveLength(2 * (1 + HYPE_QUESTIONS_PER_CHUNK));
    expect(result[0]).toBe("a");
    expect(result).toContain(`a#q${HYPE_QUESTIONS_PER_CHUNK - 1}`);
    expect(result).toContain("b#q0");
    expect(result).not.toContain(`a#q${HYPE_QUESTIONS_PER_CHUNK}`);
  });

  it("returns [] for []", () => {
    expect(expandChunkIdsWithQuestionSuffixes([])).toEqual([]);
  });
});

describe("buildChunkInsertSql", () => {
  const chunks = [chunk("first chunk text"), chunk("second chunk text", "Setup > Board")];
  const ids = ["id-1", "id-2"];

  it("writes hype_questions as a JSON array when present", () => {
    const sql = buildChunkInsertSql(chunks, ids, "doc-1", [], [["how many players?", "how long?"]]);
    expect(sql).toContain(JSON.stringify(["how many players?", "how long?"]).replace(/'/g, "''"));
  });

  it("writes NULL hype_questions when absent (no --hype)", () => {
    const sql = buildChunkInsertSql(chunks, ids, "doc-1", [], []);
    const rows = sql.split("\n");
    for (const row of rows) {
      expect(row.trim().endsWith("NULL);")).toBe(true);
    }
  });

  it("writes NULL hype_questions for a chunk whose generation returned an empty array", () => {
    const sql = buildChunkInsertSql(chunks, ids, "doc-1", [], [[], ["q1"]]);
    const rows = sql.split("\n");
    expect(rows[0].trim().endsWith("NULL);")).toBe(true);
    expect(rows[1]).toContain(JSON.stringify(["q1"]));
  });

  it("still writes the blurb column unaffected by hype_questions (regression)", () => {
    const sql = buildChunkInsertSql(chunks, ids, "doc-1", ["a blurb"], []);
    expect(sql).toContain("'a blurb'");
  });
});

describe("hypeQuestions", () => {
  // fetchWithRetry only sleeps on a retryable (429/5xx) status; every mock here resolves 200, so
  // it always returns on the first attempt with no backoff wait — the default retry options are
  // fine and hypeQuestions' signature stays an exact mirror of contextualBlurbs' (doc, chunks).
  beforeEach(() => {
    vi.stubEnv("MOONSHOT_API_KEY", "test-key");
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("returns parsed questions per chunk on a clean response", async () => {
    const questions = ["how many players?", "how long?", "what age?", "how to win?", "setup?"];
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(JSON.stringify(questions)));
    vi.stubGlobal("fetch", fetchMock);
    const result = await hypeQuestions("doc text", [chunk("a chunk")]);
    expect(result).toEqual([questions]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("steers the prompt to cover the meta-question class", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse('["q1","q2","q3","q4","q5"]'));
    vi.stubGlobal("fetch", fetchMock);
    await hypeQuestions("doc text", [chunk("4 players, ages 10+, 45 min")]);
    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    const system = body.messages[0].content as string;
    expect(system).toMatch(/player/i);
    expect(system).toMatch(/playtime|play time|min/i);
    expect(system).toMatch(/age/i);
    expect(system).toMatch(/component/i);
    expect(system).toMatch(/win/i);
  });

  it("sends the document in a byte-identical system message across chunks (prefix cache)", async () => {
    // A fresh Response per call — a Response body can only be read once, and this exercises two
    // chunk calls that each read the mock's json().
    const fetchMock = vi.fn().mockImplementation(() => jsonResponse('["q1","q2","q3","q4","q5"]'));
    vi.stubGlobal("fetch", fetchMock);
    await hypeQuestions("doc text", [chunk("chunk one"), chunk("chunk two")]);
    const system1 = JSON.parse(fetchMock.mock.calls[0][1].body as string).messages[0].content;
    const system2 = JSON.parse(fetchMock.mock.calls[1][1].body as string).messages[0].content;
    expect(system1).toBe(system2);
  });

  it("retries malformed JSON via the existing backoff, then succeeds", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse("not json"))
      .mockResolvedValueOnce(jsonResponse('["q1","q2","q3","q4","q5"]'));
    vi.stubGlobal("fetch", fetchMock);
    const result = await hypeQuestions("doc text", [chunk("a chunk")]);
    expect(result).toEqual([["q1", "q2", "q3", "q4", "q5"]]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("fails loudly after exhausting parse retries on persistently malformed JSON", async () => {
    // A fresh Response per retry attempt — see the byte-identical-system-message test above.
    const fetchMock = vi.fn().mockImplementation(() => jsonResponse("still not json"));
    vi.stubGlobal("fetch", fetchMock);
    await expect(hypeQuestions("doc text", [chunk("a chunk")])).rejects.toThrow(/json/i);
    expect(fetchMock.mock.calls.length).toBeGreaterThan(1);
  });

  it("propagates a permanent HTTP error without exhausting parse retries", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("nope", { status: 400 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(hypeQuestions("doc text", [chunk("a chunk")])).rejects.toThrow(/400/);
  });
});

describe("mapWithConcurrency", () => {
  it("preserves input order even when later items resolve first", async () => {
    const delays = [30, 0, 15];
    const result = await mapWithConcurrency(delays, 3, async (ms, i) => {
      await new Promise((r) => setTimeout(r, ms));
      return `item-${i}`;
    });
    expect(result).toEqual(["item-0", "item-1", "item-2"]);
  });

  it("never exceeds the in-flight limit", async () => {
    let inFlight = 0;
    let peak = 0;
    await mapWithConcurrency(
      Array.from({ length: 20 }, (_, i) => i),
      6,
      async () => {
        inFlight++;
        peak = Math.max(peak, inFlight);
        await new Promise((r) => setTimeout(r, 5));
        inFlight--;
      },
    );
    expect(peak).toBeLessThanOrEqual(6);
    expect(peak).toBeGreaterThan(1);
  });
});
