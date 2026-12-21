import { useEffect, useState } from "react";

import { DEFAULT_STARTERS, type StarterQuestionsResponse } from "../shared/types";

const starterCache = new Map<string, string[]>();

/** Test-only helper to clear the in-memory starter question cache between cases. */
export function clearStarterCacheForTests(): void {
  starterCache.clear();
}

export interface StarterQuestionsState {
  questions: string[];
  loading: boolean;
}

/**
 * Fetch long-TTL dynamic starter questions for a game from `GET /api/games/:id/starters`.
 * Cached in memory per game id for the browser session; falls back to `DEFAULT_STARTERS`
 * on network or HTTP errors.
 */
export function useStarterQuestions(gameId: string): StarterQuestionsState {
  const [state, setState] = useState<{ gameId: string; questions: string[]; loading: boolean }>(
    () => {
      const hit = starterCache.get(gameId);
      return hit
        ? { gameId, questions: hit, loading: false }
        : { gameId, questions: [], loading: true };
    },
  );

  useEffect(() => {
    if (starterCache.has(gameId)) return undefined;

    const controller = new AbortController();

    const load = async () => {
      try {
        const res = await fetch(`/api/games/${encodeURIComponent(gameId)}/starters`, {
          signal: controller.signal,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data: Partial<StarterQuestionsResponse> = await res.json();
        const questions =
          Array.isArray(data.questions) &&
          data.questions.length > 0 &&
          data.questions.every((q) => typeof q === "string")
            ? data.questions
            : [...DEFAULT_STARTERS];
        starterCache.set(gameId, questions);
        if (!controller.signal.aborted) {
          setState({ gameId, questions, loading: false });
        }
      } catch {
        if (!controller.signal.aborted) {
          setState({ gameId, questions: [...DEFAULT_STARTERS], loading: false });
        }
      }
    };

    void load();
    return () => {
      controller.abort();
    };
  }, [gameId]);

  if (state.gameId !== gameId) {
    const hit = starterCache.get(gameId);
    return hit ? { questions: hit, loading: false } : { questions: [], loading: true };
  }
  return { questions: state.questions, loading: state.loading };
}
