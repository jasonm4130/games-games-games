import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { domAnimation, LazyMotion, MotionConfig } from "motion/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Citation } from "../shared/types";
import { CitationModal } from "./CitationModal";

afterEach(cleanup);

const CITATIONS: Citation[] = [
  {
    chunkId: "c1",
    documentId: "d1",
    gameName: "Flip 7",
    documentTitle: "Base Rules",
    ordinal: 0,
    pageStart: 2,
    pageEnd: 3,
    headingPath: "Scoring > Modifiers",
    text: "Apply the x2 multiplier to the number cards first.",
    score: 0.92,
  },
  {
    chunkId: "c2",
    documentId: "d1",
    gameName: "Flip 7",
    documentTitle: "Base Rules",
    ordinal: 1,
    pageStart: 4,
    pageEnd: 4,
    headingPath: "Action Cards > Second Chance",
    text: "If you draw a second Second Chance, give it to another player.",
    score: 0.87,
  },
];

describe("CitationModal", () => {
  it("renders the active citation and navigates with buttons and arrow keys", () => {
    const onChangeIndex = vi.fn();
    const onClose = vi.fn();
    render(
      <MotionConfig reducedMotion="always">
        <LazyMotion features={domAnimation}>
          <CitationModal
            open
            citations={CITATIONS}
            index={0}
            onChangeIndex={onChangeIndex}
            onClose={onClose}
          />
        </LazyMotion>
      </MotionConfig>,
    );

    expect(screen.getByText(/Apply the x2 multiplier/i)).toBeTruthy();
    expect(screen.getByText("p.2–3")).toBeTruthy();
    expect(screen.getByText("1/2")).toBeTruthy();

    fireEvent.click(screen.getByLabelText("Next citation"));
    expect(onChangeIndex).toHaveBeenCalledWith(1);

    fireEvent.keyDown(document, { key: "ArrowRight" });
    expect(onChangeIndex).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByLabelText("Close"));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("pages between citations, handles Escape dismissal, and closes cleanly", async () => {
    const onChangeIndex = vi.fn();
    const onClose = vi.fn();
    const { rerender } = render(
      <MotionConfig reducedMotion="always">
        <LazyMotion features={domAnimation}>
          <CitationModal
            open
            citations={CITATIONS}
            index={0}
            onChangeIndex={onChangeIndex}
            onClose={onClose}
          />
        </LazyMotion>
      </MotionConfig>,
    );

    rerender(
      <MotionConfig reducedMotion="always">
        <LazyMotion features={domAnimation}>
          <CitationModal
            open
            citations={CITATIONS}
            index={1}
            onChangeIndex={onChangeIndex}
            onClose={onClose}
          />
        </LazyMotion>
      </MotionConfig>,
    );

    expect(await screen.findByText(/Second Chance, give it to another player/i)).toBeTruthy();
    expect(screen.getByText("2/2")).toBeTruthy();

    fireEvent.keyDown(document, { key: "ArrowLeft" });
    expect(onChangeIndex).toHaveBeenCalledWith(0);

    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledOnce();

    rerender(
      <MotionConfig reducedMotion="always">
        <LazyMotion features={domAnimation}>
          <CitationModal
            open={false}
            citations={CITATIONS}
            index={1}
            onChangeIndex={onChangeIndex}
            onClose={onClose}
          />
        </LazyMotion>
      </MotionConfig>,
    );
  });
});
