import { describe, expect, it } from "vitest";

import { createGoblinPerformer, type GoblinPose, type PerformerInput } from "./goblinPerformance";
import { MOUTH_REST } from "./goblinSpeech";

const IDLE: PerformerInput = {
  dt: 1 / 60,
  state: "idle",
  winking: false,
  mouth: null,
  amplitude: 0,
  pointerX: 0,
  pointerY: 0,
  pokeImpulse: 0,
};

function seeded(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 16_807) % 2_147_483_647;
    return s / 2_147_483_647;
  };
}

/** Plays `seconds` of performance and returns a snapshot of every frame. */
function play(
  perform: (input: PerformerInput) => GoblinPose,
  seconds: number,
  input: Partial<PerformerInput>,
): GoblinPose[] {
  return Array.from({ length: Math.round(seconds * 60) }, () =>
    structuredClone(perform({ ...IDLE, ...input })),
  );
}

const last = (frames: GoblinPose[]): GoblinPose => frames[frames.length - 1]!;
const peak = (frames: GoblinPose[], read: (p: GoblinPose) => number): number =>
  Math.max(...frames.map(read));

describe("createGoblinPerformer", () => {
  it("shapes the lips from the live voice", () => {
    const perform = createGoblinPerformer(seeded(1));
    const ah = last(
      play(perform, 0.4, { state: "speaking", mouth: { ...MOUTH_REST, open: 1 } }),
    ).morphs;
    const oo = last(
      play(perform, 0.4, { state: "speaking", mouth: { ...MOUTH_REST, round: 1 } }),
    ).morphs;
    const mm = last(
      play(perform, 0.4, { state: "speaking", mouth: { ...MOUTH_REST, closed: 1 } }),
    ).morphs;
    expect(ah.jawOpen).toBeGreaterThan(0.7);
    expect(oo.pucker).toBeGreaterThan(0.9);
    expect(oo.jawOpen).toBeLessThan(0.2);
    expect(mm.lipsClose).toBeGreaterThan(0.95);
    expect(mm.jawOpen).toBeLessThan(0.02);
  });

  it("tucks the lip for f and lifts the tongue for th, then lets both go", () => {
    const perform = createGoblinPerformer(seeded(1));
    const f = last(play(perform, 0.3, { state: "speaking", mouth: { ...MOUTH_REST, tuck: 1 } }));
    const th = last(play(perform, 0.3, { state: "speaking", mouth: { ...MOUTH_REST, tongue: 1 } }));
    const quiet = last(play(perform, 1, { state: "idle" }));
    expect(f.morphs.lipTuck).toBeGreaterThan(0.9);
    expect(th.tongueLift).toBeGreaterThan(0.9);
    expect(th.morphs.lipTuck).toBeLessThan(0.1);
    expect(th.morphs.jawOpen).toBeGreaterThan(0.08);
    expect(quiet.morphs.lipTuck).toBeLessThan(0.02);
    expect(quiet.tongueLift).toBeLessThan(0.02);
  });

  it("keeps the mouth moving when the voice cannot be analysed", () => {
    const frames = play(createGoblinPerformer(seeded(2)), 3, { state: "speaking" });
    const jaw = frames.map((f) => f.morphs.jawOpen);
    expect(Math.max(...jaw)).toBeGreaterThan(0.25);
    expect(Math.min(...jaw.slice(30))).toBeLessThan(0.05);
  });

  it("shuts the mouth again once he stops talking", () => {
    const perform = createGoblinPerformer(seeded(3));
    play(perform, 0.5, { state: "speaking", mouth: { ...MOUTH_REST, open: 1 } });
    expect(last(play(perform, 1.5, {})).morphs.jawOpen).toBeLessThan(0.01);
  });

  it.each(["idle", "thinking", "speaking"] as const)("blinks fully while %s", (state) => {
    const frames = play(createGoblinPerformer(seeded(4)), 12, { state });
    const shut = frames.filter(
      (f, i) => f.morphs.blinkL > 0.8 && (frames[i - 1]?.morphs.blinkL ?? 0) <= 0.8,
    );
    expect(shut.length).toBeGreaterThanOrEqual(2);
    expect(shut.length).toBeLessThan(12);
  });

  it("winks with one eye only", () => {
    const { morphs } = play(createGoblinPerformer(seeded(5)), 0.1, { winking: true })[5]!;
    expect(morphs.blinkL).toBe(1);
    expect(morphs.blinkR).toBeLessThan(0.5);
  });

  it("starts talking from the face it was already wearing", () => {
    const perform = createGoblinPerformer(seeded(9));
    const before = last(play(perform, 2, { state: "thinking" })).morphs;
    const after = play(perform, 1 / 60, {
      state: "speaking",
      mouth: { ...MOUTH_REST, closed: 1 },
    })[0]!.morphs;
    expect(Math.abs(after.lipsClose - before.lipsClose)).toBeLessThan(0.15);
    expect(Math.abs(after.pucker - before.pucker)).toBeLessThan(0.15);
  });

  it("recoils at once when poked", () => {
    const perform = createGoblinPerformer(seeded(10));
    const before = last(play(perform, 0.2, {})).headYaw;
    const poked = play(perform, 1 / 60, { pokeImpulse: 0.8 })[0]!;
    expect(poked.headYaw - before).toBeGreaterThan(0.12);
  });

  it("nods on a stressed word", () => {
    const perform = createGoblinPerformer(seeded(6));
    const before = last(play(perform, 0.2, { state: "speaking" })).headPitch;
    const stressed = play(perform, 0.3, { state: "speaking", amplitude: 0.8 });
    expect(peak(stressed, (f) => f.headPitch)).toBeGreaterThan(before + 0.02);
  });

  it("turns the eyes to the pointer before the head", () => {
    const perform = createGoblinPerformer(seeded(7));
    const frames = play(perform, 2, { pointerX: 1 });
    expect(frames[5]!.eyeYaw).toBeGreaterThan(frames[5]!.headYaw * 1.5);
    expect(last(frames).headYaw).toBeGreaterThan(frames[5]!.headYaw * 2);
  });

  it("stays finite and in range after a long stall between frames", () => {
    const perform = createGoblinPerformer(seeded(8));
    const frames = play(perform, 5, { state: "speaking", amplitude: 1, dt: 0.1 });
    for (const f of frames) {
      expect(Math.abs(f.headPitch)).toBeLessThanOrEqual(0.35);
      for (const v of Object.values(f.morphs)) {
        expect(v).toBeGreaterThanOrEqual(-0.15);
        expect(v).toBeLessThanOrEqual(1.05);
      }
    }
  });
});
