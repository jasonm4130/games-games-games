import { describe, expect, it } from "vitest";

import type { Citation } from "../shared/types";
import { GAME_BADGE_SLUGS, gameBadgeFor, sourceLabel, tokenColorFor } from "./theme";

const base: Citation = {
  chunkId: "c",
  documentId: "d",
  gameName: "g",
  documentTitle: "t",
  ordinal: 0,
  pageStart: null,
  pageEnd: null,
  headingPath: null,
  text: "x",
  score: 1,
};

describe("sourceLabel", () => {
  it("prefers the section heading when present", () => {
    expect(sourceLabel({ ...base, headingPath: "Setup > Money" })).toBe("§ Setup > Money");
  });
  it("falls back to the page label for PDF-era rows", () => {
    expect(sourceLabel({ ...base, pageStart: 4, pageEnd: 5 })).toBe("p.4–5");
  });
  it("returns empty when neither is known", () => {
    expect(sourceLabel(base)).toBe("");
  });
});

describe("tokenColorFor", () => {
  it("is deterministic for a given id", () => {
    expect(tokenColorFor("catan")).toBe(tokenColorFor("catan"));
  });
  it("returns a colour from the parlour palette", () => {
    expect(tokenColorFor("gloomhaven")).toMatch(/^#[0-9a-f]{6}$/);
  });
});

describe("gameBadgeFor", () => {
  it("maps known game names to their bespoke medallion assets", () => {
    expect(gameBadgeFor("Catan")).toBe("/art/badges/catan.webp");
    expect(gameBadgeFor("Flip 7")).toBe("/art/badges/flip-7.webp");
    expect(gameBadgeFor("The Mind")).toBe("/art/badges/the-mind.webp");
    expect(gameBadgeFor("Mistborn: The Deck-Building Game")).toBe("/art/badges/mistborn.webp");
    expect(gameBadgeFor("The Quacks of Quedlinburg")).toBe(
      "/art/badges/the-quacks-of-quedlinburg.webp",
    );
  });
  it("matches case-insensitively and ignores surrounding whitespace", () => {
    expect(gameBadgeFor("  catan  ")).toBe("/art/badges/catan.webp");
    expect(gameBadgeFor("FLIP 7")).toBe("/art/badges/flip-7.webp");
    expect(gameBadgeFor("  the mind\t")).toBe("/art/badges/the-mind.webp");
  });
  it("falls back to the goblin seal for unknown games and non-own keys", () => {
    expect(gameBadgeFor("Gloomhaven")).toBe("/art/goblin-seal.webp");
    expect(gameBadgeFor("")).toBe("/art/goblin-seal.webp");
    expect(gameBadgeFor("toString")).toBe("/art/goblin-seal.webp");
  });
  it("registers all 15 onboarded games with kebab-case badge slugs", () => {
    const entries = Object.entries(GAME_BADGE_SLUGS);
    expect(entries).toHaveLength(15);
    for (const [name, slug] of entries) {
      expect(name).toBe(name.trim().toLowerCase());
      expect(slug).toMatch(/^[a-z0-9-]+$/);
    }
  });
});
