import { describe, expect, it } from "vitest";

import { createMouthTracker } from "./goblinSpeech";

const SAMPLE_RATE = 48_000;
const BINS = 512;

/** A spectrum with the given level (dB) in each [lo, hi] Hz band and near-silence elsewhere. */
function spectrum(...bands: [lo: number, hi: number, db: number][]): Float32Array {
  const hz = SAMPLE_RATE / 2 / BINS;
  return Float32Array.from({ length: BINS }, (_, i) => {
    const band = bands.find(([lo, hi]) => i * hz >= lo && i * hz <= hi);
    return band ? band[2] : -120;
  });
}

const AH = spectrum([90, 420, -32], [520, 1300, -28], [1750, 3200, -44]);
const EE = spectrum([90, 420, -26], [520, 1300, -48], [1750, 3200, -36]);
const OO = spectrum([90, 420, -26], [520, 1300, -34], [1750, 3200, -66]);
const MM = spectrum([90, 420, -26], [520, 1300, -60], [1750, 3200, -64]);
const SS = spectrum([90, 420, -70], [4200, 9500, -36]);

describe("createMouthTracker", () => {
  it("opens the jaw wider for 'ah' than for 'ee' or 'oo'", () => {
    const track = createMouthTracker();
    const ah = track(AH, SAMPLE_RATE);
    expect(ah.open).toBeGreaterThan(0.6);
    expect(ah.open).toBeGreaterThan(track(EE, SAMPLE_RATE).open + 0.2);
    expect(ah.open).toBeGreaterThan(track(OO, SAMPLE_RATE).open + 0.1);
  });

  it("spreads the lips for 'ee' and rounds them for 'oo'", () => {
    const track = createMouthTracker();
    const ee = track(EE, SAMPLE_RATE);
    const oo = track(OO, SAMPLE_RATE);
    expect(ee.wide).toBeGreaterThan(0.6);
    expect(ee.round).toBe(0);
    expect(oo.round).toBeGreaterThan(0.6);
    expect(oo.wide).toBe(0);
  });

  it("closes the lips on 'm' and brings the teeth together on 's'", () => {
    const track = createMouthTracker();
    const mm = track(MM, SAMPLE_RATE);
    expect(mm.closed).toBeGreaterThan(0.8);
    expect(mm.open).toBeLessThan(0.1);
    const ss = track(SS, SAMPLE_RATE);
    expect(ss.hiss).toBeGreaterThan(0.8);
    expect(ss.open).toBeLessThan(0.1);
  });

  it("rests closed in silence, including the -Infinity bins an idle analyser reports", () => {
    const track = createMouthTracker();
    track(AH, SAMPLE_RATE);
    const silent = track(new Float32Array(BINS).fill(-Infinity), SAMPLE_RATE);
    expect(silent).toEqual({ open: 0, wide: 0, round: 0, hiss: 0, closed: 1 });
  });

  it("ignores faint noise before the first word", () => {
    const noise = createMouthTracker()(new Float32Array(BINS).fill(-90), SAMPLE_RATE);
    expect(noise.hiss).toBe(0);
    expect(noise.closed).toBe(1);
  });

  it("articulates a quiet voice as fully as a loud one", () => {
    const quiet = createMouthTracker()(
      AH.map((db) => db - 18),
      SAMPLE_RATE,
    );
    expect(quiet.open).toBeCloseTo(createMouthTracker()(AH, SAMPLE_RATE).open, 2);
  });
});
