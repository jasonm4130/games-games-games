import { BookOpen, Check, Copy, Volume2, VolumeX } from "lucide-react";
import { m, type MotionValue, useMotionValue, useSpring, useTransform } from "motion/react";
import { useEffect, useRef, useState } from "react";

import type { Citation, RulesUIMessage } from "../shared/types";
import { cn } from "./cn";
import { playParchmentRustle, playWaxSeal } from "./foley";
import { GoblinAvatar } from "./GoblinAvatar";
import { RulingText } from "./markdown";
import { citationsOf, sourceLabel, textOf } from "./theme";

const EQUALIZER_BARS = [
  { id: "eq-0", weight: 0.68, stiffness: 320, damping: 20 },
  { id: "eq-1", weight: 1.0, stiffness: 380, damping: 18 },
  { id: "eq-2", weight: 0.84, stiffness: 340, damping: 19 },
  { id: "eq-3", weight: 0.56, stiffness: 290, damping: 22 },
] as const;

function EqualizerBar({
  amplitude,
  weight,
  stiffness,
  damping,
}: {
  amplitude: MotionValue<number>;
  weight: number;
  stiffness: number;
  damping: number;
}) {
  const target = useTransform(amplitude, (v) =>
    Math.max(0.22, Math.min(1, 0.22 + v * 0.98 * weight)),
  );
  const scaleY = useSpring(target, { stiffness, damping, mass: 0.35 });

  return (
    <m.span
      className="h-full w-[2.5px] origin-bottom rounded-full bg-lantern-400"
      style={{ scaleY }}
    />
  );
}

interface Props {
  gameName: string;
  message: RulesUIMessage;
  isStreaming: boolean;
  isSpeaking: boolean;
  isLoading: boolean;
  hasError: boolean;
  anyLoading: boolean;
  amplitude?: MotionValue<number>;
  onOpenCitation: (citations: Citation[], index: number) => void;
  onToggleSpeak: (id: string) => void;
}

/** A single assistant ruling turn in the ledger thread, with citations, TTS equalizer, and copy. */
export function RulingTurn({
  gameName,
  message,
  isStreaming,
  isSpeaking,
  isLoading,
  hasError,
  anyLoading,
  amplitude,
  onOpenCitation,
  onToggleSpeak,
}: Props) {
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const fallbackAmplitude = useMotionValue(0);
  const liveAmplitude = amplitude ?? fallbackAmplitude;

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const text = textOf(message);
  const cites = citationsOf(message);
  if (text.trim() === "" && cites.length === 0) return null;

  async function copyRuling() {
    const footer =
      cites.length > 0
        ? `\n\nSources (${gameName}): ${cites
            .map(
              (c, i) =>
                `[${i + 1}] ${c.documentTitle}${sourceLabel(c) ? ` (${sourceLabel(c)})` : ""}`,
            )
            .join(", ")}`
        : "";
    try {
      await navigator.clipboard.writeText(`${text.trim()}${footer}`);
      playWaxSeal();
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopied(false);
      }, 1800);
    } catch {
      /* ignore clipboard denial */
    }
  }

  return (
    <m.div
      initial={{ opacity: 0, y: 10, scale: 0.99 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ type: "spring", stiffness: 300, damping: 28, mass: 0.8 }}
      className="flex items-start gap-3 sm:gap-3.5"
    >
      <GoblinAvatar
        className="mt-0.5 h-10 w-10 shrink-0"
        active={isSpeaking}
        amplitude={isSpeaking ? liveAmplitude : undefined}
      />
      <div className="min-w-0 flex-1 border-b border-espresso-700/12 pb-5">
        <div className="mb-1.5 font-mono text-[10px] font-semibold tracking-[0.14em] text-espresso-700 uppercase">
          ◆ The Goblin
        </div>

        <div className="font-serif text-[16px] leading-[1.66] text-espresso-950">
          <RulingText
            text={text}
            citations={cites}
            onOpenCitation={(_, n) => onOpenCitation(cites, n - 1)}
          />
        </div>

        {cites.length > 0 ? (
          <div className="mt-3.5 flex flex-wrap items-center gap-1.5">
            <span className="mr-0.5 font-mono text-[9.5px] font-semibold tracking-[0.12em] text-espresso-700/80 uppercase">
              Sources
            </span>
            {cites.map((citation, i) => {
              const page = sourceLabel(citation);
              return (
                <button
                  key={citation.chunkId}
                  type="button"
                  onClick={() => {
                    playParchmentRustle();
                    onOpenCitation(cites, i);
                  }}
                  className="inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-full border border-brass-700/30 bg-parchment-50/90 py-1 pr-2.5 pl-1 text-left transition-all hover:-translate-y-px hover:border-wax-600/50 hover:bg-parchment-50 hover:shadow-[0_2px_6px_rgba(35,23,14,0.12)]"
                >
                  <span className="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-wax-600 px-1 font-mono text-[10px] font-bold text-parchment-50 shadow-[inset_0_1px_0_rgba(255,235,220,0.3)]">
                    {i + 1}
                  </span>
                  <BookOpen className="h-3 w-3 shrink-0 text-espresso-700/70" aria-hidden="true" />
                  <span className="truncate font-sans text-[12px] font-semibold text-espresso-900">
                    {citation.documentTitle}
                  </span>
                  {page ? (
                    <span className="shrink-0 font-mono text-[10px] text-espresso-700/80">
                      {page}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        ) : null}

        {text.trim() !== "" ? (
          <div className="mt-3.5 flex flex-wrap items-center gap-2">
            {hasError ? (
              <span
                role="alert"
                className="inline-flex items-center gap-1.5 rounded-full border border-wax-600/35 bg-wax-600/10 px-3 py-1 font-mono text-[10.5px] font-medium text-wax-700"
              >
                <VolumeX className="h-3.5 w-3.5" aria-hidden="true" />
                Couldn&apos;t read that aloud
              </span>
            ) : (
              <button
                type="button"
                onClick={() => onToggleSpeak(message.id)}
                disabled={isStreaming || (anyLoading && !isLoading)}
                aria-label={isSpeaking ? "Stop reading" : "Read this ruling aloud"}
                className={cn(
                  "inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1 font-mono text-[10.5px] font-semibold tracking-[0.06em] uppercase transition-all",
                  isSpeaking
                    ? "border-brass-400 bg-walnut-900 text-brass-200 shadow-[0_0_12px_rgba(244,190,95,0.28)]"
                    : "border-brass-700/30 bg-parchment-200/70 text-espresso-900 hover:border-brass-700/55 hover:bg-parchment-50",
                  "disabled:cursor-not-allowed disabled:opacity-45",
                )}
              >
                {isSpeaking ? (
                  <>
                    <span className="inline-flex h-3 items-end gap-[2px]" aria-hidden="true">
                      {EQUALIZER_BARS.map((bar) => (
                        <EqualizerBar
                          key={bar.id}
                          amplitude={liveAmplitude}
                          weight={bar.weight}
                          stiffness={bar.stiffness}
                          damping={bar.damping}
                        />
                      ))}
                    </span>
                    Speaking…
                  </>
                ) : isLoading ? (
                  <>
                    <Volume2 className="h-3.5 w-3.5 animate-pulse" aria-hidden="true" />
                    Summoning voice…
                  </>
                ) : (
                  <>
                    <Volume2 className="h-3.5 w-3.5 text-brass-700" aria-hidden="true" />
                    Hear it read aloud
                  </>
                )}
              </button>
            )}

            <button
              type="button"
              onClick={() => void copyRuling()}
              aria-label="Copy ruling"
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-brass-700/25 bg-transparent px-3 py-1 font-mono text-[10.5px] font-medium tracking-[0.06em] text-espresso-700 uppercase transition-colors hover:border-brass-700/50 hover:bg-parchment-50/70 hover:text-espresso-950"
            >
              {copied ? (
                <>
                  <Check className="h-3.5 w-3.5 text-baize-700" aria-hidden="true" />
                  <span className="text-baize-700">Copied</span>
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Copy ruling</span>
                </>
              )}
            </button>
          </div>
        ) : null}
      </div>
    </m.div>
  );
}
