import { afterEach, expect, it, vi } from "vitest";

import { fetchSpeechTimings } from "./speechTimings";

afterEach(() => vi.unstubAllGlobals());

it("gives up at once when aborted mid-request, without waiting for a retry", async () => {
  const abort = new AbortController();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      abort.abort();
      throw new DOMException("aborted", "AbortError");
    }),
  );
  const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
  expect(await fetchSpeechTimings("/x", abort.signal)).toBeNull();
  expect(setTimeoutSpy).not.toHaveBeenCalled();
  setTimeoutSpy.mockRestore();
});
