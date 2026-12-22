// Turns timed characters into mouth shapes. Pure: build a timeline once, sample it every frame.

import type { SpeechTimings } from "../shared/types";
import { MOUTH_REST, type MouthShape } from "./goblinSpeech";

interface Viseme {
  start: number;
  end: number;
  shape: MouthShape;
  /** "m", "b", "p": the lips must meet however short the sound is. */
  bilabial: boolean;
}

export type VisemeTimeline = Viseme[];

/** The mouth moves slightly before the sound is heard. */
export const LEAD_S = 0.06;
/** How far a sound's shape bleeds into its neighbours. */
const BLEND_S = 0.07;
/** A closure is held at least this long, so a 60fps sample cannot step over it. */
const CLOSURE_S = 0.06;
const CLOSURE_RAMP_S = 0.04;
/** Silences and spaces shorter than this do not close the lips between words. */
const PAUSE_S = 0.12;

const shape = (channels: Partial<MouthShape>): MouthShape => ({ ...MOUTH_REST, ...channels });

const PAUSE = shape({ closed: 1 });
const BILABIAL = shape({ closed: 1 });
const NEUTRAL = shape({ open: 0.3 });
const HISS = shape({ hiss: 1, wide: 0.3, open: 0.1 });
const SH = shape({ hiss: 0.9, round: 0.6, open: 0.15 });
const TUCK = shape({ tuck: 1, hiss: 0.3, open: 0.1 });
const TAP = shape({ tongue: 0.7, open: 0.2, wide: 0.2 });
const BACK = shape({ open: 0.3 });
const OO = shape({ round: 1, open: 0.2 });
const AH_OO = [shape({ open: 0.85 }), shape({ round: 0.9, open: 0.3 })];
const OH_OO = [shape({ open: 0.6, round: 0.7 }), OO];

/** Each entry is one shape, or two played one after the other. */
const DIGRAPHS: Record<string, MouthShape[]> = {
  th: [shape({ tongue: 1, open: 0.2, hiss: 0.2 })],
  sh: [SH],
  ch: [SH],
  ph: [TUCK],
  wh: [shape({ round: 1, open: 0.15 })],
  oo: [OO],
  ee: [shape({ wide: 1, open: 0.3 })],
  ea: [shape({ wide: 0.8, open: 0.4 })],
  ou: AH_OO,
  ow: OH_OO,
  ck: [BACK],
  ng: [shape({ open: 0.2, tongue: 0.2 })],
};

const LETTERS: Record<string, MouthShape> = {
  a: shape({ open: 0.9, wide: 0.2 }),
  e: shape({ open: 0.45, wide: 0.6 }),
  i: shape({ open: 0.35, wide: 0.7 }),
  o: shape({ open: 0.65, round: 0.75 }),
  u: shape({ open: 0.35, round: 0.85 }),
  y: shape({ open: 0.25, wide: 0.6 }),
  w: shape({ round: 1, open: 0.1 }),
  r: shape({ round: 0.4, open: 0.25 }),
  l: shape({ tongue: 0.8, open: 0.35 }),
  n: TAP,
  d: TAP,
  t: TAP,
  f: TUCK,
  v: TUCK,
  s: HISS,
  z: HISS,
  x: HISS,
  j: SH,
  c: BACK,
  g: BACK,
  h: BACK,
  k: BACK,
  q: BACK,
  m: BILABIAL,
  b: BILABIAL,
  p: BILABIAL,
};

/** Common rules words whose "o" or "ou" says "oo". */
const OO_WORDS =
  /^(you|yours?|to|into|two|do|who|whose|through|group|groups|route|routes|lose|loses|losing|(re)?mov(e|es|ed|ing)|prove|proves)$/;

const isLetter = (c: string): boolean => /^\p{L}$/u.test(c);
const isVowel = (c: string): boolean => c !== "" && "aeiouy".includes(c);

/** A final "e" after a consonant, in a word with an earlier vowel: "dice", but not "the". */
function isSilentE(chars: string[], i: number): boolean {
  if (chars[i] !== "e" || isLetter(chars[i + 1] ?? "")) return false;
  const before = chars[i - 1] ?? "";
  if (!isLetter(before) || isVowel(before)) return false;
  for (let j = i - 2; j >= 0 && isLetter(chars[j] ?? ""); j--) {
    if (isVowel(chars[j] ?? "")) return true;
  }
  return false;
}

export function buildVisemeTimeline({ chars, startsMs, endsMs }: SpeechTimings): VisemeTimeline {
  const lower = chars.map((c) => c.toLowerCase());
  const timeline: VisemeTimeline = [];
  const at = (i: number): number => (startsMs[i] ?? 0) / 1000;
  const until = (i: number): number => (endsMs[i] ?? 0) / 1000;
  const add = (start: number, end: number, s: MouthShape): void => {
    const last = timeline.at(-1);
    // Doubled letters and runs of punctuation are one held shape.
    if (last && last.shape === s && start - last.end < PAUSE_S) {
      last.end = Math.max(last.end, end);
    } else {
      timeline.push({ start, end, shape: s, bilabial: s === BILABIAL });
    }
  };
  let word = "";
  /** Lengthen the previous shape over a sound that has none of its own. */
  const hold = (end: number): void => {
    const last = timeline.at(-1);
    if (last) last.end = Math.max(last.end, end);
  };

  for (let i = 0; i < lower.length; i++) {
    const c = lower[i] ?? "";
    const next = lower[i + 1] ?? "";
    if (isLetter(c) && !isLetter(lower[i - 1] ?? "")) {
      let end = i;
      while (isLetter(lower[end] ?? "")) end++;
      word = lower.slice(i, end).join("");
    }
    const pair = DIGRAPHS[c + next];
    if (c === "o" && OO_WORDS.test(word)) {
      if (next === "u") i++;
      add(at(next === "u" ? i - 1 : i), until(i), OO);
    } else if (pair) {
      const start = at(i);
      const step = (until(i + 1) - start) / pair.length;
      pair.forEach((s, n) => add(start + n * step, start + (n + 1) * step, s));
      i++;
    } else if (isSilentE(lower, i) || c === "'" || c === "’" || c === "-") {
      hold(until(i));
    } else if (/^\s*$/.test(c)) {
      if (until(i) - at(i) < PAUSE_S) hold(until(i));
      else add(at(i), until(i), PAUSE);
    } else if (/^\p{P}$/u.test(c)) {
      add(at(i), until(i), PAUSE);
    } else if (c === "c" && /^[eiy]$/.test(next)) {
      add(at(i), until(i), HISS);
    } else {
      add(at(i), until(i), LETTERS[c.normalize("NFD")[0] ?? ""] ?? NEUTRAL);
    }
  }
  return timeline;
}

const CHANNELS = Object.keys(MOUTH_REST) as (keyof MouthShape)[];

export function mixMouth(a: MouthShape, b: MouthShape, t: number): MouthShape {
  const out = { ...a };
  for (const k of CHANNELS) out[k] = a[k] + (b[k] - a[k]) * t;
  return out;
}

/**
 * The mouth at `audioTime` seconds. `loudness` (0..1, relative to the voice's recent peak) scales
 * the jaw when the audio can be heard by the analyser.
 */
export function sampleVisemes(
  timeline: VisemeTimeline,
  audioTime: number,
  loudness?: number,
): MouthShape {
  const t = audioTime + LEAD_S;
  const reach = Math.max(BLEND_S, CLOSURE_S / 2 + CLOSURE_RAMP_S);

  // First viseme that has not ended long before `t`; ends only increase.
  let lo = 0;
  let hi = timeline.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((timeline[mid]?.end ?? 0) < t - reach) lo = mid + 1;
    else hi = mid;
  }

  const sum = shape({});
  let total = 0;
  let closure = 0;
  for (let i = lo; i < timeline.length; i++) {
    const v = timeline[i];
    if (!v || v.start > t + reach) break;
    const distance = Math.max(0, v.start - t, t - v.end);
    const weight = Math.max(0, 1 - distance / BLEND_S) ** 2;
    total += weight;
    for (const k of CHANNELS) sum[k] += v.shape[k] * weight;
    if (v.bilabial) {
      const half = Math.max(CLOSURE_S, v.end - v.start) / 2;
      const outside = Math.abs(t - (v.start + v.end) / 2) - half;
      closure = Math.max(closure, Math.min(1, 1 - outside / CLOSURE_RAMP_S));
    }
  }
  // Whatever no sound claims is closed lips.
  const rest = Math.max(0, 1 - total);
  sum.closed += rest;
  for (const k of CHANNELS) sum[k] /= total + rest;

  if (loudness !== undefined) sum.open *= 0.5 + 0.5 * Math.max(0, Math.min(1, loudness));
  return closure > 0 ? mixMouth(sum, BILABIAL, closure) : sum;
}
