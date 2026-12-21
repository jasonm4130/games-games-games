import type { UIMessage } from "ai";

import type { Citation, RulesUIMessage } from "../shared/types";

export { DEFAULT_BADGE, GAME_BADGE_SLUGS, gameBadgeFor } from "./gameRegistry";

/** Concatenate the text parts of a message. */
export function textOf(message: UIMessage): string {
  return message.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
}

/** The authoritative Citation list a message carries (its `data-citations` part), or []. */
export function citationsOf(message: RulesUIMessage): Citation[] {
  for (const part of message.parts) {
    if (part.type === "data-citations") return part.data;
  }
  return [];
}

/** Human page label for a Citation, e.g. "p.4–5" or "p.7"; "" when the source is unpaginated. */
export function pageLabel(citation: Citation): string {
  if (citation.pageStart == null) return "";
  if (citation.pageEnd != null && citation.pageEnd !== citation.pageStart) {
    return `p.${citation.pageStart}–${citation.pageEnd}`;
  }
  return `p.${citation.pageStart}`;
}

/** Source label for a Citation: the section heading when known, else the page label. */
export function sourceLabel(citation: Citation): string {
  if (citation.headingPath) return `§ ${citation.headingPath}`;
  return pageLabel(citation);
}

/**
 * The parlour palette for a Game's enamel token and cloth spine on its "hoard" card. The design
 * uses a fixed set of jewel-toned accents rather than a per-game hue, so each card gets a stable
 * colour from this palette (chosen by hashing the id) — varied on the shelf, deterministic, zero
 * per-game assets.
 */
const TOKEN_PALETTE = [
  "#a63232",
  "#b87a24",
  "#65488f",
  "#246f7a",
  "#216944",
  "#c99635",
  "#ad4a2a",
] as const;

export function tokenColorFor(id: string): string {
  let hash = 0;
  for (let i = 0; i < id.length; i++) {
    hash = (hash * 31 + id.charCodeAt(i)) | 0;
  }
  const idx = ((hash % TOKEN_PALETTE.length) + TOKEN_PALETTE.length) % TOKEN_PALETTE.length;
  return TOKEN_PALETTE[idx] ?? TOKEN_PALETTE[0];
}
