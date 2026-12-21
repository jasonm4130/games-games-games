import {
  AnimatePresence,
  m,
  type MotionValue,
  useMotionValue,
  useReducedMotion,
  useSpring,
  useTransform,
} from "motion/react";
import { lazy, Suspense, useEffect, useId, useRef } from "react";

import { cn } from "./cn";
import { GoblinCanvas } from "./GoblinCanvas";
import type { MouthShape } from "./goblinSpeech";
import { useGoblinAnimation } from "./useGoblinAnimation";

export { GoblinAvatar } from "./GoblinAvatar";

const Goblin3DCanvas = lazy(() =>
  import("./Goblin3DCanvas").then((mod) => ({ default: mod.Goblin3DCanvas })),
);

interface SparkleSpec {
  id: string;
  x: string;
  y: string;
  dx: number;
  dy: number;
  size: number;
  delay: number;
  rotate: number;
}

const POKE_SPARKLES: readonly SparkleSpec[] = [
  { id: "nw", x: "16%", y: "20%", dx: -28, dy: -32, size: 15, delay: 0, rotate: -35 },
  { id: "n", x: "50%", y: "10%", dx: 4, dy: -38, size: 17, delay: 0.04, rotate: 28 },
  { id: "ne", x: "84%", y: "22%", dx: 30, dy: -28, size: 14, delay: 0.07, rotate: 45 },
  { id: "e", x: "92%", y: "52%", dx: 34, dy: -6, size: 16, delay: 0.025, rotate: -20 },
  { id: "se", x: "80%", y: "80%", dx: 26, dy: 24, size: 13, delay: 0.09, rotate: 60 },
  { id: "sw", x: "20%", y: "80%", dx: -26, dy: 24, size: 14, delay: 0.06, rotate: -50 },
  { id: "w", x: "8%", y: "52%", dx: -34, dy: -4, size: 16, delay: 0.035, rotate: 32 },
  { id: "nne", x: "66%", y: "15%", dx: 18, dy: -34, size: 12, delay: 0.11, rotate: -40 },
];

interface DustSpeckSpec {
  id: string;
  left: string;
  bottom: string;
  size: number;
  driftX: number;
  riseY: number;
  duration: number;
  delay: number;
}

const THINKING_DUST_SPECKS: readonly DustSpeckSpec[] = [
  {
    id: "dust-1",
    left: "24%",
    bottom: "18%",
    size: 3,
    driftX: 10,
    riseY: -88,
    duration: 4.1,
    delay: 0,
  },
  {
    id: "dust-2",
    left: "38%",
    bottom: "14%",
    size: 2.5,
    driftX: -8,
    riseY: -102,
    duration: 4.8,
    delay: 0.9,
  },
  {
    id: "dust-3",
    left: "51%",
    bottom: "20%",
    size: 3.5,
    driftX: 12,
    riseY: -96,
    duration: 4.4,
    delay: 1.7,
  },
  {
    id: "dust-4",
    left: "63%",
    bottom: "16%",
    size: 2.5,
    driftX: -10,
    riseY: -82,
    duration: 3.9,
    delay: 2.4,
  },
  {
    id: "dust-5",
    left: "44%",
    bottom: "12%",
    size: 2,
    driftX: 7,
    riseY: -112,
    duration: 5.2,
    delay: 3.1,
  },
];

const CORNER_PINS = [
  "top-[8px] left-[8px]",
  "top-[8px] right-[8px]",
  "bottom-[8px] left-[8px]",
  "bottom-[8px] right-[8px]",
] as const;

const MAX_TILT_DEG = 5.5;
const WINDOW_PARALLAX_WEIGHT = 0.42;
const TILT_SPRING = { stiffness: 120, damping: 24, mass: 0.9 } as const;
const AMP_SPRING = { stiffness: 280, damping: 24, mass: 0.6 } as const;

function SparkleStar({ size }: { size: number }) {
  const gradientId = useId();
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className="block drop-shadow-[0_0_6px_rgba(244,190,95,0.92)]"
    >
      <path
        d="M12 1.5L14.4 9.6L22.5 12L14.4 14.4L12 22.5L9.6 14.4L1.5 12L9.6 9.6L12 1.5Z"
        fill={`url(#${gradientId})`}
      />
      <defs>
        <radialGradient id={gradientId} cx="40%" cy="35%" r="65%">
          <stop offset="0%" stopColor="#fff9e2" />
          <stop offset="52%" stopColor="#f6cc70" />
          <stop offset="100%" stopColor="#c48a2c" />
        </radialGradient>
      </defs>
    </svg>
  );
}

/**
 * The Rules Goblin museum-vitrine portrait cabinet on the parlour stage. Embeds the WebGL 2.5D
 * depth-parallax & dynamic relighting portrait canvas, steers tilt/parallax gently across the
 * whole window and deeply on hover, drives all 3 acoustic halo rings and speaking rim glow from
 * the 60fps amplitude MotionValue with zero React re-renders, and layers tactile glass glare,
 * rising thinking dust specks, poke recoil, sparkle burst, and parchment quip pill.
 */
export function GoblinStage({
  speaking = false,
  thinking = false,
  amplitude,
  mouth,
  voicePeak = false,
  hasLiveAudio = false,
  lampFx = true,
  goblinMode = "25d",
}: {
  speaking?: boolean;
  thinking?: boolean;
  amplitude?: MotionValue<number>;
  mouth?: MotionValue<MouthShape | null>;
  voicePeak?: boolean;
  hasLiveAudio?: boolean;
  lampFx?: boolean;
  goblinMode?: "25d" | "3d";
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const dragSuppressClickRef = useRef(false);
  const reducedMotion = Boolean(useReducedMotion());

  const { state, activeFrame, poke, handlePoke } = useGoblinAnimation({
    speaking,
    thinking,
    voicePeak,
    hasLiveAudio,
    reducedMotion,
  });

  // Fallback MotionValue so callers omitting `amplitude` stay 100% reactive-safe without branching hooks.
  const fallbackAmp = useMotionValue(0);
  const ampValue = amplitude ?? fallbackAmp;
  const smoothAmp = useSpring(ampValue, AMP_SPRING);

  // Zero-re-render 60fps acoustic halo rings & speaking rim-light glow.
  const halo1Scale = useTransform(smoothAmp, [0, 1], [1, 1.048]);
  const halo1Opacity = useTransform(smoothAmp, [0, 1], [0.28, 0.92]);
  const halo1Shadow = useTransform(
    smoothAmp,
    (v) => `0 0 ${Math.round(16 + v * 22)}px rgba(244, 190, 95, ${(0.24 + v * 0.44).toFixed(2)})`,
  );
  const halo2Scale = useTransform(smoothAmp, [0, 1], [1, 1.074]);
  const halo2Opacity = useTransform(smoothAmp, [0, 1], [0.15, 0.56]);
  const halo3Scale = useTransform(smoothAmp, [0, 1], [1, 1.098]);
  const halo3Opacity = useTransform(smoothAmp, [0, 1], [0.08, 0.34]);

  const speakingFrameGlowOpacity = useTransform(smoothAmp, [0, 1], [0.35, 1]);
  const speakingInnerRimOpacity = useTransform(smoothAmp, [0, 1], [0.26, 0.92]);

  // Passive window-wide pointer tracking smoothly ramping to full strength on vitrine hover.
  const pointerX = useMotionValue(0);
  const pointerY = useMotionValue(0);
  const hoverLevel = useMotionValue(0);

  const springX = useSpring(pointerX, TILT_SPRING);
  const springY = useSpring(pointerY, TILT_SPRING);
  const springHover = useSpring(hoverLevel, { stiffness: 150, damping: 24, mass: 0.9 });

  const rotateY = useTransform(springX, [-1, 1], [-MAX_TILT_DEG, MAX_TILT_DEG]);
  const rotateX = useTransform(springY, [-1, 1], [MAX_TILT_DEG, -MAX_TILT_DEG]);
  const glareOpacity = useTransform(springHover, [0, 1], [0.24, 0.86]);
  const glareBackground = useTransform([springX, springY], (values: number[]) => {
    const x = values[0] ?? 0;
    const y = values[1] ?? 0;
    const gx = (30 + x * 42).toFixed(1);
    const gy = (24 + y * 42).toFixed(1);
    return `radial-gradient(circle 220px at ${gx}% ${gy}%, rgba(255, 246, 218, 0.24) 0%, rgba(244, 198, 108, 0.09) 42%, transparent 74%)`;
  });

  useEffect(() => {
    if (reducedMotion) {
      pointerX.set(0);
      pointerY.set(0);
      hoverLevel.set(0);
      return undefined;
    }

    const resetPointer = () => {
      pointerX.set(0);
      pointerY.set(0);
      hoverLevel.set(0);
    };

    const onWindowPointerMove = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      const el = containerRef.current;
      if (!el) return;

      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      // Always measure direction from the vitrine's own center with a smooth C0 falloff outside.
      const halfW = rect.width * 0.5;
      const halfH = rect.height * 0.5;
      const rawX = (event.clientX - (rect.left + halfW)) / halfW;
      const rawY = (event.clientY - (rect.top + halfH)) / halfH;
      const outsideDist = Math.hypot(
        Math.max(0, Math.abs(rawX) - 1),
        Math.max(0, Math.abs(rawY) - 1),
      );
      const falloff = 1 / (1 + outsideDist * 1.8);
      const weight = WINDOW_PARALLAX_WEIGHT + (1 - WINDOW_PARALLAX_WEIGHT) * falloff;
      pointerX.set(Math.max(-1, Math.min(1, rawX)) * weight);
      pointerY.set(Math.max(-1, Math.min(1, rawY)) * weight);
      hoverLevel.set(0.28 + 0.72 * falloff);
    };

    window.addEventListener("pointermove", onWindowPointerMove, { passive: true });
    document.documentElement.addEventListener("pointerleave", resetPointer);
    window.addEventListener("blur", resetPointer);

    return () => {
      window.removeEventListener("pointermove", onWindowPointerMove);
      document.documentElement.removeEventListener("pointerleave", resetPointer);
      window.removeEventListener("blur", resetPointer);
    };
  }, [reducedMotion, pointerX, pointerY, hoverLevel]);

  const isPoked = poke !== null;
  const baseFrameBoxShadow =
    state === "thinking"
      ? "0 4px 10px rgba(4,2,1,0.6), 0 18px 42px rgba(4,2,1,0.56), 0 0 30px rgba(244,190,95,0.22), inset 0 1px 0 rgba(255,242,206,0.36), inset 0 -2px 5px rgba(0,0,0,0.78), inset 0 0 0 3px rgba(16,10,6,0.62)"
      : isPoked
        ? "0 4px 10px rgba(4,2,1,0.6), 0 18px 42px rgba(4,2,1,0.56), 0 0 34px rgba(244,190,95,0.28), inset 0 1px 0 rgba(255,246,216,0.42), inset 0 -2px 5px rgba(0,0,0,0.78), inset 0 0 0 3px rgba(16,10,6,0.62)"
        : "0 4px 10px rgba(4,2,1,0.58), 0 18px 42px rgba(4,2,1,0.52), 0 30px 64px rgba(3,2,1,0.42), inset 0 1px 0 rgba(255,240,200,0.28), inset 0 -2px 5px rgba(0,0,0,0.76), inset 0 0 0 3px rgba(16,10,6,0.6)";

  return (
    <div
      ref={containerRef}
      data-state={state}
      data-poked={isPoked ? "true" : undefined}
      className="relative z-10 w-full [perspective:1000px]"
    >
      {/* Layered golden acoustic halo rings driven smoothly at 60fps by amplitude MotionValue */}
      <AnimatePresence>
        {state === "speaking" ? (
          <m.div
            key="acoustic-halos"
            aria-hidden="true"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.24 }}
            className="pointer-events-none absolute -inset-1.5 z-0 rounded-[26px]"
          >
            <m.div
              className="absolute inset-0 rounded-[inherit]"
              animate={
                !reducedMotion && !hasLiveAudio
                  ? { scale: [1, 1.032, 1], opacity: [0.58, 1, 0.58] }
                  : { scale: 1, opacity: 1 }
              }
              transition={
                !reducedMotion && !hasLiveAudio
                  ? { duration: 1.55, ease: "easeInOut", repeat: Infinity }
                  : { duration: 0.18 }
              }
            >
              <m.span
                className="absolute inset-0 rounded-[inherit] border border-lantern-400/75"
                style={
                  reducedMotion
                    ? {
                        scale: 1,
                        opacity: 0.44,
                        boxShadow: "0 0 18px rgba(244, 190, 95, 0.28)",
                      }
                    : {
                        scale: halo1Scale,
                        opacity: halo1Opacity,
                        boxShadow: halo1Shadow,
                      }
                }
              />

              {!reducedMotion ? (
                <m.span
                  className="absolute -inset-1.5 rounded-[30px] border border-lantern-400/45"
                  style={{ scale: halo2Scale, opacity: halo2Opacity }}
                />
              ) : null}

              {!reducedMotion ? (
                <m.span
                  className="absolute -inset-3 rounded-[34px] border border-brass-300/25"
                  style={{ scale: halo3Scale, opacity: halo3Opacity }}
                />
              ) : null}
            </m.div>
          </m.div>
        ) : null}
      </AnimatePresence>

      {/* Sculptural dark-walnut & antique-brass museum vitrine frame */}
      <m.div
        style={
          reducedMotion
            ? { boxShadow: baseFrameBoxShadow }
            : {
                rotateX,
                rotateY,
                transformStyle: "preserve-3d",
                boxShadow: baseFrameBoxShadow,
              }
        }
        className={cn(
          "relative z-10 w-full rounded-[22px] p-3.5 pb-3",
          "bg-[linear-gradient(155deg,#392517_0%,#22160d_46%,#140c07_100%)]",
          "border transition-colors duration-300",
          state === "speaking"
            ? "border-brass-200/85"
            : state === "thinking"
              ? "border-brass-300/70"
              : isPoked
                ? "border-brass-200/85"
                : "border-brass-400/50",
        )}
      >
        {/* 60fps speaking frame border glow overlay (zero React re-renders) */}
        <AnimatePresence>
          {state === "speaking" ? (
            <m.span
              key="speaking-frame-glow"
              aria-hidden="true"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.2 }}
              className="pointer-events-none absolute -inset-px z-0 rounded-[inherit]"
            >
              <m.span
                className="block h-full w-full rounded-[inherit]"
                style={{
                  opacity: reducedMotion ? 0.55 : speakingFrameGlowOpacity,
                  boxShadow:
                    "0 0 42px rgba(244,190,95,0.48), inset 0 1px 0 rgba(255,244,210,0.52), inset 0 0 0 1px rgba(248,208,120,0.42)",
                }}
              />
            </m.span>
          ) : null}
        </AnimatePresence>

        {/* Subtle ambient frame bevel glow pulse when idle (never fights WebGL internal breath) */}
        {!reducedMotion && lampFx && state === "idle" ? (
          <m.span
            aria-hidden="true"
            className="pointer-events-none absolute -inset-px z-0 rounded-[inherit] shadow-[0_0_26px_rgba(244,190,95,0.14)]"
            animate={{ opacity: [0.35, 0.85, 0.45, 0.9, 0.35] }}
            transition={{ duration: 6.2, ease: "easeInOut", repeat: Infinity }}
          />
        ) : null}

        {CORNER_PINS.map((posClass) => (
          <span
            key={posClass}
            aria-hidden="true"
            className={cn(
              "pointer-events-none absolute z-30 h-[6.5px] w-[6.5px] rounded-full",
              "bg-[radial-gradient(circle_at_32%_30%,#fff3cc_0%,#d7a74f_50%,#654111_100%)]",
              "shadow-[0_1px_2px_rgba(0,0,0,0.85),inset_0_0_0_0.5px_rgba(54,32,8,0.65)]",
              posClass,
            )}
          />
        ))}

        {/* Interactive click-to-poke portrait hit surface with playful spring recoil */}
        <m.button
          type="button"
          whileTap={reducedMotion ? undefined : { scale: 0.982 }}
          animate={
            !reducedMotion && isPoked
              ? { scale: [1, 0.984, 1.014, 1], rotate: [0, -1.3, 1.0, -0.4, 0] }
              : { scale: 1, rotate: 0 }
          }
          transition={
            !reducedMotion && isPoked
              ? { duration: 0.44, ease: [0.22, 1, 0.36, 1] }
              : { type: "spring", stiffness: 420, damping: 26 }
          }
          aria-label="Poke the Rules Goblin"
          onClick={() => {
            if (goblinMode === "3d" && dragSuppressClickRef.current) {
              dragSuppressClickRef.current = false;
              return;
            }
            handlePoke();
          }}
          className={cn(
            "group relative z-20 block w-full cursor-pointer appearance-none rounded-[14px] border-0 bg-transparent p-0 text-left",
            "focus-visible:ring-2 focus-visible:ring-lantern-400 focus-visible:ring-offset-2 focus-visible:ring-offset-baize-900 focus-visible:outline-none",
          )}
        >
          <div
            className={cn(
              "relative aspect-square w-full overflow-hidden rounded-[14px] border border-brass-400/40 bg-walnut-950",
              "shadow-[inset_0_5px_18px_rgba(0,0,0,0.86),inset_0_0_24px_rgba(6,4,2,0.72),0_1px_0_rgba(255,240,200,0.16)]",
            )}
          >
            {/* Pure WebGL 2.5D depth-parallax portrait OR lazy-loaded Three.js 3D Hunyuan3D bust */}
            {goblinMode === "3d" ? (
              <Suspense
                fallback={
                  <div className="flex h-full w-full items-center justify-center bg-walnut-950">
                    <span className="h-7 w-7 animate-spin rounded-full border-2 border-brass-400/25 border-t-brass-200" />
                  </div>
                }
              >
                <Goblin3DCanvas
                  state={state}
                  activeFrame={activeFrame}
                  lampFx={lampFx}
                  reducedMotion={reducedMotion}
                  pointerX={pointerX}
                  pointerY={pointerY}
                  amplitude={ampValue}
                  mouth={mouth}
                  pokeBurstKey={poke?.burstKey ?? 0}
                  dragSuppressClickRef={dragSuppressClickRef}
                />
              </Suspense>
            ) : (
              <GoblinCanvas
                activeFrame={activeFrame}
                state={state}
                lampFx={lampFx}
                reducedMotion={reducedMotion}
                pointerX={pointerX}
                pointerY={pointerY}
                amplitude={ampValue}
                pokeBurstKey={poke?.burstKey ?? 0}
              />
            )}

            {/* 5 subtle rising golden dust specks inside the vitrine glass while thinking */}
            <AnimatePresence>
              {state === "thinking" && !reducedMotion ? (
                <m.div
                  key="thinking-dust"
                  aria-hidden="true"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.45 }}
                  className="pointer-events-none absolute inset-0 z-10 overflow-hidden"
                >
                  {THINKING_DUST_SPECKS.map((speck) => (
                    <m.span
                      key={speck.id}
                      className="absolute rounded-full bg-brass-200 shadow-[0_0_8px_rgba(250,206,112,0.9)]"
                      style={{
                        left: speck.left,
                        bottom: speck.bottom,
                        width: speck.size,
                        height: speck.size,
                      }}
                      initial={{ opacity: 0, y: 0, x: 0, scale: 0.6 }}
                      animate={{
                        opacity: [0, 0.72, 0.45, 0],
                        y: [0, speck.riseY * 0.55, speck.riseY],
                        x: [0, speck.driftX, speck.driftX * 0.4],
                        scale: [0.6, 1.15, 0.75],
                      }}
                      transition={{
                        duration: speck.duration,
                        delay: speck.delay,
                        repeat: Infinity,
                        ease: "easeOut",
                      }}
                    />
                  ))}
                </m.div>
              ) : null}
            </AnimatePresence>

            {/* Speaking warm glass inner rim wash driven smoothly by 60fps amplitude */}
            <AnimatePresence>
              {state === "speaking" ? (
                <m.div
                  key="speaking-rim-wash"
                  aria-hidden="true"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.16 }}
                  className="pointer-events-none absolute inset-0 z-10"
                >
                  <m.div
                    className="h-full w-full"
                    style={{
                      opacity: reducedMotion ? 0.35 : speakingInnerRimOpacity,
                      boxShadow:
                        "inset 0 0 26px rgba(248, 204, 112, 0.34), inset 0 0 0 1px rgba(255, 232, 168, 0.36)",
                    }}
                  />
                </m.div>
              ) : null}
            </AnimatePresence>

            {/* Subtle cursor-tracking specular glass glare */}
            {!reducedMotion ? (
              <m.div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 z-20"
                style={{
                  background: glareBackground,
                  opacity: glareOpacity,
                }}
              />
            ) : null}

            {/* Recessed museum vitrine glass vignette & subtle edge bevel */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 z-20 rounded-[inherit] shadow-[inset_0_0_0_1px_rgba(255,238,196,0.16),inset_0_14px_26px_rgba(0,0,0,0.34),inset_0_-18px_28px_rgba(0,0,0,0.44)]"
            />
          </div>
        </m.button>

        {/* Sleek engraved bottom antique-brass museum plaque */}
        <div className="mt-2.5 flex justify-center">
          <div
            aria-hidden="true"
            className={cn(
              "inline-flex items-center gap-2 rounded-[5px] px-3 py-[3px]",
              "bg-[linear-gradient(180deg,#e4c47d_0%,#b98837_52%,#865d1e_100%)]",
              "border border-brass-200/45",
              "shadow-[0_2px_5px_rgba(0,0,0,0.72),inset_0_1px_0_rgba(255,248,224,0.58),inset_0_-1px_0_rgba(52,32,8,0.55)]",
            )}
          >
            <span className="h-[3.5px] w-[3.5px] rounded-full bg-espresso-950/75 shadow-[0_0.5px_0_rgba(255,242,204,0.5)]" />
            <span className="font-mono text-[9.5px] font-semibold tracking-[0.22em] text-espresso-950 uppercase select-none [text-shadow:0_1px_0_rgba(255,242,206,0.45)]">
              The Rules Goblin
            </span>
            <span className="h-[3.5px] w-[3.5px] rounded-full bg-espresso-950/75 shadow-[0_0.5px_0_rgba(255,242,204,0.5)]" />
          </div>
        </div>
      </m.div>

      {/* Spring-animated 8-star golden sparkle burst on poke */}
      <AnimatePresence>
        {poke !== null && !reducedMotion ? (
          <m.div
            key={`sparkles-${poke.burstKey}`}
            aria-hidden="true"
            initial={{ opacity: 1 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, transition: { duration: 0.2 } }}
            className="pointer-events-none absolute inset-0 z-30 overflow-visible"
          >
            {POKE_SPARKLES.map((sparkle) => (
              <m.span
                key={sparkle.id}
                className="absolute -translate-x-1/2 -translate-y-1/2"
                style={{ left: sparkle.x, top: sparkle.y }}
                initial={{ opacity: 0, scale: 0.2, x: 0, y: 0, rotate: 0 }}
                animate={{
                  opacity: [0, 1, 1, 0],
                  scale: [0.2, 1.15, 0.9, 0.35],
                  x: sparkle.dx,
                  y: sparkle.dy,
                  rotate: sparkle.rotate,
                }}
                transition={{
                  x: { type: "spring", stiffness: 210, damping: 16, delay: sparkle.delay },
                  y: { type: "spring", stiffness: 210, damping: 16, delay: sparkle.delay },
                  rotate: { type: "spring", stiffness: 180, damping: 18, delay: sparkle.delay },
                  opacity: {
                    duration: 0.92,
                    delay: sparkle.delay,
                    times: [0, 0.16, 0.65, 1],
                    ease: "easeOut",
                  },
                  scale: {
                    duration: 0.92,
                    delay: sparkle.delay,
                    times: [0, 0.22, 0.65, 1],
                    ease: "easeOut",
                  },
                }}
              >
                <SparkleStar size={sparkle.size} />
              </m.span>
            ))}
          </m.div>
        ) : null}
      </AnimatePresence>

      {/* Brass-trimmed parchment quip pill */}
      <AnimatePresence mode="wait">
        {poke !== null ? (
          <m.output
            key={`quip-${poke.burstKey}`}
            aria-live="polite"
            initial={reducedMotion ? { opacity: 0 } : { opacity: 0, y: 10, scale: 0.92 }}
            animate={reducedMotion ? { opacity: 1 } : { opacity: 1, y: 0, scale: 1 }}
            exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: -6, scale: 0.96 }}
            transition={
              reducedMotion ? { duration: 0.15 } : { type: "spring", stiffness: 380, damping: 24 }
            }
            className={cn(
              "pointer-events-none absolute -top-3.5 left-1/2 z-40 block -translate-x-1/2 whitespace-nowrap",
              "rounded-full px-3.5 py-1.5",
              "bg-gradient-to-b from-parchment-50 to-parchment-200",
              "border border-brass-400",
              "font-serif text-[12.5px] leading-none font-semibold tracking-[0.01em] text-espresso-950 italic",
              "shadow-[0_10px_24px_rgba(4,2,1,0.62),0_2px_6px_rgba(4,2,1,0.45),inset_0_1px_0_rgba(255,253,248,0.92)]",
            )}
          >
            {poke.quip}
          </m.output>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
