import { describe, expect, it, vi } from "vitest";

import {
  clefRerankAndGate,
  clefScopeGate,
  parseChoiceAnswer,
  parseNoulAnswer,
  parseScoreAnswer,
} from "./clef";

describe("clef parsers", () => {
  it("parses numeric, object, and probability-weighted score answers", () => {
    expect(parseScoreAnswer(2.5)).toBe(2.5);
    expect(parseScoreAnswer({ score: 1.75 })).toBe(1.75);
    expect(parseScoreAnswer({ value: 2 })).toBe(2);
    expect(parseScoreAnswer({ probabilities: [0.1, 0.2, 0.3, 0.4] })).toBeCloseTo(2.0);
    expect(parseScoreAnswer(null)).toBe(0);
  });

  it("parses choice answers and falls back to argmax probabilities", () => {
    expect(
      parseChoiceAnswer({
        choice: "unanswerable",
        probabilities: { answerable: 0.1, partial: 0.1, unanswerable: 0.8 },
        confidence: 0.8,
      }),
    ).toEqual({
      option: "unanswerable",
      probabilities: { answerable: 0.1, partial: 0.1, unanswerable: 0.8 },
      confidence: 0.8,
    });
    expect(
      parseChoiceAnswer({
        probabilities: { answerable: 0.2, partial: 0.7, unanswerable: 0.1 },
      }).option,
    ).toBe("partial");
    expect(parseChoiceAnswer(undefined).option).toBe("answerable");
  });

  it("parses noul probabilities", () => {
    expect(parseNoulAnswer(0.83)).toBe(0.83);
    expect(parseNoulAnswer({ noul: 0.2 })).toBe(0.2);
    expect(parseNoulAnswer({ probability: 0.91 })).toBe(0.91);
    expect(parseNoulAnswer({ value: 0.5 })).toBe(0.5);
    expect(parseNoulAnswer({})).toBeUndefined();
  });
});

describe("clefRerankAndGate", () => {
  it("sorts candidates by expected score descending with stable RRF tie-breaking", async () => {
    const run = vi.fn(async () => ({
      answers: {
        p0: { score: 1.0 },
        p1: { score: 2.8 },
        p2: { score: 1.0 },
        p3: { score: 0.2 },
        answerable: {
          choice: "answerable",
          probabilities: { answerable: 0.9, partial: 0.08, unanswerable: 0.02 },
        },
      },
    }));
    const out = await clefRerankAndGate(
      { run },
      {
        model: "clef-flash",
        gameName: "Flip 7",
        query: "What happens if I draw a duplicate?",
        candidates: ["a", "b", "c", "d"],
        topK: 3,
      },
    );
    expect(run).toHaveBeenCalledWith(
      "@cf/cloudflare/clef-flash",
      expect.objectContaining({
        model: "clef-flash",
        state: expect.objectContaining({ game: "Flip 7" }),
      }),
    );
    expect(out.rankedIndices).toEqual([1, 0, 2]);
    expect(out.decision.answerable.option).toBe("answerable");
  });

  it("truncates long passages and handles empty candidate list", async () => {
    const empty = await clefRerankAndGate(
      { run: vi.fn() },
      {
        model: "clef-2",
        gameName: "The Mind",
        query: "q",
        candidates: [],
      },
    );
    expect(empty.rankedIndices).toEqual([]);
    expect(empty.decision.answerable.option).toBe("unanswerable");

    const run = vi.fn(async () => ({
      answers: { p0: { score: 2 }, answerable: { choice: "answerable", probabilities: {} } },
    }));
    await clefRerankAndGate(
      { run },
      {
        model: "clef-2",
        gameName: "The Mind",
        query: "q",
        candidates: ["x".repeat(2000)],
      },
    );
    const payload = (
      run.mock.calls[0] as unknown as [string, { state: { passages: { text: string }[] } }]
    )[1];
    expect(payload.state.passages[0]?.text.length).toBeLessThanOrEqual(900);
  });
});

describe("clefScopeGate", () => {
  it("asks needs_prior_context only when lastGroundedQuery is provided", async () => {
    const run = vi.fn(async () => ({
      answers: {
        answerable: { choice: "partial", probabilities: { partial: 0.7 } },
        needs_prior_context: { noul: 0.88 },
      },
    }));
    const res = await clefScopeGate(
      { run },
      {
        model: "clef-flash",
        gameName: "Catan",
        query: "what about 2 players?",
        passages: ["Catan is for 3-4 players."],
        lastGroundedQuery: "How many players can play?",
      },
    );
    expect(res.answerable.option).toBe("partial");
    expect(res.needsPriorContext).toBe(0.88);
    const call = (
      run.mock.calls[0] as unknown as [string, { questions: Record<string, unknown> }]
    )[1];
    expect(call.questions.needs_prior_context).toBeDefined();
  });
});
