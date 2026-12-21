import { ArrowRight, BookOpen, Search, Sparkles, X } from "lucide-react";
import {
  AnimatePresence,
  m,
  useMotionValue,
  useReducedMotion,
  useSpring,
  useTransform,
} from "motion/react";
import { type PointerEvent, useEffect, useMemo, useRef, useState } from "react";

import type { GameSummary } from "../shared/types";
import { cn } from "./cn";
import { playWoodClick } from "./foley";
import { gameBadgeFor, tokenColorFor } from "./theme";

interface Props {
  games: GameSummary[];
  /** True once listGames has resolved — distinguishes "loading" from a genuinely empty shelf. */
  ready: boolean;
  onPick: (id: string) => void;
  onAbout: () => void;
  /** Incremented by parent keyboard shortcut (⌘K / Ctrl+K / `/`) to focus the search input. */
  focusSearchTick?: number;
}

function gameMetaLabel(game: GameSummary): string {
  const parts: string[] = [];
  if (game.edition) parts.push(`${game.edition} ed.`);
  const docs = game.documentCount ?? 0;
  const exps = game.expansionCount ?? 0;
  if (exps > 0) parts.push(`+${exps} exp.`);
  else if (docs === 1) parts.push("Base rules");
  else if (docs > 1) parts.push(`${docs} books`);
  return parts.length > 0 ? parts.join(" · ") : "In the hoard";
}

const BADGE_SPRING = {
  type: "spring",
  stiffness: 380,
  damping: 32,
  mass: 0.85,
} as const;

const CARD_SPRING = {
  type: "spring",
  stiffness: 300,
  damping: 24,
  mass: 0.7,
} as const;

const LAYOUT_SPRING = {
  type: "spring",
  stiffness: 340,
  damping: 30,
  mass: 0.75,
} as const;

const GRID_VARIANTS = {
  hidden: {},
  visible: {
    transition: {
      staggerChildren: 0.032,
      delayChildren: 0.02,
    },
  },
} as const;

const CARD_VARIANTS = {
  hidden: { opacity: 0, y: 12 },
  visible: {
    opacity: 1,
    y: 0,
    transition: CARD_SPRING,
  },
  exit: {
    opacity: 0,
    scale: 0.96,
    transition: { duration: 0.14, ease: [0.22, 1, 0.36, 1] },
  },
} as const;

/** Tracks whether the shelf cards have already performed their initial mount stagger. */
let hasAnimatedCatalogue = false;

function FeaturedPickCard({
  game,
  reducedMotion,
  onPick,
}: {
  game: GameSummary;
  reducedMotion: boolean;
  onPick: (id: string) => void;
}) {
  const pointerX = useMotionValue(50);
  const pointerY = useMotionValue(50);
  const glowOpacity = useMotionValue(0);

  const smoothX = useSpring(pointerX, { stiffness: 260, damping: 28, mass: 0.5 });
  const smoothY = useSpring(pointerY, { stiffness: 260, damping: 28, mass: 0.5 });
  const smoothOpacity = useSpring(glowOpacity, { stiffness: 220, damping: 26 });

  const tiltX = useTransform(smoothY, [0, 100], [3, -3]);
  const tiltY = useTransform(smoothX, [0, 100], [-3, 3]);

  const sheenBg = useTransform([smoothX, smoothY], (values: number[]) => {
    const x = values[0] ?? 50;
    const y = values[1] ?? 50;
    return `radial-gradient(300px circle at ${x}% ${y}%, rgba(244, 198, 108, 0.24), rgba(231, 194, 112, 0.08) 42%, transparent 72%)`;
  });

  function handlePointerMove(event: PointerEvent<HTMLButtonElement>) {
    if (reducedMotion) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    pointerX.set(((event.clientX - rect.left) / rect.width) * 100);
    pointerY.set(((event.clientY - rect.top) / rect.height) * 100);
    glowOpacity.set(1);
  }

  function handlePointerLeave() {
    pointerX.set(50);
    pointerY.set(50);
    glowOpacity.set(0);
  }

  return (
    <div className="[perspective:900px]">
      <m.button
        type="button"
        onClick={() => onPick(game.id)}
        onPointerMove={handlePointerMove}
        onPointerLeave={handlePointerLeave}
        style={reducedMotion ? undefined : { rotateX: tiltX, rotateY: tiltY }}
        whileHover={reducedMotion ? undefined : { y: -3 }}
        whileTap={reducedMotion ? undefined : { scale: 0.99 }}
        transition={CARD_SPRING}
        className={cn(
          "surface-walnut foil-sheen group relative flex w-full cursor-pointer items-center gap-4 overflow-hidden rounded-[22px] border border-brass-400/50 p-4 text-left sm:gap-5 sm:p-5",
          "shadow-[0_6px_16px_rgba(4,2,1,0.52),0_20px_46px_rgba(4,2,1,0.44),inset_0_1px_0_rgba(255,245,214,0.24),inset_0_0_0_1px_rgba(231,194,112,0.1)]",
          "transition-colors hover:border-brass-300/80",
        )}
      >
        <m.span
          aria-hidden="true"
          className="pointer-events-none absolute inset-0"
          style={{ background: sheenBg, opacity: smoothOpacity }}
        />
        {/* Corner brass filigree ticks */}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-2.5 left-2.5 h-2.5 w-2.5 border-t border-l border-brass-300/45"
        />
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-2.5 right-2.5 h-2.5 w-2.5 border-t border-r border-brass-300/45"
        />
        <span
          aria-hidden="true"
          className="pointer-events-none absolute bottom-2.5 left-2.5 h-2.5 w-2.5 border-b border-l border-brass-300/45"
        />
        <span
          aria-hidden="true"
          className="pointer-events-none absolute right-2.5 bottom-2.5 h-2.5 w-2.5 border-r border-b border-brass-300/45"
        />

        <span
          className="absolute inset-y-2 left-0 w-[3px] rounded-r-full opacity-95"
          aria-hidden="true"
          style={{
            background: `linear-gradient(180deg, transparent 0%, ${tokenColorFor(game.id)} 22%, ${tokenColorFor(game.id)} 78%, transparent 100%)`,
          }}
        />
        <m.span
          layoutId={`badge-${game.id}`}
          transition={BADGE_SPRING}
          aria-hidden="true"
          className="brass-socket relative ml-1.5 block h-[76px] w-[76px] shrink-0 overflow-hidden rounded-full"
        >
          <img
            src={gameBadgeFor(game.name)}
            alt=""
            className="h-full w-full scale-[1.24] rounded-full object-cover"
            decoding="async"
            draggable={false}
          />
        </m.span>

        <span className="relative min-w-0 flex-1">
          <span className="inline-flex items-center gap-1.5 font-mono text-[10px] font-semibold tracking-[0.16em] text-brass-300 uppercase">
            <Sparkles className="h-3 w-3 text-lantern-400" aria-hidden="true" />
            Collector's Pick
          </span>
          <span className="brass-text mt-1 block truncate font-display text-[clamp(24px,2.9vw,30px)] leading-tight font-bold tracking-[-0.015em]">
            {game.name}
          </span>
          <span className="mt-1 block font-serif text-[14.5px] leading-snug text-parchment-200/80">
            {gameMetaLabel(game)} — every rule indexed, cited to the page.
          </span>
        </span>

        <span className="relative hidden shrink-0 items-center gap-1.5 rounded-full border border-brass-200/60 bg-gradient-to-b from-brass-200 via-brass-400 to-brass-500 px-4 py-2 font-mono text-[10.5px] font-bold tracking-[0.1em] text-espresso-950 uppercase shadow-[0_3px_8px_rgba(4,2,1,0.52),inset_0_1px_0_rgba(255,250,235,0.68)] transition-transform duration-150 group-hover:translate-x-0.5 sm:inline-flex">
          Open Tome
          <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
        </span>
      </m.button>
    </div>
  );
}

/** The picker: live search filter, featured box art, and the rest of the hoard on the shelf. */
export function Catalogue({ games, ready, onPick, onAbout, focusSearchTick = 0 }: Props) {
  const [filter, setFilter] = useState("");
  const [shouldStagger] = useState(() => !hasAnimatedCatalogue);
  const reducedMotion = Boolean(useReducedMotion());
  const searchInputRef = useRef<HTMLInputElement>(null);
  const lastFocusTickRef = useRef(0);
  const showSearch = games.length > 6;

  useEffect(() => {
    if (games.length > 0) {
      hasAnimatedCatalogue = true;
    }
  }, [games.length]);

  useEffect(() => {
    if (focusSearchTick <= 0 || focusSearchTick === lastFocusTickRef.current) return undefined;
    lastFocusTickRef.current = focusSearchTick;
    const raf = requestAnimationFrame(() => {
      searchInputRef.current?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [focusSearchTick]);

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return games;
    return games.filter(
      (g) => g.name.toLowerCase().includes(q) || g.edition?.toLowerCase().includes(q),
    );
  }, [games, filter]);

  const [featured, ...hoard] = filtered;
  const showFeatured = Boolean(featured) && !filter.trim();
  const shelfGames = showFeatured ? hoard : filtered;

  function handlePick(id: string) {
    playWoodClick();
    onPick(id);
  }

  function handleCardSpotlight(event: PointerEvent<HTMLButtonElement>) {
    if (reducedMotion) return;
    const el = event.currentTarget;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    el.style.setProperty(
      "--mx",
      `${(((event.clientX - rect.left) / rect.width) * 100).toFixed(1)}%`,
    );
    el.style.setProperty(
      "--my",
      `${(((event.clientY - rect.top) / rect.height) * 100).toFixed(1)}%`,
    );
  }

  return (
    <div className="flex flex-col gap-5 sm:gap-6">
      <div>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="mb-1 inline-flex items-center gap-1.5 font-mono text-[10px] font-medium tracking-[0.18em] text-brass-300/85 uppercase">
              <span aria-hidden="true" className="text-brass-400">
                ◆
              </span>
              <span>The Parlour Archive</span>
            </div>
            <h2 className="editorial-heading font-display text-[clamp(28px,3.4vw,36px)] leading-[1.06] font-bold tracking-[-0.02em]">
              Choose thy game
            </h2>
            <p className="mt-1.5 max-w-[54ch] font-serif text-[15.5px] leading-[1.52] text-parchment-200/85">
              Pick a game and the goblin throws open its rulebook — ask as many questions as you
              like. Every ruling comes with the very page.
            </p>
          </div>
          {games.length > 0 ? (
            <span className="mt-1 inline-flex shrink-0 items-center rounded-full border border-brass-400/45 bg-walnut-950/75 px-3 py-1 font-mono text-[10.5px] font-medium tracking-[0.12em] text-brass-200 uppercase shadow-[inset_0_1px_0_rgba(255,245,220,0.12)]">
              {games.length} {games.length === 1 ? "game" : "games"}
            </span>
          ) : null}
        </div>
        <div
          aria-hidden="true"
          className="mt-4 h-px w-full bg-gradient-to-r from-brass-400/45 via-brass-400/18 to-transparent"
        />
      </div>

      {showSearch ? (
        <div className="group relative flex items-center rounded-2xl border border-brass-400/35 bg-walnut-950/85 shadow-[inset_0_2px_8px_rgba(0,0,0,0.6),0_1px_0_rgba(255,245,220,0.08)] transition-[border-color,box-shadow] duration-150 focus-within:border-brass-300/80 focus-within:shadow-[inset_0_2px_8px_rgba(0,0,0,0.6),0_0_0_3px_rgba(244,190,95,0.18)]">
          <Search
            className="pointer-events-none ml-4 h-4 w-4 shrink-0 text-brass-300/75 transition-colors group-focus-within:text-brass-200"
            aria-hidden="true"
          />
          <input
            ref={searchInputRef}
            type="search"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Find a game on the shelf… (e.g. Flip 7, Catan)"
            aria-label="Filter games"
            className="w-full bg-transparent px-3 py-3 text-base text-parchment-50 placeholder:text-parchment-200/60 focus:outline-none sm:text-sm [&::-webkit-search-cancel-button]:hidden"
          />
          {filter ? (
            <button
              type="button"
              onClick={() => {
                setFilter("");
                searchInputRef.current?.focus();
              }}
              aria-label="Clear search"
              className="mr-3 inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full border border-brass-400/30 bg-walnut-800/80 text-brass-200 transition-colors hover:border-brass-300/60 hover:bg-walnut-700 hover:text-parchment-50"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          ) : (
            <kbd className="mr-3 hidden shrink-0 items-center rounded-md border border-brass-400/30 bg-walnut-800/70 px-2 py-0.5 font-mono text-[10px] font-medium tracking-[0.06em] text-brass-200/75 sm:inline-flex">
              ⌘K
            </kbd>
          )}
        </div>
      ) : null}

      {games.length === 0 ? (
        <div className="surface-walnut rounded-2xl border border-brass-400/25 px-6 py-10 text-center font-serif text-base text-parchment-200/85">
          {ready
            ? "The shelf is bare — no games have been onboarded yet."
            : "Prising open the goblin's cabinet…"}
        </div>
      ) : filtered.length === 0 ? (
        <div className="surface-walnut rounded-2xl border border-brass-400/25 px-6 py-10 text-center font-serif text-base text-parchment-200/85">
          No tome matches “{filter.trim()}” — clear the search to see all {games.length} games.
        </div>
      ) : (
        <>
          {showFeatured && featured ? (
            <FeaturedPickCard game={featured} reducedMotion={reducedMotion} onPick={handlePick} />
          ) : null}

          {shelfGames.length > 0 ? (
            <div className="flex flex-col gap-3">
              {showFeatured ? (
                <div className="flex items-center gap-3 pt-1">
                  <span className="font-mono text-[10.5px] font-medium tracking-[0.14em] text-brass-200/80 uppercase">
                    ◆ More in the hoard
                  </span>
                  <span
                    className="h-px flex-1 bg-gradient-to-r from-brass-400/40 to-transparent"
                    aria-hidden="true"
                  />
                </div>
              ) : null}

              <m.div
                variants={GRID_VARIANTS}
                initial={shouldStagger ? "hidden" : false}
                animate="visible"
                className="relative grid grid-cols-2 gap-3.5 sm:grid-cols-3 sm:gap-4"
              >
                <AnimatePresence mode="popLayout" initial={shouldStagger}>
                  {shelfGames.map((game) => {
                    const accent = tokenColorFor(game.id);
                    return (
                      <m.button
                        type="button"
                        key={game.id}
                        layout="position"
                        variants={CARD_VARIANTS}
                        exit="exit"
                        onClick={() => handlePick(game.id)}
                        onPointerMove={handleCardSpotlight}
                        whileHover={reducedMotion ? undefined : { y: -3 }}
                        whileTap={reducedMotion ? undefined : { scale: 0.985 }}
                        transition={{ ...CARD_SPRING, layout: LAYOUT_SPRING }}
                        className="card-folio foil-sheen group flex min-h-[126px] cursor-pointer flex-col justify-between gap-3 rounded-2xl p-3.5 pl-4 text-left transition-colors hover:border-brass-300/75 sm:p-4 sm:pl-4.5"
                      >
                        {/* Tapered enamel vertical inlay */}
                        <span
                          className="pointer-events-none absolute inset-y-2.5 left-0 w-[3px] rounded-r-full opacity-90 transition-opacity duration-200 group-hover:opacity-100"
                          aria-hidden="true"
                          style={{
                            background: `linear-gradient(180deg, transparent 0%, ${accent} 24%, ${accent} 76%, transparent 100%)`,
                          }}
                        />

                        {/* Top row: large medallion socket + embossed brass meta pill */}
                        <span className="relative flex w-full items-start justify-between gap-2">
                          <m.span
                            layoutId={`badge-${game.id}`}
                            transition={BADGE_SPRING}
                            aria-hidden="true"
                            className="brass-socket relative block h-[56px] w-[56px] shrink-0 overflow-hidden rounded-full"
                          >
                            <img
                              src={gameBadgeFor(game.name)}
                              alt=""
                              className="h-full w-full scale-[1.24] rounded-full object-cover"
                              decoding="async"
                              draggable={false}
                            />
                          </m.span>

                          <span className="inline-flex max-w-[96px] shrink-0 items-center truncate rounded-full border border-brass-400/25 bg-walnut-950/65 px-2 py-0.5 font-mono text-[9.5px] font-medium tracking-[0.06em] text-brass-200/80 shadow-[inset_0_1px_0_rgba(255,245,214,0.08)]">
                            {gameMetaLabel(game)}
                          </span>
                        </span>

                        {/* Bottom row: display title + wax pip + hover cue arrow */}
                        <span className="relative flex w-full min-w-0 items-end justify-between gap-2">
                          <span className="min-w-0 flex-1">
                            <span className="line-clamp-2 font-display text-[15.5px] leading-snug font-semibold text-parchment-50 transition-colors group-hover:text-brass-200 sm:text-[16.5px]">
                              {game.name}
                            </span>
                          </span>
                          <span className="mb-0.5 inline-flex shrink-0 items-center gap-1.5">
                            <span
                              aria-hidden="true"
                              className="h-2 w-2 rounded-full opacity-80 ring-1 ring-brass-200/25 transition-opacity group-hover:opacity-0"
                              style={{ background: accent }}
                            />
                            <ArrowRight
                              aria-hidden="true"
                              className="-ml-3.5 h-3.5 w-3.5 -translate-x-1 text-brass-300 opacity-0 transition-all duration-150 group-hover:translate-x-0 group-hover:opacity-100"
                            />
                          </span>
                        </span>
                      </m.button>
                    );
                  })}
                </AnimatePresence>
              </m.div>
            </div>
          ) : null}
        </>
      )}

      <div className="pt-1">
        <button
          type="button"
          onClick={onAbout}
          className="group inline-flex cursor-pointer items-center gap-2 rounded-full border border-transparent px-1 py-1 font-mono text-[11px] font-medium tracking-[0.12em] text-brass-200/80 uppercase transition-colors hover:text-brass-200"
        >
          <BookOpen className="h-3.5 w-3.5 text-brass-300/80" aria-hidden="true" />
          <span>About the parlour</span>
          <ArrowRight
            className="h-3.5 w-3.5 transition-transform duration-150 group-hover:translate-x-0.5"
            aria-hidden="true"
          />
        </button>
      </div>
    </div>
  );
}
