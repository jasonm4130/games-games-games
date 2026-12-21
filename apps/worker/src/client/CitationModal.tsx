import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { AnimatePresence, m } from "motion/react";
import { Dialog } from "radix-ui";
import { useEffect, useRef, useState } from "react";

import type { Citation } from "../shared/types";
import { playParchmentRustle } from "./foley";
import { GoblinAvatar } from "./GoblinAvatar";
import { pageLabel } from "./theme";

const PAGE_VARIANTS = {
  enter: (dir: number) => ({ opacity: 0, x: dir * 18 }),
  center: { opacity: 1, x: 0 },
  exit: (dir: number) => ({ opacity: 0, x: dir * -18 }),
};

interface Props {
  citations: Citation[];
  /** 0-based index into `citations` currently being displayed. */
  index: number;
  onChangeIndex: (nextIndex: number) => void;
  onClose: () => void;
  /** Controlled open state; defaults to `citations.length > 0`. */
  open?: boolean;
}

/**
 * The full retrieved passage, presented as an open archival folio powered by Radix Dialog.
 * Supports prev/next buttons and ArrowLeft / ArrowRight / Escape keyboard navigation.
 */
export function CitationModal({ citations, index, onChangeIndex, onClose, open }: Props) {
  const isOpen = open ?? citations.length > 0;
  const wasOpenRef = useRef(false);
  const [paging, setPaging] = useState({ index, dir: 1 });
  if (paging.index !== index) {
    setPaging({ index, dir: index >= paging.index ? 1 : -1 });
  }
  const dir = paging.dir;
  const citation = citations[index] ?? citations[0];
  const n = index + 1;
  const hasPrev = index > 0;
  const hasNext = index < citations.length - 1;
  const visible = isOpen && Boolean(citation);

  useEffect(() => {
    if (isOpen && !wasOpenRef.current) {
      playParchmentRustle();
    }
    wasOpenRef.current = isOpen;
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return undefined;
    function onKey(event: KeyboardEvent) {
      if (event.key === "ArrowLeft" && index > 0) {
        playParchmentRustle();
        onChangeIndex(index - 1);
      } else if (event.key === "ArrowRight" && index < citations.length - 1) {
        playParchmentRustle();
        onChangeIndex(index + 1);
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [isOpen, onChangeIndex, index, citations.length]);

  const page = citation ? pageLabel(citation) : "";
  const section = citation?.headingPath ?? "";
  const paragraphs = citation
    ? citation.text
        .split(/\n+/)
        .filter((line) => line.trim() !== "")
        .map((line, pos) => ({ id: `${citation.chunkId}-${pos}-${line.slice(0, 20)}`, text: line }))
    : [];

  return (
    <Dialog.Root
      open={visible}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
    >
      <Dialog.Portal forceMount>
        <AnimatePresence>
          {visible && citation ? (
            <Dialog.Overlay key="citation-overlay" asChild forceMount>
              <m.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0, transition: { duration: 0.16, ease: [0.22, 1, 0.36, 1] } }}
                transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
                className="fixed inset-0 z-50 bg-walnut-950/78 backdrop-blur-[3px]"
              />
            </Dialog.Overlay>
          ) : null}
        </AnimatePresence>

        <AnimatePresence>
          {visible && citation ? (
            <div
              key="citation-positioner"
              className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6"
            >
              <Dialog.Content asChild forceMount>
                <m.div
                  data-surface="parchment"
                  initial={{ opacity: 0, y: 16, scale: 0.96 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{
                    opacity: 0,
                    y: 10,
                    scale: 0.97,
                    pointerEvents: "none",
                    transition: { duration: 0.16, ease: [0.22, 1, 0.36, 1] },
                  }}
                  transition={{ type: "spring", stiffness: 320, damping: 28, mass: 0.8 }}
                  className="surface-parchment pointer-events-auto relative flex max-h-[84vh] w-full max-w-[680px] flex-col overflow-hidden rounded-[22px] border border-brass-400/55 shadow-[0_24px_80px_rgba(4,2,1,0.72),inset_0_1px_0_rgba(255,253,246,0.85)] focus:outline-none"
                >
                  {/* Dovetailed crimson satin bookmark ribbon */}
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute top-0 right-14 z-10 h-14 w-6 bg-gradient-to-b from-wax-600 via-wax-700 to-[#4f1215] shadow-[0_4px_10px_rgba(0,0,0,0.4)] [clip-path:polygon(0_0,100%_0,100%_100%,50%_80%,0_100%)] sm:right-16 sm:h-16 sm:w-7"
                  />

                  {/* Walnut & Brass Folio Header */}
                  <header className="surface-walnut relative flex shrink-0 items-start justify-between gap-4 border-b border-brass-400/45 px-5 py-4 pr-14 sm:px-7 sm:py-5 sm:pr-24">
                    <div className="min-w-0 flex-1">
                      <div className="font-mono text-[10px] font-medium tracking-[0.16em] text-brass-300/85 uppercase">
                        Retrieved from the rulebook
                      </div>
                      <Dialog.Title className="brass-text mt-1 font-display text-[clamp(20px,2.8vw,25px)] leading-tight font-bold tracking-[-0.015em]">
                        {citation.documentTitle}
                      </Dialog.Title>
                      <div className="mt-2.5 flex flex-wrap items-center gap-2">
                        <Dialog.Description asChild>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="inline-flex items-center rounded-full border border-brass-400/35 bg-baize-900/90 px-2.5 py-0.5 font-mono text-[10px] font-medium tracking-[0.08em] text-parchment-100 uppercase">
                              {citation.gameName}
                            </span>
                            <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-wax-600 px-1.5 font-mono text-[10px] font-bold text-parchment-50 shadow-[inset_0_1px_0_rgba(255,235,220,0.3)]">
                              [{n}]
                            </span>
                            {page ? (
                              <span className="font-mono text-[10.5px] font-medium tracking-[0.06em] text-brass-200/90">
                                {page}
                              </span>
                            ) : null}
                          </div>
                        </Dialog.Description>
                        {citations.length > 1 ? (
                          <span className="inline-flex items-center gap-1 rounded-full border border-brass-400/35 bg-walnut-950/70 px-1 py-0.5 font-mono text-[10px] text-brass-200">
                            <button
                              type="button"
                              disabled={!hasPrev}
                              onClick={() => {
                                playParchmentRustle();
                                onChangeIndex(index - 1);
                              }}
                              aria-label="Previous citation"
                              className="inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded-full transition-colors hover:bg-walnut-700 hover:text-parchment-50 disabled:cursor-not-allowed disabled:opacity-35"
                            >
                              <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                            <span className="px-1 tabular-nums">
                              {n}/{citations.length}
                            </span>
                            <button
                              type="button"
                              disabled={!hasNext}
                              onClick={() => {
                                playParchmentRustle();
                                onChangeIndex(index + 1);
                              }}
                              aria-label="Next citation"
                              className="inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded-full transition-colors hover:bg-walnut-700 hover:text-parchment-50 disabled:cursor-not-allowed disabled:opacity-35"
                            >
                              <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          </span>
                        ) : null}
                      </div>
                    </div>

                    <Dialog.Close asChild>
                      <button
                        type="button"
                        aria-label="Close"
                        className="absolute top-4 right-4 z-20 inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border border-brass-400/40 bg-walnut-950/85 text-brass-200 transition-colors hover:border-brass-300/80 hover:bg-walnut-800 hover:text-parchment-50"
                      >
                        <X className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </Dialog.Close>
                  </header>

                  {/* Archival Passage Body */}
                  <div className="scrollbar-brass flex-1 overflow-x-hidden overflow-y-auto px-6 py-5 sm:px-8 sm:py-6">
                    <AnimatePresence mode="wait" initial={false} custom={dir}>
                      <m.div
                        key={citation.chunkId}
                        custom={dir}
                        variants={PAGE_VARIANTS}
                        initial="enter"
                        animate="center"
                        exit="exit"
                        transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
                        className="space-y-3.5"
                      >
                        {section ? (
                          <div className="border-b border-espresso-700/18 pb-3">
                            <div className="font-display text-[19px] leading-snug font-bold text-espresso-950">
                              {section.split(" › ").pop()}
                            </div>
                            <div className="mt-0.5 font-mono text-[10.5px] tracking-[0.06em] text-espresso-700/85">
                              § {section} · {citation.gameName}
                            </div>
                          </div>
                        ) : null}

                        {paragraphs.map((para) => (
                          <p
                            key={para.id}
                            className="font-serif text-[16.5px] leading-[1.7] text-espresso-950"
                          >
                            {para.text}
                          </p>
                        ))}
                      </m.div>
                    </AnimatePresence>
                  </div>

                  {/* Folio Footer */}
                  <footer className="flex shrink-0 items-center gap-3 border-t border-espresso-700/15 bg-parchment-200/75 px-6 py-3.5 sm:px-8">
                    <GoblinAvatar className="h-9 w-9 shrink-0" />
                    <span className="font-serif text-[14px] text-espresso-700 italic">
                      “Straight from the goblin's hoard — nothing added, nothing left out.”
                    </span>
                  </footer>
                </m.div>
              </Dialog.Content>
            </div>
          ) : null}
        </AnimatePresence>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
