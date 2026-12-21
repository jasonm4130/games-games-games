import { useEffect, useRef, useState } from "react";

import { playBrassBell } from "./foley";

export type GoblinState = "idle" | "thinking" | "speaking";
export type GoblinFrameId =
  | "idle"
  | "blink"
  | "wink"
  | "thinking"
  | "thinking-2"
  | "speaking"
  | "speaking-2";

export const POKE_QUIPS = [
  "Mind the dice!",
  "Hands off the hoard!",
  "Every rule, to the page!",
  "Careful — the tome bites!",
  "No house rules here!",
] as const;

const BLINK_MIN_MS = 3200;
const BLINK_RANGE_MS = 2400;
const BLINK_CLOSE_MS = 145;
const DOUBLE_BLINK_GAP_MS = 115;
const DOUBLE_BLINK_CHANCE = 0.22;
const IDLE_WINK_INTERVAL_MS = 16000;
const IDLE_WINK_DURATION_MS = 950;
const POKE_DURATION_MS = 1400;
const THINKING_CYCLE_MS = 1100;
const SPEAKING_CYCLE_MS = 380;

export interface ResolveGoblinFrameInput {
  state: GoblinState;
  reducedMotion: boolean;
  isPoked: boolean;
  voicePeak: boolean;
  hasLiveAudio: boolean;
  animatedKey: string;
  animKey: string;
  animatedFrame: GoblinFrameId;
}

/**
 * Pure frame selector so state transitions never flash stale blink/wink frames and hysteresis-
 * debounced voice peaks drive speaking mouth frames without high-frequency React re-renders.
 */
export function resolveGoblinFrame({
  state,
  reducedMotion,
  isPoked,
  voicePeak,
  hasLiveAudio,
  animatedKey,
  animKey,
  animatedFrame,
}: ResolveGoblinFrameInput): GoblinFrameId {
  if (reducedMotion) return state;
  if (isPoked) return "wink";
  if (state === "speaking") {
    if (hasLiveAudio) {
      return voicePeak ? "speaking-2" : "speaking";
    }
    return animatedKey === animKey ? animatedFrame : "speaking";
  }
  return animatedKey === animKey ? animatedFrame : state;
}

export interface GoblinAnimationState {
  state: GoblinState;
  activeFrame: GoblinFrameId;
  poke: { quip: string; burstKey: number } | null;
  handlePoke: () => void;
}

export function useGoblinAnimation({
  speaking,
  thinking,
  voicePeak,
  hasLiveAudio,
  reducedMotion,
}: {
  speaking: boolean;
  thinking: boolean;
  voicePeak: boolean;
  hasLiveAudio: boolean;
  reducedMotion: boolean;
}): GoblinAnimationState {
  const pokeIndexRef = useRef(0);
  const pokeTimerRef = useRef<number | null>(null);
  const hasLiveAudioRef = useRef(hasLiveAudio);

  const state: GoblinState = speaking ? "speaking" : thinking ? "thinking" : "idle";

  const [poke, setPoke] = useState<{ quip: string; burstKey: number } | null>(null);
  const [pokeEpoch, setPokeEpoch] = useState(0);

  const animKey = `${state}:${pokeEpoch}:${poke !== null ? "poked" : "clear"}`;
  const [animated, setAnimated] = useState<{ key: string; frame: GoblinFrameId }>({
    key: animKey,
    frame: "idle",
  });

  useEffect(() => {
    hasLiveAudioRef.current = hasLiveAudio;
  }, [hasLiveAudio]);

  useEffect(() => {
    return () => {
      if (pokeTimerRef.current !== null) {
        window.clearTimeout(pokeTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (state !== "idle" || poke !== null || reducedMotion) return undefined;

    let cancelled = false;
    let blinkTimer: number | null = null;
    let winkTimer: number | null = null;
    let winkEndTimer: number | null = null;
    let isWinking = false;

    const setFrame = (frame: GoblinFrameId) => {
      setAnimated({ key: animKey, frame });
    };

    const clearBlinkTimer = () => {
      if (blinkTimer !== null) {
        window.clearTimeout(blinkTimer);
        blinkTimer = null;
      }
    };

    const scheduleBlink = () => {
      if (cancelled || isWinking) return;
      const delay = BLINK_MIN_MS + Math.random() * BLINK_RANGE_MS;
      blinkTimer = window.setTimeout(() => {
        if (cancelled || isWinking) return;
        setFrame("blink");
        blinkTimer = window.setTimeout(() => {
          if (cancelled || isWinking) return;
          setFrame("idle");
          if (Math.random() < DOUBLE_BLINK_CHANCE) {
            blinkTimer = window.setTimeout(() => {
              if (cancelled || isWinking) return;
              setFrame("blink");
              blinkTimer = window.setTimeout(() => {
                if (cancelled || isWinking) return;
                setFrame("idle");
                scheduleBlink();
              }, BLINK_CLOSE_MS);
            }, DOUBLE_BLINK_GAP_MS);
          } else {
            scheduleBlink();
          }
        }, BLINK_CLOSE_MS);
      }, delay);
    };

    const scheduleWink = () => {
      if (cancelled) return;
      winkTimer = window.setTimeout(() => {
        if (cancelled) return;
        isWinking = true;
        clearBlinkTimer();
        setFrame("wink");
        winkEndTimer = window.setTimeout(() => {
          if (cancelled) return;
          isWinking = false;
          setFrame("idle");
          scheduleBlink();
          scheduleWink();
        }, IDLE_WINK_DURATION_MS);
      }, IDLE_WINK_INTERVAL_MS);
    };

    scheduleBlink();
    scheduleWink();

    return () => {
      cancelled = true;
      clearBlinkTimer();
      if (winkTimer !== null) window.clearTimeout(winkTimer);
      if (winkEndTimer !== null) window.clearTimeout(winkEndTimer);
    };
  }, [state, poke, reducedMotion, animKey]);

  useEffect(() => {
    if (state !== "thinking" || poke !== null || reducedMotion) return undefined;
    let showAlt = false;
    const id = window.setInterval(() => {
      showAlt = !showAlt;
      setAnimated({ key: animKey, frame: showAlt ? "thinking-2" : "thinking" });
    }, THINKING_CYCLE_MS);
    return () => window.clearInterval(id);
  }, [state, poke, reducedMotion, animKey]);

  useEffect(() => {
    if (state !== "speaking" || poke !== null || reducedMotion) return undefined;
    let showAlt = false;
    const id = window.setInterval(() => {
      if (hasLiveAudioRef.current) {
        showAlt = false;
        setAnimated({ key: animKey, frame: "speaking" });
        return;
      }
      showAlt = !showAlt;
      setAnimated({ key: animKey, frame: showAlt ? "speaking-2" : "speaking" });
    }, SPEAKING_CYCLE_MS);
    return () => window.clearInterval(id);
  }, [state, poke, reducedMotion, animKey]);

  function handlePoke() {
    playBrassBell();

    const quip = POKE_QUIPS[pokeIndexRef.current % POKE_QUIPS.length] ?? POKE_QUIPS[0];
    pokeIndexRef.current += 1;

    setPoke((prev) => ({
      quip,
      burstKey: (prev?.burstKey ?? 0) + 1,
    }));
    setPokeEpoch((prev) => prev + 1);

    if (pokeTimerRef.current !== null) {
      window.clearTimeout(pokeTimerRef.current);
    }
    pokeTimerRef.current = window.setTimeout(() => {
      pokeTimerRef.current = null;
      setPoke(null);
    }, POKE_DURATION_MS);
  }

  const activeFrame = resolveGoblinFrame({
    state,
    reducedMotion,
    isPoked: poke !== null,
    voicePeak,
    hasLiveAudio,
    animatedKey: animated.key,
    animKey,
    animatedFrame: animated.frame,
  });

  return { state, activeFrame, poke, handlePoke };
}
