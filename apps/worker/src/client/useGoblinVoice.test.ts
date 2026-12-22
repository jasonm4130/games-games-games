import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SpeakResult } from "../shared/types";
import { resetSharedAudioContextForTests } from "./audio";
import { useGoblinVoice } from "./useGoblinVoice";

class FakeAudio extends EventTarget {
  src: string;
  play = vi.fn(async () => undefined);
  currentTime = 0;
  pause = vi.fn();
  load = vi.fn();
  constructor(src: string) {
    super();
    this.src = src;
    FakeAudio.instances.push(this);
  }
  removeAttribute(name: string) {
    if (name === "src") this.src = "";
  }
  static instances: FakeAudio[] = [];
}

/** A running audio context whose analyser hears a loud open vowel. */
class FakeAudioContext {
  state = "running";
  destination = {};
  createMediaElementSource() {
    return { connect: vi.fn(), disconnect: vi.fn() };
  }
  createAnalyser() {
    return {
      fftSize: 2048,
      get frequencyBinCount() {
        return this.fftSize / 2;
      },
      smoothingTimeConstant: 0.8,
      context: { sampleRate: 48_000 },
      connect: vi.fn(),
      getByteTimeDomainData: (out: Uint8Array) => out.fill(200),
      getFloatFrequencyData: (out: Float32Array) => {
        const hz = 48_000 / 2 / out.length;
        out.forEach((_, bin) => {
          out[bin] = bin * hz >= 520 && bin * hz <= 1300 ? -28 : -90;
        });
      },
    };
  }
}

beforeEach(() => {
  FakeAudio.instances = [];
  resetSharedAudioContextForTests();
  vi.stubGlobal("Audio", FakeAudio);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ status: "none" })),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("useGoblinVoice", () => {
  it("plays a signed streaming URL and toggles off when clicked again", async () => {
    const speak = vi.fn(async (): Promise<SpeakResult> => ({
      ok: true,
      url: "/api/tts/stream?token=t1",
    }));
    const { result } = renderHook(() => useGoblinVoice(speak));

    act(() => result.current.toggle("m1"));
    await waitFor(() => expect(result.current.speakingId).toBe("m1"));
    expect(FakeAudio.instances[0]?.src).toBe("/api/tts/stream?token=t1");
    expect(result.current.amplitude.get()).toBe(0);
    expect(result.current.voicePeak).toBe(false);
    expect(result.current.hasLiveAudio).toBe(false);
    expect(speak).toHaveBeenCalledTimes(1);

    act(() => result.current.toggle("m1"));
    expect(result.current.speakingId).toBeNull();
    expect(result.current.amplitude.get()).toBe(0);
    expect(result.current.voicePeak).toBe(false);
    expect(result.current.hasLiveAudio).toBe(false);
    expect(FakeAudio.instances[0]?.pause).toHaveBeenCalled();
  });

  it("reports null for the mouth when the playing voice cannot be analysed", async () => {
    vi.stubGlobal("AudioContext", undefined);
    const speak = vi.fn(async (): Promise<SpeakResult> => ({ ok: true, url: "/voice" }));
    const { result } = renderHook(() => useGoblinVoice(speak));
    act(() => result.current.toggle("m1"));
    await waitFor(() => expect(result.current.speakingId).toBe("m1"));
    expect(result.current.mouth.get()).toBeNull();
  });

  it("shapes the mouth from the voice and closes it the moment playback ends", async () => {
    vi.stubGlobal("AudioContext", FakeAudioContext);
    const speak = vi.fn(async (): Promise<SpeakResult> => ({ ok: true, url: "/voice" }));
    const { result } = renderHook(() => useGoblinVoice(speak));
    act(() => result.current.toggle("m1"));
    await waitFor(() => expect(result.current.mouth.get()?.open).toBeGreaterThan(0.6));

    act(() => {
      FakeAudio.instances[0]?.dispatchEvent(new Event("ended"));
      expect(result.current.mouth.get()).toMatchObject({ open: 0, closed: 1 });
    });
    expect(result.current.speakingId).toBeNull();
  });

  it("reuses the cached streaming URL within the 50s TTL and refetches after expiry", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const speak = vi.fn(async (): Promise<SpeakResult> => ({
      ok: true,
      url: "/api/tts/stream?token=t1",
    }));
    const { result } = renderHook(() => useGoblinVoice(speak));

    act(() => result.current.toggle("m1"));
    await waitFor(() => expect(result.current.speakingId).toBe("m1"));
    act(() => result.current.stop());

    // Within 50s — cache hit, no extra RPC.
    vi.advanceTimersByTime(30_000);
    act(() => result.current.toggle("m1"));
    await waitFor(() => expect(result.current.speakingId).toBe("m1"));
    expect(speak).toHaveBeenCalledTimes(1);

    // Past 50s — expired, refetch.
    act(() => result.current.stop());
    vi.advanceTimersByTime(25_000);
    act(() => result.current.toggle("m1"));
    await waitFor(() => expect(result.current.speakingId).toBe("m1"));
    expect(speak).toHaveBeenCalledTimes(2);
  });

  it("drops stale in-flight speak responses when the user switches tracks", async () => {
    let resolveFirst: ((r: SpeakResult) => void) | undefined;
    const speak = vi.fn((id: string) => {
      if (id === "m1") {
        return new Promise<SpeakResult>((resolve) => {
          resolveFirst = resolve;
        });
      }
      return Promise.resolve<SpeakResult>({ ok: true, url: "/api/tts/stream?token=m2" });
    });

    const { result } = renderHook(() => useGoblinVoice(speak));
    act(() => result.current.toggle("m1"));
    act(() => result.current.toggle("m2"));

    await waitFor(() => expect(result.current.speakingId).toBe("m2"));
    await act(async () => {
      resolveFirst?.({ ok: true, url: "/api/tts/stream?token=m1" });
    });

    expect(result.current.speakingId).toBe("m2");
    expect(FakeAudio.instances).toHaveLength(1);
    expect(FakeAudio.instances[0]?.src).toBe("/api/tts/stream?token=m2");
  });

  it("sets errorId when speak returns ok: false", async () => {
    const speak = vi.fn(async (): Promise<SpeakResult> => ({ ok: false, reason: "rate limit" }));
    const { result } = renderHook(() => useGoblinVoice(speak));

    act(() => result.current.toggle("m1"));
    await waitFor(() => expect(result.current.errorId).toBe("m1"));
    expect(result.current.loadingId).toBeNull();
    expect(result.current.speakingId).toBeNull();
  });

  describe("speech timings", () => {
    const speak = async (id: string): Promise<SpeakResult> => ({
      ok: true,
      url: `/api/tts/stream?token=${id}`,
    });
    // A long "f": only the timings can produce a tuck.
    const ready = () =>
      Response.json({ status: "ready", chars: ["f"], startsMs: [0], endsMs: [5000] });

    it("drives the lips from timings alone when the audio cannot be analysed", async () => {
      vi.stubGlobal("AudioContext", undefined);
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(Response.json({ status: "pending" }, { status: 202 }))
        .mockImplementation(async () => ready());
      vi.stubGlobal("fetch", fetchMock);
      const { result } = renderHook(() => useGoblinVoice(speak));

      act(() => result.current.toggle("m1"));
      await waitFor(() => expect(result.current.speakingId).toBe("m1"));
      expect(result.current.mouth.get()).toBeNull();
      FakeAudio.instances[0]!.currentTime = 1;
      await waitFor(() => expect(result.current.mouth.get()?.tuck).toBeCloseTo(1), {
        timeout: 2000,
      });
      expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/tts/timings?token=m1");

      act(() => result.current.stop());
      expect(result.current.mouth.get()).toMatchObject({ tuck: 0, closed: 1 });
    });

    it("cross-fades from the spectral shape to the timed one", async () => {
      vi.stubGlobal("AudioContext", FakeAudioContext);
      let deliver: (r: Response) => void = () => {};
      vi.stubGlobal(
        "fetch",
        vi.fn(() => new Promise<Response>((resolve) => (deliver = resolve))),
      );
      const { result } = renderHook(() => useGoblinVoice(speak));
      act(() => result.current.toggle("m1"));
      await waitFor(() => expect(result.current.mouth.get()?.open).toBeGreaterThan(0.6));
      expect(result.current.mouth.get()?.tuck).toBe(0);

      const tucks: number[] = [];
      const unsubscribe = result.current.mouth.on("change", (m) => tucks.push(m?.tuck ?? 0));
      await act(async () => deliver(ready()));
      await waitFor(() => expect(result.current.mouth.get()?.tuck).toBeCloseTo(1));
      unsubscribe();
      expect(tucks.some((v) => v > 0 && v < 0.9)).toBe(true);
    });

    it("aborts the fetch on switching and ignores its late answer", async () => {
      vi.stubGlobal("AudioContext", undefined);
      const signals: AbortSignal[] = [];
      let deliverFirst: (r: Response) => void = () => {};
      vi.stubGlobal(
        "fetch",
        vi.fn((_url: string, init: { signal: AbortSignal }) => {
          signals.push(init.signal);
          return new Promise<Response>((resolve) => {
            if (signals.length === 1) deliverFirst = resolve;
          });
        }),
      );
      const { result } = renderHook(() => useGoblinVoice(speak));
      act(() => result.current.toggle("m1"));
      await waitFor(() => expect(result.current.speakingId).toBe("m1"));
      act(() => result.current.toggle("m2"));
      await waitFor(() => expect(result.current.speakingId).toBe("m2"));
      expect(signals.map((s) => s.aborted)).toEqual([true, false]);

      await act(async () => deliverFirst(ready()));
      await act(() => new Promise((r) => setTimeout(r, 50)));
      expect(result.current.mouth.get()).toBeNull();

      act(() => result.current.stop());
      expect(signals[1]?.aborted).toBe(true);
    });
  });
});
