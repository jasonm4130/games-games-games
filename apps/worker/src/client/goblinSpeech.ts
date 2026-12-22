/** Mouth shape estimated from one spectrum frame of the voice; every channel is 0..1. */
export interface MouthShape {
  /** Jaw drop: open vowels such as "ah". */
  open: number;
  /** Spread lips: front vowels such as "ee". */
  wide: number;
  /** Rounded lips: "oo", "oh", "w". */
  round: number;
  /** Teeth together: "s", "sh", "ch", "f". */
  hiss: number;
  /** Lips pressed: "m", "b", "p" and the gaps between words. */
  closed: number;
  /** Lower lip tucked under the upper teeth: "f", "v". */
  tuck: number;
  /** Tongue tip up or between the teeth: "th", "l", "n", "d", "t". */
  tongue: number;
}

export const MOUTH_REST: MouthShape = {
  open: 0,
  wide: 0,
  round: 0,
  hiss: 0,
  closed: 0,
  tuck: 0,
  tongue: 0,
};

/**
 * Lowest speech peak loudness is judged against. Real speech peaks around 3e-3 to 9e-3 in this
 * measure; without a floor, faint noise before the first word would count as full-volume hiss.
 */
const MIN_PEAK = 5e-4;

const unit = (v: number): number => (v > 0 ? Math.min(1, v) : 0);
const ramp = (lo: number, hi: number, v: number): number => unit((v - lo) / (hi - lo));

function bandPower(db: Float32Array, hzPerBin: number, lo: number, hi: number): number {
  const from = Math.max(1, Math.round(lo / hzPerBin));
  const to = Math.min(db.length - 1, Math.round(hi / hzPerBin));
  let sum = 0;
  for (let i = from; i <= to; i++) sum += 10 ** ((db[i] ?? -200) / 10);
  return sum;
}

/**
 * Turns analyser spectra into mouth shapes from where the energy sits: the first formant rises as
 * the jaw opens, the second rises as the lips spread and falls as they round, and sibilants live
 * above 4 kHz. Loudness is judged against the recent peak so quiet voices still articulate.
 */
export function createMouthTracker(): (db: Float32Array, sampleRate: number) => MouthShape {
  let peak = MIN_PEAK;
  return (db, sampleRate) => {
    const hz = sampleRate / 2 / db.length;
    const murmur = bandPower(db, hz, 90, 420);
    const f1 = bandPower(db, hz, 520, 1050);
    const back = bandPower(db, hz, 600, 1300);
    const front = bandPower(db, hz, 1750, 3200);
    const hissPower = bandPower(db, hz, 4200, 9500);
    const voiced = murmur + f1 + front;
    const total = voiced + hissPower;

    peak = Math.max(total, peak * 0.995, MIN_PEAK);
    const loud = ramp(-32, -8, 10 * Math.log10(total / peak + 1e-9));
    const hiss = ramp(0.25, 0.7, hissPower / (total + 1e-12)) * ramp(0.02, 0.3, loud);
    const tone = loud * (1 - hiss);

    const openness = ramp(-14, 2, 10 * Math.log10(f1 / (murmur + 1e-12) + 1e-9));
    const frontness = 10 * Math.log10(front / (back + 1e-12) + 1e-9);
    const spread = ramp(-13, 0, frontness);
    const nasal = tone * ramp(-17, -23, 10 * Math.log10((f1 + front) / (murmur + 1e-12) + 1e-9));

    return {
      open: tone * (0.18 + 0.82 * openness) * (1 - nasal),
      wide: tone * spread,
      round: tone * ramp(-14, -24, frontness) * (1 - nasal),
      hiss,
      closed: Math.max(nasal, 1 - ramp(0.02, 0.22, loud)),
      tuck: 0,
      tongue: 0,
    };
  };
}
