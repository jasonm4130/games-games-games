import { MOUTH_REST, type MouthShape } from "./goblinSpeech";
import type { GoblinState } from "./useGoblinAnimation";

/** Morph targets baked into `goblin-3d-v2.glb` by `tools/goblin-rig`. L/R are the viewer's. */
export type GoblinMorph =
  | "jawOpen"
  | "lipsClose"
  | "lipTuck"
  | "pucker"
  | "wide"
  | "smile"
  | "frown"
  | "lipRaise"
  | "blinkL"
  | "blinkR"
  | "browUpL"
  | "browUpR"
  | "browDown";

export interface GoblinPose {
  morphs: Record<GoblinMorph, number>;
  headPitch: number;
  headYaw: number;
  headRoll: number;
  eyePitch: number;
  eyeYaw: number;
  earLift: number;
  /** Tongue tip lifted behind the top teeth, 0..1. */
  tongueLift: number;
}

export interface PerformerInput {
  dt: number;
  state: GoblinState;
  winking: boolean;
  /** Live voice shape, or null when the audio cannot be analysed (locked or suspended context). */
  mouth: MouthShape | null;
  amplitude: number;
  /** Damped pointer, -1..1 on each axis, +y down. */
  pointerX: number;
  pointerY: number;
  pokeImpulse: number;
}

const BLINK_CLOSE_S = 0.075;
const BLINK_OPEN_S = 0.15;
const RELAXED_LID = 0.07;

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const ease = (rate: number, dt: number): number => 1 - Math.exp(-dt * rate);

/** Smooth wandering value in about -1..1 that never visibly repeats. */
function drift(t: number, seed: number): number {
  return (
    (Math.sin(t * 0.83 + seed) +
      Math.sin(t * 1.37 + seed * 2.3) +
      Math.sin(t * 2.11 + seed * 4.1)) /
    2.2
  );
}

/** Stand-in syllables for browsers where the voice plays but cannot be analysed. */
function babble(t: number): MouthShape {
  const syllable = Math.max(0, Math.sin(t * 15 + 2 * Math.sin(t * 2.3)));
  const phrase = Math.sin(t * 1.9) > -0.82 ? 1 : 0;
  const vowel = drift(t * 2.6, 3);
  return {
    open: syllable * phrase * (0.5 + 0.3 * drift(t * 2, 1)),
    wide: syllable * phrase * Math.max(0, vowel),
    round: syllable * phrase * Math.max(0, -vowel),
    hiss: 0,
    closed: syllable * phrase > 0.08 ? 0 : 0.7,
    tuck: 0,
    tongue: 0,
  };
}

function restMorphs(state: GoblinState): Record<GoblinMorph, number> {
  const thinking = state === "thinking" ? 1 : 0;
  return {
    jawOpen: 0,
    lipsClose: thinking ? 0.9 : 0.35,
    lipTuck: 0,
    pucker: thinking * 0.3,
    wide: 0,
    smile: thinking ? 0 : 0.2,
    frown: thinking * 0.25,
    lipRaise: 0,
    blinkL: RELAXED_LID,
    blinkR: RELAXED_LID,
    browUpL: thinking * 0.7,
    browUpR: 0,
    browDown: thinking * 0.3,
  };
}

/** The still pose used when the visitor prefers reduced motion. */
export function restPose(state: GoblinState): GoblinPose {
  const thinking = state === "thinking" ? 1 : 0;
  return {
    morphs: restMorphs(state),
    headPitch: thinking * 0.05,
    headYaw: 0,
    headRoll: thinking * -0.1,
    eyePitch: 0,
    eyeYaw: 0,
    earLift: 0,
    tongueLift: 0,
  };
}

/**
 * Plays the Goblin as a character: lips follow the voice, stressed words land with a nod and a
 * raised brow, eyes dart and lead the head, and blinks keep coming while he talks.
 */
export function createGoblinPerformer(random: () => number = Math.random) {
  const pose = restPose("idle");
  const mouth: MouthShape = { ...MOUTH_REST };
  let t = 0;

  let blinkAge = -1;
  let nextBlink = 1.5 + random() * 2;
  let lastState: GoblinState = "idle";

  let nextDart = 0;
  let dartYaw = 0;
  let dartPitch = 0;
  let gazeYaw = 0;
  let gazePitch = 0;

  let slowAmp = 0;
  let lastStress = -1;
  let basePitch = 0;
  let baseYaw = 0;
  let baseRoll = 0;
  let nod = 0;
  let nodVelocity = 0;
  let browAccent = 0;
  let browSide = 0;

  const startBlink = () => {
    blinkAge = 0;
    nextBlink = t + (random() < 0.15 ? 0.35 : 2 + random() * 3.6);
  };

  return function perform(input: PerformerInput): GoblinPose {
    const { dt, state, pokeImpulse } = input;
    t += dt;
    const speaking = state === "speaking";
    const thinking = state === "thinking";

    // Lips: consonant closures snap, vowels glide.
    // Off-stage they wait in the resting pose, so his first word starts from the face on screen.
    const rest = restMorphs(state);
    const target = speaking
      ? (input.mouth ?? babble(t))
      : { ...MOUTH_REST, closed: rest.lipsClose, round: rest.pucker };
    for (const key of Object.keys(mouth) as (keyof MouthShape)[]) {
      const rising = target[key] > mouth[key];
      const rate = key === "closed" || key === "tuck" ? 34 : rising ? 28 : 17;
      mouth[key] += (target[key] - mouth[key]) * ease(rate, dt);
    }

    // Stress: loudness jumping ahead of its own average.
    slowAmp += (input.amplitude - slowAmp) * ease(3.5, dt);
    if (speaking && input.amplitude - slowAmp > 0.14 && t - lastStress > 0.42) {
      lastStress = t;
      nodVelocity += 0.55 + random() * 0.55;
      if (random() < 0.55) {
        browAccent = 0.55 + random() * 0.45;
        browSide = random() < 0.3 ? (random() < 0.5 ? -1 : 1) : 0;
      }
    }
    nodVelocity += (-nod * 95 - nodVelocity * 13) * dt;
    nod += nodVelocity * dt;
    browAccent *= Math.exp(-dt * 3.2);

    // Eyes dart between fixations.
    if (t >= nextDart) {
      const before = dartYaw;
      if (thinking) {
        const reading = random() < 0.45;
        dartYaw = reading ? (random() - 0.5) * 0.3 : -0.3 + random() * 0.12;
        dartPitch = reading ? 0.2 : -0.17;
        nextDart = t + (reading ? 0.35 + random() * 0.5 : 0.9 + random() * 1.3);
      } else {
        const away = random() < (speaking ? 0.22 : 0.12);
        const reach = away ? 0.4 : 0.09;
        dartYaw = (random() - 0.5) * reach;
        dartPitch = (random() - 0.5) * reach * 0.5;
        nextDart = t + (away ? 0.4 + random() * 0.5 : 0.7 + random() * 1.9);
      }
      if (Math.abs(dartYaw - before) > 0.2 && random() < 0.5) startBlink();
    }
    gazeYaw += (input.pointerX * 0.62 + dartYaw - gazeYaw) * ease(38, dt);
    gazePitch += (input.pointerY * 0.36 + dartPitch - gazePitch) * ease(38, dt);

    // Head follows the eyes, late and only part of the way.
    const energy = speaking ? 1 : 0.55;
    const headYaw = input.pointerX * 0.34 + dartYaw * 0.3 + drift(t * 0.7, 1.3) * 0.045 * energy;
    const headPitch =
      input.pointerY * 0.18 + dartPitch * 0.25 + drift(t * 0.8, 5.2) * 0.025 * energy;
    const headRoll =
      drift(t * 0.6, 8.7) * 0.04 * energy - input.pointerX * 0.05 - (thinking ? 0.11 : 0);
    const follow = ease(speaking ? 6.5 : 4.5, dt);
    baseYaw += (headYaw - baseYaw) * follow;
    basePitch += (headPitch - basePitch) * follow;
    baseRoll += (headRoll - baseRoll) * follow;
    // A poke knocks him directly; following it like a glance would smooth the jolt away.
    pose.headYaw = baseYaw + pokeImpulse * 0.2;
    pose.headRoll = baseRoll + pokeImpulse * 0.08;
    pose.headPitch = clamp(basePitch + nod, -0.35, 0.35);

    pose.eyeYaw = clamp(gazeYaw - pose.headYaw, -0.42, 0.42);
    pose.eyePitch = clamp(gazePitch - pose.headPitch, -0.2, 0.24);

    // Blinks.
    if (state !== lastState || t >= nextBlink) startBlink();
    lastState = state;
    let lid = 0;
    if (blinkAge >= 0) {
      blinkAge += dt;
      if (blinkAge < BLINK_CLOSE_S) lid = blinkAge / BLINK_CLOSE_S;
      else if (blinkAge < BLINK_CLOSE_S + BLINK_OPEN_S)
        lid = 1 - ((blinkAge - BLINK_CLOSE_S) / BLINK_OPEN_S) ** 0.7;
      else blinkAge = -1;
    }
    const droop = RELAXED_LID + Math.max(0, pose.eyePitch) * 1.3 - browAccent * 0.14;

    const m = pose.morphs;
    const soft = ease(7, dt);
    const settle = (key: GoblinMorph, value: number) => {
      m[key] += (value - m[key]) * soft;
    };

    if (speaking) {
      const free = 1 - mouth.closed * 0.92;
      m.jawOpen =
        clamp(
          mouth.open * 0.78 + mouth.round * 0.14 + mouth.hiss * 0.08 + mouth.tongue * 0.12,
          0,
          1,
        ) * free;
      m.lipTuck = mouth.tuck * free;
      m.lipsClose = clamp(mouth.closed + mouth.round * 0.15, 0, 1);
      m.pucker = clamp(mouth.round * (1 - mouth.open * 0.55), 0, 1);
      m.wide = clamp(mouth.wide * 0.85 + mouth.hiss * 0.5, 0, 1);
      m.lipRaise = clamp(mouth.hiss * 0.6 + mouth.open * 0.3, 0, 1) * free;
      settle("smile", (0.12 + browAccent * 0.25) * (1 - mouth.round));
    } else {
      for (const key of [
        "jawOpen",
        "lipsClose",
        "lipTuck",
        "pucker",
        "wide",
        "lipRaise",
      ] as const) {
        settle(key, rest[key]);
      }
      settle("smile", input.winking ? 1 : rest.smile + Math.abs(pokeImpulse) * 0.6);
      m.jawOpen = Math.max(m.jawOpen, Math.abs(pokeImpulse) * 0.35);
    }
    pose.tongueLift = mouth.tongue;
    settle("frown", rest.frown);
    settle("browDown", rest.browDown);
    settle("browUpL", rest.browUpL + browAccent * (browSide > 0 ? 0.15 : 1));
    settle("browUpR", rest.browUpR + browAccent * (browSide < 0 ? 0.15 : 1));
    const wink = input.winking ? 1 : 0;
    m.blinkL = clamp(Math.max(lid, wink, droop), -0.15, 1);
    m.blinkR = clamp(Math.max(lid, droop + wink * 0.15), -0.15, 1);

    const twitch = Math.sin(t * 0.85) > 0.94 ? Math.sin(t * 14) * 0.45 : 0;
    const ear =
      twitch + (thinking ? 0.28 : 0) + (speaking ? 0.14 + browAccent * 0.5 : 0) + pokeImpulse * 0.7;
    pose.earLift += (clamp(ear, -1, 1) - pose.earLift) * ease(12, dt);
    return pose;
  };
}
