import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SpeakResult } from "../shared/types";
import { resetSharedAudioContextForTests } from "./audio";
import { useGoblinVoice } from "./useGoblinVoice";

class FakeAudio extends EventTarget {
  src: string;
  play = vi.fn(async () => undefined);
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
});
