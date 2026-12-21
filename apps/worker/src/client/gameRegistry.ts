/**
 * Single client-side registry mapping onboarded game titles to their cloisonné enamel medallion
 * assets under `/art/badges/`. Adding a new game badge only requires an entry here and its WebP.
 */
export const GAME_BADGE_SLUGS: Readonly<Record<string, string>> = {
  catan: "catan",
  euchre: "euchre",
  "exploding kittens": "exploding-kittens",
  "five hundred": "five-hundred",
  "flip 7": "flip-7",
  "hero realms": "hero-realms",
  "kill the unicorns": "kill-the-unicorns",
  "mistborn: the deck-building game": "mistborn",
  monopoly: "monopoly",
  scrabble: "scrabble",
  "sushi go!": "sushi-go",
  "the mind": "the-mind",
  "the quacks of quedlinburg": "the-quacks-of-quedlinburg",
  uno: "uno",
  "unstable unicorns": "unstable-unicorns",
};

export const DEFAULT_BADGE = "/art/goblin-seal.webp";

/** Bespoke cloisonné enamel medallion badge path for a Game name, or the goblin seal fallback. */
export function gameBadgeFor(name: string): string {
  const key = name.trim().toLowerCase();
  const slug = Object.hasOwn(GAME_BADGE_SLUGS, key) ? GAME_BADGE_SLUGS[key] : undefined;
  return slug ? `/art/badges/${slug}.webp` : DEFAULT_BADGE;
}
