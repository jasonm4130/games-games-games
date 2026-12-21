import { Search, Sparkles, Volume2, VolumeX } from "lucide-react";
import {
  AnimatePresence,
  m,
  type MotionValue,
  useMotionValue,
  useReducedMotion,
  useTransform,
} from "motion/react";
import { Tooltip } from "radix-ui";
import { type ReactNode, useState } from "react";

import { AmbientCanvas } from "./AmbientCanvas";
import { cn } from "./cn";
import { playWaxSeal } from "./foley";
import { GoblinStage } from "./Goblin";
import { GoblinAvatar } from "./GoblinAvatar";
import type { MouthShape } from "./goblinSpeech";

interface Props {
  stepLabel: string;
  ribbon: string;
  speaking: boolean;
  thinking?: boolean;
  amplitude?: MotionValue<number>;
  mouth?: MotionValue<MouthShape | null>;
  voicePeak?: boolean;
  hasLiveAudio?: boolean;
  compactMobile?: boolean;
  soundEnabled: boolean;
  onToggleSound: () => void;
  goblinMode: "25d" | "3d";
  onToggleGoblinMode: () => void;
  onFocusSearch?: () => void;
  children: ReactNode;
}

function ControlTooltip({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content
          side="bottom"
          sideOffset={8}
          className="surface-walnut z-50 rounded-lg px-2.5 py-1.5 text-xs font-medium text-parchment-50 select-none"
        >
          {label}
          <Tooltip.Arrow className="fill-walnut-800" />
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

function SpeechEqualizer({ amplitude }: { amplitude?: MotionValue<number> }) {
  const reducedMotion = Boolean(useReducedMotion());
  const fallback = useMotionValue(0.28);
  const src = amplitude ?? fallback;
  const s1 = useTransform(src, [0, 1], [0.35, 1]);
  const s2 = useTransform(src, [0, 1], [0.48, 1]);
  const s3 = useTransform(src, [0, 1], [0.3, 0.9]);

  return (
    <span aria-hidden="true" className="inline-flex h-4 items-center gap-[2px]">
      <m.span
        style={reducedMotion ? undefined : { scaleY: s1 }}
        className="h-3 w-[2px] origin-center rounded-full bg-lantern-400"
      />
      <m.span
        style={reducedMotion ? undefined : { scaleY: s2 }}
        className="h-4 w-[2px] origin-center rounded-full bg-brass-200"
      />
      <m.span
        style={reducedMotion ? undefined : { scaleY: s3 }}
        className="h-2.5 w-[2px] origin-center rounded-full bg-lantern-400"
      />
    </span>
  );
}

const RIBBON_RIVETS = [
  "top-2 left-2",
  "top-2 right-2",
  "bottom-2 left-2",
  "bottom-2 right-2",
] as const;

function SpeechQuote({ ribbon }: { ribbon: string }) {
  return (
    <AnimatePresence mode="wait" initial={false}>
      <m.p
        key={ribbon}
        layout="position"
        initial={{ opacity: 0, y: 5 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: -4 }}
        transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
        className="font-serif text-[15px] leading-relaxed text-parchment-50/95"
      >
        {ribbon}
      </m.p>
    </AnimatePresence>
  );
}

/**
 * The persistent parlour shell shared by the game catalogue and the rules chat: full-viewport
 * 2D Canvas banker's-lamp atmosphere, floating oiled-walnut & antique-brass masthead, sticky left
 * Goblin portrait stage with a stitched espresso-leather speech ribbon (collapsing cleanly on
 * mobile chat), and the right workspace column.
 */
export function Parlour({
  stepLabel,
  ribbon,
  speaking,
  thinking = false,
  amplitude,
  mouth,
  voicePeak,
  hasLiveAudio,
  compactMobile = false,
  soundEnabled,
  onToggleSound,
  goblinMode,
  onToggleGoblinMode,
  onFocusSearch,
  children,
}: Props) {
  const [lampFx, setLampFx] = useState(true);

  const statusTone = speaking
    ? "bg-lantern-400 shadow-[0_0_8px_rgba(244,190,95,0.85)]"
    : thinking
      ? "bg-brass-300 animate-pulse shadow-[0_0_6px_rgba(231,194,112,0.65)]"
      : "bg-baize-700 ring-1 ring-brass-300/40";

  const statusText = speaking ? "Speaking" : thinking ? "Consulting tome" : "The Goblin says";

  const fullStage = (
    <>
      <GoblinStage
        speaking={speaking}
        thinking={thinking}
        amplitude={amplitude}
        mouth={mouth}
        voicePeak={voicePeak}
        hasLiveAudio={hasLiveAudio}
        lampFx={lampFx}
        goblinMode={goblinMode}
      />

      <m.div
        layout
        transition={{ type: "spring", stiffness: 300, damping: 30 }}
        className={cn(
          "surface-leather relative rounded-2xl px-5 py-4 transition-colors duration-300",
          speaking &&
            "border-brass-300/65 shadow-[0_10px_28px_rgba(5,3,1,0.52),0_0_24px_rgba(244,190,95,0.18)]",
          thinking &&
            "border-brass-300/50 shadow-[0_10px_28px_rgba(5,3,1,0.52),0_0_18px_rgba(231,194,112,0.14)]",
        )}
      >
        {RIBBON_RIVETS.map((pos) => (
          <span
            key={pos}
            aria-hidden="true"
            className={cn(
              "pointer-events-none absolute h-[4px] w-[4px] rounded-full",
              "bg-[radial-gradient(circle_at_35%_30%,#fff3cc_0%,#cf9f48_55%,#623f10_100%)]",
              "shadow-[0_1px_1px_rgba(0,0,0,0.8)]",
              pos,
            )}
          />
        ))}
        <m.span
          layout="position"
          aria-hidden="true"
          className="pointer-events-none absolute -top-2 left-1/2 block h-3.5 w-3.5"
        >
          <span className="block h-full w-full -translate-x-1/2 rotate-45 border-t border-l border-brass-400/30 bg-[#271910]" />
        </m.span>
        <m.div layout="position" className="mb-1.5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 font-mono text-[10px] font-medium tracking-[0.14em] text-brass-300/90 uppercase">
            <span aria-hidden="true" className="text-brass-400">
              ◆
            </span>
            <span>{statusText}</span>
            {speaking ? <SpeechEqualizer amplitude={amplitude} /> : null}
          </div>
          <span
            aria-hidden="true"
            className={cn("h-2 w-2 rounded-full transition-colors duration-300", statusTone)}
          />
        </m.div>
        <SpeechQuote ribbon={ribbon} />
      </m.div>
    </>
  );

  return (
    <div className="relative isolate min-h-screen">
      <AmbientCanvas enabled={lampFx} />

      <div className="relative z-10 mx-auto w-full max-w-[1260px] px-4 pt-4 pb-14 sm:px-6 sm:pt-6 lg:px-8">
        <header className="surface-walnut flex flex-wrap items-center justify-between gap-3 rounded-2xl px-4 py-3 sm:px-5 sm:py-3.5">
          {/* Brand medallion + gilded wordmark */}
          <div className="flex min-w-0 items-center gap-3.5">
            <div className="brass-socket h-12 w-12 shrink-0" aria-hidden="true">
              <img
                src="/art/goblin-seal.webp"
                alt=""
                decoding="async"
                draggable={false}
                className="scale-[1.28]"
              />
            </div>

            <div className="min-w-0">
              <h1 className="font-display text-lg leading-[1.08] font-semibold tracking-[-0.015em] sm:text-[21px]">
                <span className="brass-text block">The Goblin&apos;s</span>
                <span className="brass-text block">Game Parlour</span>
              </h1>
            </div>

            <div
              aria-hidden="true"
              className="mx-1 hidden h-8 w-px bg-gradient-to-b from-transparent via-brass-400/35 to-transparent md:block"
            />
            <p className="hidden font-serif text-[13px] leading-snug text-parchment-200/75 italic md:block">
              Rules, kept
              <br />
              by a goblin
            </p>
          </div>

          {/* Session pill & tactile brass controls */}
          <div className="flex flex-wrap items-center gap-2 sm:gap-2.5">
            <div className="inline-flex max-w-[200px] items-center gap-2 rounded-full border border-brass-400/35 bg-baize-900/90 px-3 py-1.5 font-mono text-[11px] font-medium tracking-[0.07em] text-brass-200 uppercase shadow-[inset_0_1px_0_rgba(247,227,171,0.14)] sm:max-w-[250px]">
              <span
                aria-hidden="true"
                className="h-1.5 w-1.5 shrink-0 rounded-full bg-lantern-400 shadow-[0_0_6px_rgba(244,190,95,0.85)]"
              />
              <span className="truncate">{stepLabel}</span>
            </div>

            {onFocusSearch ? (
              <ControlTooltip label="Search the game catalogue (⌘K)">
                <m.button
                  type="button"
                  whileTap={{ scale: 0.96 }}
                  transition={{ type: "spring", stiffness: 450, damping: 28 }}
                  aria-label="Search the game catalogue"
                  onClick={() => {
                    playWaxSeal();
                    onFocusSearch();
                  }}
                  className="foil-sheen inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-brass-400/30 bg-walnut-800/90 px-3 py-1.5 text-xs font-medium text-parchment-100 shadow-[inset_0_1px_0_rgba(247,227,171,0.14)] transition-colors hover:border-brass-300/55 hover:bg-walnut-700/90 hover:text-brass-200"
                >
                  <Search className="h-3.5 w-3.5 text-brass-300" aria-hidden="true" />
                  <kbd className="font-mono text-[10.5px] tracking-wider text-brass-200/90">⌘K</kbd>
                </m.button>
              </ControlTooltip>
            ) : null}

            <ControlTooltip
              label={
                goblinMode === "3d"
                  ? "Switch back to 2.5D depth-parallax portrait"
                  : "Switch to experimental 3D Hunyuan3D Goblin bust (drag to spin)"
              }
            >
              <m.button
                type="button"
                whileTap={{ scale: 0.97 }}
                transition={{ type: "spring", stiffness: 450, damping: 28 }}
                aria-pressed={goblinMode === "3d"}
                aria-label="3D Goblin view"
                onClick={() => {
                  playWaxSeal();
                  onToggleGoblinMode();
                }}
                className="relative inline-flex cursor-pointer items-center rounded-full border border-brass-400/35 bg-walnut-950/90 p-0.5 font-mono text-[10px] font-semibold tracking-[0.08em] uppercase shadow-[inset_0_1px_4px_rgba(0,0,0,0.72),0_1px_0_rgba(247,227,171,0.1)]"
              >
                <span
                  className={cn(
                    "relative z-10 inline-flex items-center justify-center rounded-full px-2.5 py-1 transition-colors",
                    goblinMode === "25d" ? "text-brass-200" : "text-parchment-200/55",
                  )}
                >
                  {goblinMode === "25d" ? (
                    <m.span
                      layoutId="goblin-mode-pill"
                      transition={{ type: "spring", stiffness: 420, damping: 32 }}
                      className="absolute inset-0 -z-10 rounded-full border border-brass-300/45 bg-baize-800/95 shadow-[inset_0_1px_0_rgba(255,245,214,0.2)]"
                    />
                  ) : null}
                  2.5D
                </span>
                <span
                  className={cn(
                    "relative z-10 inline-flex items-center justify-center rounded-full px-2.5 py-1 transition-colors",
                    goblinMode === "3d" ? "text-brass-200" : "text-parchment-200/55",
                  )}
                >
                  {goblinMode === "3d" ? (
                    <m.span
                      layoutId="goblin-mode-pill"
                      transition={{ type: "spring", stiffness: 420, damping: 32 }}
                      className="absolute inset-0 -z-10 rounded-full border border-brass-300/55 bg-baize-800/95 shadow-[inset_0_1px_0_rgba(255,245,214,0.22),0_0_10px_rgba(244,190,95,0.2)]"
                    />
                  ) : null}
                  3D
                </span>
              </m.button>
            </ControlTooltip>

            <ControlTooltip
              label={
                lampFx
                  ? "Dim banker's-lamp spotlight & dust motes"
                  : "Illuminate banker's-lamp spotlight & dust motes"
              }
            >
              <m.button
                type="button"
                whileTap={{ scale: 0.96 }}
                transition={{ type: "spring", stiffness: 450, damping: 28 }}
                aria-pressed={lampFx}
                aria-label="Banker's-lamp effects"
                onClick={() => {
                  playWaxSeal();
                  setLampFx((prev) => !prev);
                }}
                className={cn(
                  "foil-sheen inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium shadow-[inset_0_1px_0_rgba(247,227,171,0.14)] transition-colors",
                  lampFx
                    ? "border-brass-300/50 bg-walnut-800/95 text-brass-200 hover:border-brass-200/70 hover:bg-walnut-700/95"
                    : "border-brass-400/20 bg-walnut-950/75 text-parchment-200/60 hover:border-brass-400/40 hover:text-parchment-100",
                )}
              >
                <Sparkles
                  className={cn(
                    "h-3.5 w-3.5 transition-colors",
                    lampFx ? "text-lantern-400" : "text-parchment-200/50",
                  )}
                  aria-hidden="true"
                />
                <span className="hidden sm:inline">Lamp FX</span>
              </m.button>
            </ControlTooltip>

            <ControlTooltip
              label={soundEnabled ? "Mute parlour sound effects" : "Enable parlour sound effects"}
            >
              <m.button
                type="button"
                whileTap={{ scale: 0.96 }}
                transition={{ type: "spring", stiffness: 450, damping: 28 }}
                aria-pressed={soundEnabled}
                aria-label="Parlour sound effects"
                onClick={() => {
                  const enabling = !soundEnabled;
                  onToggleSound();
                  if (enabling) playWaxSeal();
                }}
                className={cn(
                  "foil-sheen inline-flex cursor-pointer items-center justify-center rounded-full border p-2 shadow-[inset_0_1px_0_rgba(247,227,171,0.14)] transition-colors",
                  soundEnabled
                    ? "border-brass-300/45 bg-walnut-800/95 text-brass-200 hover:border-brass-200/70 hover:bg-walnut-700/95"
                    : "border-brass-400/20 bg-walnut-950/75 text-parchment-200/55 hover:border-brass-400/40 hover:text-parchment-100",
                )}
              >
                {soundEnabled ? (
                  <Volume2 className="h-3.5 w-3.5 text-brass-300" aria-hidden="true" />
                ) : (
                  <VolumeX className="h-3.5 w-3.5 text-parchment-200/55" aria-hidden="true" />
                )}
              </m.button>
            </ControlTooltip>
          </div>
        </header>

        <main className="mt-6 grid grid-cols-1 items-start gap-6 lg:mt-8 lg:grid-cols-[360px_minmax(0,1fr)] lg:gap-10 xl:gap-12">
          <section className="min-w-0 lg:sticky lg:top-6">
            {compactMobile ? (
              <m.div
                layout
                transition={{ type: "spring", stiffness: 300, damping: 30 }}
                className="surface-leather flex items-center gap-3.5 rounded-2xl px-3.5 py-3 lg:hidden"
              >
                <m.div layout="position" className="shrink-0">
                  <GoblinAvatar className="h-11 w-11" active={speaking} amplitude={amplitude} />
                </m.div>
                <div className="min-w-0 flex-1">
                  <m.div
                    layout="position"
                    className="mb-0.5 flex items-center gap-2 font-mono text-[10px] font-medium tracking-[0.14em] text-brass-300/90 uppercase"
                  >
                    <span aria-hidden="true" className="text-brass-400">
                      ◆
                    </span>
                    <span>{statusText}</span>
                    <span
                      aria-hidden="true"
                      className={cn(
                        "ml-auto h-1.5 w-1.5 rounded-full transition-colors duration-300",
                        statusTone,
                      )}
                    />
                  </m.div>
                  <SpeechQuote ribbon={ribbon} />
                </div>
              </m.div>
            ) : null}

            {/* Keep fullStage in a single stable DOM slot so WebGL context survives Catalogue <-> Chat */}
            <div
              className={cn(
                "mx-auto flex w-full max-w-[360px] flex-col gap-4 lg:mx-0 lg:max-w-none",
                compactMobile && "hidden lg:flex",
              )}
            >
              {fullStage}
            </div>
          </section>

          <section className="relative min-w-0">{children}</section>
        </main>
      </div>
    </div>
  );
}
