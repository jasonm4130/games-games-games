import { useEffect, useRef } from "react";
import type { Citation } from "../shared/types";
import { pageLabel } from "./theme";

interface Props {
  citations: Citation[];
  /** 0-based index into `citations` currently being displayed. */
  index: number;
  onChangeIndex: (nextIndex: number) => void;
  onClose: () => void;
}

/**
 * The full retrieved passage, presented as a torn-out rulebook page. Supports prev/next buttons
 * and ArrowLeft / ArrowRight / Escape keyboard navigation across all citations in a ruling.
 */
export function CitationModal({ citations, index, onChangeIndex, onClose }: Props) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const citation = citations[index] ?? citations[0];
  const n = index + 1;
  const hasPrev = index > 0;
  const hasNext = index < citations.length - 1;

  useEffect(() => {
    const previouslyFocused = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const priorOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
      else if (event.key === "ArrowLeft" && index > 0) onChangeIndex(index - 1);
      else if (event.key === "ArrowRight" && index < citations.length - 1) onChangeIndex(index + 1);
    }
    document.addEventListener("keydown", onKey);

    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = priorOverflow;
      previouslyFocused?.focus?.();
    };
  }, [onClose, onChangeIndex, index, citations.length]);

  if (!citation) return null;

  const page = pageLabel(citation);
  const section = citation.headingPath ?? "";
  const paragraphs = citation.text.split(/\n+/).filter((line) => line.trim() !== "");

  return (
    <div className="sheet-modal__wrap">
      <button
        type="button"
        className="sheet-modal__scrim"
        aria-label="Close passage"
        onClick={onClose}
      />
      <div
        className="sheet-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="sheet-modal-title"
      >
        <header className="sheet-modal__head">
          <div className="sheet-modal__headtext">
            <span className="sheet-modal__kicker">Retrieved from the rulebook</span>
            <h2 id="sheet-modal-title" className="sheet-modal__book">
              {citation.documentTitle}
            </h2>
            <div className="sheet-modal__meta">
              <span className="sheet-modal__tab">{citation.gameName}</span>
              <span className="sheet-modal__n">[{n}]</span>
              {page ? <span className="sheet-modal__page">{page}</span> : null}
              {citations.length > 1 ? (
                <span className="sheet-modal__pager">
                  <button
                    type="button"
                    className="sheet-modal__nav"
                    disabled={!hasPrev}
                    onClick={() => onChangeIndex(index - 1)}
                    aria-label="Previous citation"
                  >
                    ←
                  </button>
                  <span>
                    {n}/{citations.length}
                  </span>
                  <button
                    type="button"
                    className="sheet-modal__nav"
                    disabled={!hasNext}
                    onClick={() => onChangeIndex(index + 1)}
                    aria-label="Next citation"
                  >
                    →
                  </button>
                </span>
              ) : null}
            </div>
          </div>
          <button
            ref={closeRef}
            type="button"
            className="sheet-modal__close"
            onClick={onClose}
            aria-label="Close"
          >
            ✕
          </button>
        </header>

        <div className="sheet-modal__body">
          {section ? (
            <>
              <div className="sheet-modal__heading">{section.split(" › ").pop()}</div>
              <div className="sheet-modal__section">
                § {section} · {citation.gameName}
              </div>
            </>
          ) : null}
          {paragraphs.map((line, i) => (
            <p key={i} className="sheet-modal__p">
              {line}
            </p>
          ))}
        </div>

        <footer className="sheet-modal__foot">
          <div className="sheet-modal__goblin" aria-hidden="true">
            <div className="sheet-modal__goblin-head" />
            <div className="sheet-modal__goblin-eye sheet-modal__goblin-eye--l" />
            <div className="sheet-modal__goblin-eye sheet-modal__goblin-eye--r" />
          </div>
          <span className="sheet-modal__quote">
            “Straight from the goblin's hoard — nothing added, nothing left out.”
          </span>
        </footer>
      </div>
    </div>
  );
}
