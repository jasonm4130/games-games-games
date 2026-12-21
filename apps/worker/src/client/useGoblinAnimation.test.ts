import { describe, expect, it } from "vitest";

import { resolveGoblinFrame } from "./useGoblinAnimation";

describe("resolveGoblinFrame", () => {
  it("pins to the static state frame when reducedMotion is enabled", () => {
    expect(
      resolveGoblinFrame({
        state: "idle",
        reducedMotion: true,
        isPoked: true,
        voicePeak: true,
        hasLiveAudio: true,
        animatedKey: "idle:0:clear",
        animKey: "idle:0:clear",
        animatedFrame: "blink",
      }),
    ).toBe("idle");
    expect(
      resolveGoblinFrame({
        state: "speaking",
        reducedMotion: true,
        isPoked: false,
        voicePeak: true,
        hasLiveAudio: true,
        animatedKey: "speaking:0:clear",
        animKey: "speaking:0:clear",
        animatedFrame: "speaking-2",
      }),
    ).toBe("speaking");
  });

  it("shows wink while poked", () => {
    expect(
      resolveGoblinFrame({
        state: "thinking",
        reducedMotion: false,
        isPoked: true,
        voicePeak: false,
        hasLiveAudio: false,
        animatedKey: "thinking:1:poked",
        animKey: "thinking:1:poked",
        animatedFrame: "thinking-2",
      }),
    ).toBe("wink");
  });

  it("drives speaking mouth peaks from hysteresis-debounced voicePeak when live audio is active", () => {
    expect(
      resolveGoblinFrame({
        state: "speaking",
        reducedMotion: false,
        isPoked: false,
        voicePeak: true,
        hasLiveAudio: true,
        animatedKey: "speaking:0:clear",
        animKey: "speaking:0:clear",
        animatedFrame: "speaking",
      }),
    ).toBe("speaking-2");
    expect(
      resolveGoblinFrame({
        state: "speaking",
        reducedMotion: false,
        isPoked: false,
        voicePeak: false,
        hasLiveAudio: true,
        animatedKey: "speaking:0:clear",
        animKey: "speaking:0:clear",
        animatedFrame: "speaking-2",
      }),
    ).toBe("speaking");
  });

  it("falls back to animated speaking frames when live audio is inactive", () => {
    expect(
      resolveGoblinFrame({
        state: "speaking",
        reducedMotion: false,
        isPoked: false,
        voicePeak: true,
        hasLiveAudio: false,
        animatedKey: "speaking:0:clear",
        animKey: "speaking:0:clear",
        animatedFrame: "speaking-2",
      }),
    ).toBe("speaking-2");
    expect(
      resolveGoblinFrame({
        state: "speaking",
        reducedMotion: false,
        isPoked: false,
        voicePeak: true,
        hasLiveAudio: false,
        animatedKey: "idle:0:clear",
        animKey: "speaking:0:clear",
        animatedFrame: "blink",
      }),
    ).toBe("speaking");
  });

  it("ignores stale animatedFrame from a previous animKey", () => {
    expect(
      resolveGoblinFrame({
        state: "thinking",
        reducedMotion: false,
        isPoked: false,
        voicePeak: false,
        hasLiveAudio: false,
        animatedKey: "idle:0:clear",
        animKey: "thinking:0:clear",
        animatedFrame: "blink",
      }),
    ).toBe("thinking");
  });
});
