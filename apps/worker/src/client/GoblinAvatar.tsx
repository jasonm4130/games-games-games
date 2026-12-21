import {
  m,
  type MotionValue,
  useMotionValue,
  useReducedMotion,
  useSpring,
  useTransform,
} from "motion/react";

import { cn } from "./cn";

const HALO_SPRING = { stiffness: 280, damping: 24, mass: 0.6 } as const;

/**
 * Circular antique-brass cameo medallion cropping the Rules Goblin's face, placed beside each
 * goblin ruling turn, the thinking indicator, the compact mobile ribbon, and the citation folio
 * footer. When active, illuminates an outer brass halo ring driven directly at 60fps from the
 * voice amplitude MotionValue with zero React re-renders.
 */
export function GoblinAvatar({
  className,
  active = false,
  amplitude,
}: {
  className?: string;
  active?: boolean;
  amplitude?: MotionValue<number>;
}) {
  const reducedMotion = Boolean(useReducedMotion());
  const fallbackAmp = useMotionValue(0);
  const ampValue = amplitude ?? fallbackAmp;
  const smoothAmp = useSpring(ampValue, HALO_SPRING);

  const haloScale = useTransform(smoothAmp, [0, 1], [1.02, 1.18]);
  const haloOpacity = useTransform(smoothAmp, [0, 1], [0.46, 0.95]);
  const haloShadow = useTransform(
    smoothAmp,
    (v) => `0 0 ${Math.round(9 + v * 15)}px rgba(244, 190, 95, ${(0.34 + v * 0.56).toFixed(2)})`,
  );

  return (
    <div aria-hidden="true" className={cn("relative h-11 w-11 shrink-0 rounded-full", className)}>
      {active ? (
        <m.span
          className="pointer-events-none absolute -inset-[2px] rounded-full border-2 border-[#f4be5f]"
          animate={
            !reducedMotion && !amplitude
              ? { scale: [1, 1.07, 1], opacity: [0.55, 0.92, 0.55] }
              : undefined
          }
          transition={
            !reducedMotion && !amplitude
              ? { duration: 1.55, ease: "easeInOut", repeat: Infinity }
              : undefined
          }
          style={
            reducedMotion
              ? {
                  scale: 1.02,
                  opacity: 0.68,
                  boxShadow: "0 0 10px rgba(244, 190, 95, 0.42)",
                }
              : amplitude
                ? {
                    scale: haloScale,
                    opacity: haloOpacity,
                    boxShadow: haloShadow,
                  }
                : {
                    boxShadow: "0 0 11px rgba(244, 190, 95, 0.45)",
                  }
          }
        />
      ) : null}

      <div
        className={cn(
          "relative h-full w-full overflow-hidden rounded-full bg-[#130b06]",
          "border-2 transition-colors duration-150",
          active ? "border-[#f6d688]" : "border-[#d4a652]/80",
        )}
        style={{
          boxShadow: active
            ? "0 2px 6px rgba(4, 2, 1, 0.6), inset 0 1px 1px rgba(255, 245, 214, 0.6)"
            : "0 2px 5px rgba(4, 2, 1, 0.58), 0 0 0 1px rgba(42, 26, 12, 0.72), inset 0 1px 1px rgba(255, 244, 210, 0.48)",
        }}
      >
        <img
          src="/art/goblin-idle.webp"
          alt=""
          decoding="async"
          draggable={false}
          className="block h-full w-full origin-[56%_36%] scale-[1.75] object-cover object-[56%_36%] select-none"
        />
        <span className="pointer-events-none absolute inset-0 rounded-full shadow-[inset_0_2px_6px_rgba(0,0,0,0.42)] ring-1 ring-[#fff0c8]/20 ring-inset" />
      </div>
    </div>
  );
}
