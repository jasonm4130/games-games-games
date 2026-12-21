import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { domAnimation, LazyMotion, MotionConfig } from "motion/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { GameSummary } from "../shared/types";
import { Catalogue } from "./Catalogue";

afterEach(cleanup);

function wrap(ui: React.ReactNode) {
  return render(
    <MotionConfig reducedMotion="always">
      <LazyMotion features={domAnimation}>{ui}</LazyMotion>
    </MotionConfig>,
  );
}

const SEVEN_GAMES: GameSummary[] = [
  { id: "catan", name: "Catan", edition: null, documentCount: 5, expansionCount: 2 },
  { id: "flip-7", name: "Flip 7", edition: null, documentCount: 1, expansionCount: 0 },
  { id: "the-mind", name: "The Mind", edition: null, documentCount: 1, expansionCount: 0 },
  { id: "uno", name: "Uno", edition: null, documentCount: 1, expansionCount: 0 },
  { id: "monopoly", name: "Monopoly", edition: null, documentCount: 1, expansionCount: 0 },
  { id: "euchre", name: "Euchre", edition: null, documentCount: 1, expansionCount: 0 },
  { id: "scrabble", name: "Scrabble", edition: null, documentCount: 1, expansionCount: 0 },
];

describe("Catalogue", () => {
  it("distinguishes loading state from an empty shelf", () => {
    const { rerender } = wrap(
      <Catalogue games={[]} ready={false} onPick={vi.fn()} onAbout={vi.fn()} />,
    );
    expect(screen.getByText(/Prising open/i)).toBeTruthy();

    rerender(
      <MotionConfig reducedMotion="always">
        <LazyMotion features={domAnimation}>
          <Catalogue games={[]} ready onPick={vi.fn()} onAbout={vi.fn()} />
        </LazyMotion>
      </MotionConfig>,
    );
    expect(screen.getByText(/shelf is bare/i)).toBeTruthy();
  });

  it("filters games, hides featured banner while filtering, and clears back to the full shelf", () => {
    const onPick = vi.fn();
    wrap(<Catalogue games={SEVEN_GAMES} ready onPick={onPick} onAbout={vi.fn()} />);

    expect(screen.getByText(/Collector's Pick/i)).toBeTruthy();
    const input = screen.getByLabelText("Filter games");
    fireEvent.change(input, { target: { value: "flip" } });

    expect(screen.queryByText(/Collector's Pick/i)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Flip 7/i }));
    expect(onPick).toHaveBeenCalledWith("flip-7");

    fireEvent.click(screen.getByLabelText("Clear search"));
    expect(screen.getByText(/Collector's Pick/i)).toBeTruthy();
  });

  it("renders cleanly on subsequent mounts without re-hiding cards", () => {
    const first = wrap(<Catalogue games={SEVEN_GAMES} ready onPick={vi.fn()} onAbout={vi.fn()} />);
    expect(screen.getByRole("button", { name: /The Mind/i })).toBeTruthy();
    first.unmount();

    wrap(<Catalogue games={SEVEN_GAMES} ready onPick={vi.fn()} onAbout={vi.fn()} />);
    expect(screen.getByRole("button", { name: /The Mind/i })).toBeTruthy();
    expect(screen.getByText(/Collector's Pick/i)).toBeTruthy();
  });
});
