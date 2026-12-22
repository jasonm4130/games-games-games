import { describe, expect, it } from "vitest";

import { MOUTH_REST } from "./goblinSpeech";
import { fetchSpeechTimings, timingsUrlFor } from "./speechTimings";
import { buildVisemeTimeline, LEAD_S, sampleVisemes } from "./visemes";

/** Each character lasts `ms`. */
function timeline(text: string, ms = 100) {
  const chars = Array.from(text);
  return buildVisemeTimeline({
    chars,
    startsMs: chars.map((_, i) => i * ms),
    endsMs: chars.map((_, i) => (i + 1) * ms),
  });
}

/** The shape while the sound spanning `from..to` seconds is at its middle. */
const mid = (text: string, from: number, to: number) =>
  sampleVisemes(timeline(text, 200), (from + to) / 2 - LEAD_S);

describe("visemes", () => {
  it.each([
    ["f", "tuck"],
    ["v", "tuck"],
    ["ph", "tuck"],
    ["th", "tongue"],
    ["l", "tongue"],
    ["n", "tongue"],
    ["s", "hiss"],
    ["sh", "hiss"],
    ["ch", "hiss"],
    ["a", "open"],
    ["ee", "wide"],
    ["oo", "round"],
    ["wh", "round"],
    ["m", "closed"],
  ] as const)("shapes %s with %s", (text, channel) => {
    expect(mid(text, 0, text.length * 0.2)[channel]).toBeGreaterThan(0.6);
  });

  it("plays ou and ow as two shapes", () => {
    for (const pair of ["ou", "ow"]) {
      expect(mid(pair, 0, 0.2).open).toBeGreaterThan(mid(pair, 0.2, 0.4).open);
      expect(mid(pair, 0.2, 0.4).round).toBeGreaterThan(0.8);
    }
  });

  it("rounds the o of words like you, move and two", () => {
    expect(mid("you", 0.2, 0.6).round).toBeGreaterThan(0.8);
    expect(mid("move", 0.2, 0.4).round).toBeGreaterThan(0.8);
    expect(mid("two", 0.4, 0.6).round).toBeGreaterThan(0.8);
    expect(mid("out", 0, 0.2).open).toBeGreaterThan(0.6);
  });

  it("merges digraphs, doubled letters and a silent final e", () => {
    expect(timeline("ck")).toHaveLength(1);
    expect(timeline("ng")).toHaveLength(1);
    expect(timeline("ss")).toHaveLength(1);
    expect(timeline("dice")).toHaveLength(3);
    expect(timeline("dice").at(-1)?.end).toBeCloseTo(0.4);
    expect(timeline("the")).toHaveLength(2);
  });

  it("closes on punctuation, long pauses and after the end, but not between words", () => {
    expect(mid("a.", 0.2, 0.4).closed).toBeGreaterThan(0.6);
    expect(mid("a a", 0.2, 0.4).closed).toBeGreaterThan(0.6);
    expect(sampleVisemes(timeline("a a", 80), 0.12 - LEAD_S).closed).toBe(0);
    expect(sampleVisemes(timeline("a"), 2)).toEqual({ ...MOUTH_REST, closed: 1 });
  });

  it("closes fully on a very short bilabial at every 60fps frame phase", () => {
    for (const lips of ["m", "b", "p"]) {
      const t = buildVisemeTimeline({
        chars: ["a", lips, "a"],
        startsMs: [0, 200, 210],
        endsMs: [200, 210, 400],
      });
      for (let phase = 0; phase < 1 / 60; phase += 0.001) {
        const frames = Array.from({ length: 30 }, (_, i) => sampleVisemes(t, phase + i / 60, 1));
        expect(frames.some((f) => f.closed === 1 && f.open === 0)).toBe(true);
      }
    }
  });

  it("leads the sound and blends into the next shape", () => {
    const t = timeline("af", 200);
    expect(sampleVisemes(t, 0.2 - LEAD_S / 2).tuck).toBeGreaterThan(0.5);
    const edge = sampleVisemes(t, 0.2 - LEAD_S);
    expect(edge.tuck).toBeGreaterThan(0.2);
    expect(edge.open).toBeGreaterThan(0.2);
  });

  it("scales the jaw with loudness", () => {
    const t = timeline("a", 400);
    expect(sampleVisemes(t, 0.1, 0).open).toBeCloseTo(sampleVisemes(t, 0.1, 1).open / 2);
  });
});

describe("speech timings fetch", () => {
  it("only derives a timings URL from a signed stream URL", () => {
    expect(timingsUrlFor("/api/tts/stream?token=a")).toBe("/api/tts/timings?token=a");
    expect(timingsUrlFor("blob:abc")).toBeNull();
  });

  it.each([
    ["none", Response.json({ status: "none" })],
    ["401", new Response("no", { status: 401 })],
  ])("gives up at once on %s", async (_name, response) => {
    let calls = 0;
    globalThis.fetch = async () => {
      calls++;
      return response;
    };
    expect(await fetchSpeechTimings("/t", new AbortController().signal)).toBeNull();
    expect(calls).toBe(1);
  });
});
