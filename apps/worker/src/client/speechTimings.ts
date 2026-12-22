import type { SpeechTimings, SpeechTimingsResponse } from "../shared/types";

/** Waits between tries, about 17s in all: a long ruling takes a while to generate. */
const RETRY_DELAYS_MS = [300, 500, 1000, 2000, 3000, 4000, 6000];

/** The timings URL that belongs to a signed stream URL, or null for any other audio source. */
export function timingsUrlFor(src: string): string | null {
  return src.startsWith("/api/tts/stream?") ? src.replace("/stream?", "/timings?") : null;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done);
  });
}

/** One request: the timings, null for never, or "retry". */
async function request(url: string, signal: AbortSignal): Promise<SpeechTimings | null | "retry"> {
  try {
    const res = await fetch(url, { signal });
    // An expired token or a missing ruling will not get better.
    if (res.status >= 400 && res.status < 500) return null;
    if (!res.ok) return "retry";
    const body: SpeechTimingsResponse = await res.json();
    if (body.status === "ready") return body;
    return body.status === "none" ? null : "retry";
  } catch {
    // Network trouble or an abort: the retry budget and the signal decide.
    return "retry";
  }
}

/** Fetches a ruling's timings, retrying while they are not ready. Null when there will be none. */
export async function fetchSpeechTimings(
  url: string,
  signal: AbortSignal,
  attempt = 0,
): Promise<SpeechTimings | null> {
  if (signal.aborted) return null;
  const result = await request(url, signal);
  if (result !== "retry") return result;
  const delay = RETRY_DELAYS_MS[attempt];
  if (delay === undefined) return null;
  await sleep(delay, signal);
  return fetchSpeechTimings(url, signal, attempt + 1);
}
