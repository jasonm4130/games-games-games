import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_STARTERS } from "../shared/types";
import { clearStarterCacheForTests, useStarterQuestions } from "./useStarterQuestions";

beforeEach(() => {
  clearStarterCacheForTests();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useStarterQuestions", () => {
  it("fetches dynamic questions and serves repeat mounts from in-memory cache", async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({
        questions: ["How does Flip Three work?", "Do modifiers count?", "When do I bust?"],
        source: "llm",
        cached: true,
        generatedAt: "2026-12-21T00:00:00.000Z",
        expiresAt: "2027-01-20T00:00:00.000Z",
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const first = renderHook(() => useStarterQuestions("flip-7"));
    expect(first.result.current.loading).toBe(true);
    await waitFor(() => expect(first.result.current.loading).toBe(false));
    expect(first.result.current.questions).toEqual([
      "How does Flip Three work?",
      "Do modifiers count?",
      "When do I bust?",
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const second = renderHook(() => useStarterQuestions("flip-7"));
    expect(second.result.current.loading).toBe(false);
    expect(second.result.current.questions).toHaveLength(3);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("falls back to DEFAULT_STARTERS when fetch fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("boom", { status: 500 })),
    );
    const { result } = renderHook(() => useStarterQuestions("catan"));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.questions).toEqual([...DEFAULT_STARTERS]);
  });
});
