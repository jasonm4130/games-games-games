import { ArrowLeft, RotateCcw, Sparkles } from "lucide-react";
import { AnimatePresence, m, type MotionValue, useMotionValue } from "motion/react";
import { useEffect, useRef } from "react";

import type { Citation, GameSummary, RulesUIMessage } from "../shared/types";
import { ChatComposer } from "./ChatComposer";
import { cn } from "./cn";
import { playWoodClick } from "./foley";
import { GoblinAvatar } from "./GoblinAvatar";
import { RulingTurn } from "./RulingTurn";
import { gameBadgeFor, textOf } from "./theme";
import { useStarterQuestions } from "./useStarterQuestions";

const BADGE_SPRING = {
  type: "spring",
  stiffness: 380,
  damping: 32,
  mass: 0.85,
} as const;

const SKELETON_PILLS = ["sk-1", "sk-2", "sk-3"] as const;

interface Props {
  game: GameSummary;
  messages: RulesUIMessage[];
  isStreaming: boolean;
  onSend: (text: string) => void;
  onStop: () => void;
  onNewConversation: () => void;
  onBack: () => void;
  onOpenCitation: (citations: Citation[], index: number) => void;
  onToggleSpeak: (id: string) => void;
  speakingId: string | null;
  loadingId: string | null;
  errorId: string | null;
  /** Live normalized voice amplitude [0..1] for the active speaking equalizer. */
  amplitude?: MotionValue<number>;
}

/** The per-Game chat: the goblin's ledger of questions, each ruling cited inline and to the page. */
export function Chat({
  game,
  messages,
  isStreaming,
  onSend,
  onStop,
  onNewConversation,
  onBack,
  onOpenCitation,
  onToggleSpeak,
  speakingId,
  loadingId,
  errorId,
  amplitude,
}: Props) {
  const threadRef = useRef<HTMLDivElement>(null);
  const isNearBottomRef = useRef(true);
  const prevMessageCountRef = useRef(messages.length);
  const reducedMotionRef = useRef(false);
  const awaitingAmp = useMotionValue(0.18);
  const { questions: starters, loading: startersLoading } = useStarterQuestions(game.id);

  useEffect(() => {
    const mq = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    reducedMotionRef.current = mq?.matches ?? false;
    if (!mq) return undefined;
    const onChange = (event: MediaQueryListEvent) => {
      reducedMotionRef.current = event.matches;
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    const el = threadRef.current;
    if (!el) return undefined;
    const updateNearBottom = () => {
      const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
      isNearBottomRef.current = distanceFromBottom <= 90;
    };
    updateNearBottom();
    el.addEventListener("scroll", updateNearBottom, { passive: true });
    return () => el.removeEventListener("scroll", updateNearBottom);
  }, []);

  useEffect(() => {
    const el = threadRef.current;
    const messageCountChanged = messages.length !== prevMessageCountRef.current;
    const grew = messages.length > prevMessageCountRef.current;
    prevMessageCountRef.current = messages.length;

    if (!el || (messages.length === 0 && !isStreaming)) return;

    const lastRole = messages.at(-1)?.role;
    if (grew && lastRole === "user") {
      isNearBottomRef.current = true;
    }

    if (!isNearBottomRef.current) return;

    const behavior: ScrollBehavior =
      reducedMotionRef.current || (isStreaming && !messageCountChanged) ? "auto" : "smooth";

    if (typeof el.scrollTo === "function") {
      el.scrollTo({ top: el.scrollHeight, behavior });
    } else {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages, isStreaming]);

  const turns = messages.filter((msg) => msg.role === "user").length;
  const turnLabel = turns === 0 ? "New ledger" : turns === 1 ? "1 ruling" : `${turns} rulings`;

  const last = messages.at(-1);
  const awaiting =
    isStreaming &&
    (!last || last.role === "user" || (last.role === "assistant" && textOf(last).trim() === ""));

  return (
    <div
      data-surface="parchment"
      className={cn(
        "surface-parchment flex flex-col overflow-hidden rounded-[22px] border border-brass-400/50",
        "h-[calc(100dvh-250px)] max-h-[680px] min-h-[400px] lg:h-[calc(100dvh-148px)] lg:max-h-[820px] lg:min-h-[480px]",
        "shadow-[0_6px_16px_rgba(4,2,1,0.5),0_22px_54px_rgba(4,2,1,0.46),inset_0_1px_0_rgba(255,253,246,0.75)]",
      )}
    >
      {/* Ledger Header — dark oiled walnut & antique brass */}
      <div className="surface-walnut relative flex shrink-0 items-center justify-between gap-2.5 border-b border-brass-400/45 px-3.5 py-2.5 shadow-[0_3px_10px_rgba(8,5,2,0.32)] sm:gap-3 sm:px-5 sm:py-3">
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-1.5 left-1.5 h-2 w-2 border-t border-l border-brass-300/40"
        />
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-1.5 right-1.5 h-2 w-2 border-t border-r border-brass-300/40"
        />
        <button
          type="button"
          onClick={() => {
            playWoodClick();
            onBack();
          }}
          className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-brass-400/35 bg-walnut-950/75 px-3 py-1.5 font-mono text-[10.5px] font-medium tracking-[0.08em] text-brass-200 uppercase transition-colors hover:border-brass-300/70 hover:bg-walnut-800 hover:text-parchment-50"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Games</span>
        </button>

        <div className="flex min-w-0 flex-1 items-center justify-center gap-2.5">
          <m.span
            layoutId={`badge-${game.id}`}
            transition={BADGE_SPRING}
            aria-hidden="true"
            className="brass-socket relative block h-9 w-9 shrink-0 overflow-hidden rounded-full"
          >
            <img
              src={gameBadgeFor(game.name)}
              alt=""
              className="h-full w-full scale-[1.24] rounded-full object-cover"
              decoding="async"
              draggable={false}
            />
          </m.span>
          <span className="brass-text min-w-0 truncate font-display text-[17px] leading-none font-bold tracking-[-0.015em] sm:text-[19px]">
            {game.name}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            aria-label="Start new conversation"
            onClick={() => {
              playWoodClick();
              onNewConversation();
            }}
            disabled={messages.length === 0}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-brass-400/35 bg-walnut-950/75 px-2.5 py-1.5 font-mono text-[10.5px] font-medium tracking-[0.08em] text-brass-200 uppercase transition-colors hover:border-brass-300/70 hover:bg-walnut-800 hover:text-parchment-50 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <RotateCcw className="h-3 w-3" aria-hidden="true" />
            <span className="hidden sm:inline">New</span>
          </button>
          <span className="hidden items-center rounded-full border border-brass-400/25 bg-baize-900/80 px-2.5 py-1 font-mono text-[10px] tracking-[0.08em] text-parchment-100/90 uppercase sm:inline-flex">
            {turnLabel}
          </span>
        </div>
      </div>

      {/* Scrolling Ledger Thread */}
      <div
        ref={threadRef}
        className="scrollbar-brass flex-1 space-y-5 overflow-y-auto px-4 py-5 sm:px-6 sm:py-6"
      >
        {messages.length === 0 ? (
          <div className="flex items-start gap-3 sm:gap-3.5">
            <GoblinAvatar className="mt-0.5 h-10 w-10 shrink-0" />
            <div className="min-w-0 flex-1 space-y-3.5">
              <div className="font-mono text-[10px] font-semibold tracking-[0.14em] text-espresso-700 uppercase">
                ◆ The Goblin
              </div>
              <p className="font-serif text-[16.5px] leading-[1.6] text-espresso-950">
                Open the ledger, seeker. Ask me anything about{" "}
                <strong className="font-semibold text-espresso-950">{game.name}</strong> — rules,
                rulings, the lot — and I shall mark the very page.
              </p>
              <div className="min-h-[84px] pt-1">
                <AnimatePresence mode="wait" initial={false}>
                  {startersLoading ? (
                    <m.div
                      key="starters-loading"
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      exit={{ opacity: 0 }}
                      transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
                      className="flex flex-wrap gap-2"
                    >
                      {SKELETON_PILLS.map((id) => (
                        <span
                          key={id}
                          aria-hidden="true"
                          className="h-9 w-48 animate-pulse rounded-xl border border-brass-700/20 bg-parchment-200/65"
                        />
                      ))}
                    </m.div>
                  ) : (
                    <m.div
                      key="starters-ready"
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      exit={{ opacity: 0 }}
                      transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
                      className="flex flex-wrap gap-2"
                    >
                      {starters.map((q, i) => (
                        <m.button
                          key={q}
                          type="button"
                          disabled={isStreaming}
                          onClick={() => {
                            playWoodClick();
                            onSend(q);
                          }}
                          initial={{ opacity: 0, y: 8 }}
                          animate={{ opacity: 1, y: 0 }}
                          whileHover={{ y: -1.5 }}
                          whileTap={{ scale: 0.985 }}
                          transition={{
                            type: "spring",
                            stiffness: 320,
                            damping: 24,
                            delay: 0.04 + i * 0.04,
                          }}
                          className="group inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-brass-700/30 bg-parchment-50/90 px-3 py-2 text-left font-sans text-[13px] leading-snug font-medium text-espresso-900 shadow-[0_1px_2px_rgba(35,23,14,0.08),inset_0_1px_0_rgba(255,255,255,0.85)] transition-colors hover:border-brass-700/60 hover:bg-parchment-50 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          <Sparkles
                            className="h-3.5 w-3.5 shrink-0 text-brass-500 transition-colors group-hover:text-wax-600"
                            aria-hidden="true"
                          />
                          <span>{q}</span>
                        </m.button>
                      ))}
                    </m.div>
                  )}
                </AnimatePresence>
              </div>
            </div>
          </div>
        ) : (
          messages.map((message) => {
            if (message.role === "user") {
              return (
                <m.div
                  key={message.id}
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.18 }}
                  className="flex flex-col items-end gap-1"
                >
                  <span className="pr-1 font-mono text-[9.5px] font-semibold tracking-[0.14em] text-espresso-700/80 uppercase">
                    You asked
                  </span>
                  <div className="max-w-[85%] rounded-2xl rounded-tr-sm border border-brass-400/45 bg-gradient-to-b from-baize-800 to-baize-900 px-4 py-2.5 font-sans text-[14.5px] leading-relaxed text-parchment-50 shadow-[0_3px_10px_rgba(12,24,18,0.28),inset_0_1px_0_rgba(255,245,220,0.16)] sm:max-w-[78%]">
                    {textOf(message)}
                  </div>
                </m.div>
              );
            }

            return (
              <RulingTurn
                key={message.id}
                gameName={game.name}
                message={message}
                isStreaming={isStreaming}
                isSpeaking={speakingId === message.id}
                isLoading={loadingId === message.id}
                hasError={errorId === message.id}
                anyLoading={loadingId !== null}
                amplitude={amplitude}
                onOpenCitation={onOpenCitation}
                onToggleSpeak={onToggleSpeak}
              />
            );
          })
        )}

        {awaiting ? (
          <m.div
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            className="flex items-center gap-3 sm:gap-3.5"
          >
            <GoblinAvatar className="h-10 w-10 shrink-0" active amplitude={awaitingAmp} />
            <div className="inline-flex items-center gap-2 rounded-full border border-brass-700/25 bg-parchment-50/85 px-4 py-2 shadow-[inset_0_1px_0_rgba(255,255,255,0.85)]">
              <span className="inline-flex items-center gap-1" aria-hidden="true">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-brass-500 [animation-delay:0ms]" />
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-brass-500 [animation-delay:180ms]" />
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-brass-500 [animation-delay:360ms]" />
              </span>
              <span className="font-serif text-[14.5px] text-espresso-700 italic">
                Thumbing the tome…
              </span>
            </div>
          </m.div>
        ) : null}
      </div>

      <ChatComposer
        gameName={game.name}
        isStreaming={isStreaming}
        onSend={onSend}
        onStop={onStop}
      />
    </div>
  );
}
