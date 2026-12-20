import { type CSSProperties, useMemo, useState } from "react";
import type { GameSummary } from "../shared/types";
import { tokenColorFor } from "./theme";

interface Props {
  games: GameSummary[];
  /** True once listGames has resolved — distinguishes "loading" from a genuinely empty shelf. */
  ready: boolean;
  onPick: (id: string) => void;
  onAbout: () => void;
}

const TOKEN_SHAPES = ["9px", "50%", "9px 9px 9px 22px"];

function tokenShape(id: string): string {
  let hash = 0;
  for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) | 0;
  return TOKEN_SHAPES[((hash % TOKEN_SHAPES.length) + TOKEN_SHAPES.length) % TOKEN_SHAPES.length];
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

/** The picker: live search filter, featured box art, and the rest of the hoard on the shelf. */
export function Catalogue({ games, ready, onPick, onAbout }: Props) {
  const [filter, setFilter] = useState("");
  const showSearch = games.length > 6;

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return games;
    return games.filter(
      (g) => g.name.toLowerCase().includes(q) || g.edition?.toLowerCase().includes(q),
    );
  }, [games, filter]);

  const [featured, ...hoard] = filtered;
  const showFeatured = featured && !filter.trim();
  const shelfGames = showFeatured ? hoard : filtered;

  return (
    <div className="picker">
      <div className="picker__head">
        <div>
          <h2 className="picker__title">Choose thy game</h2>
          <p className="picker__intro">
            Pick a game and the goblin throws open its rulebook — ask as many questions as you like.
            Every ruling comes with the very page.
          </p>
        </div>
        {games.length > 0 ? <span className="picker__count">{games.length} games</span> : null}
      </div>

      {showSearch ? (
        <div className="picker__searchwrap">
          <input
            type="search"
            className="picker__search"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Find a game on the shelf… (e.g. Flip 7, Catan)"
            aria-label="Filter games"
          />
        </div>
      ) : null}

      {games.length === 0 ? (
        <p className="picker__empty">
          {ready
            ? "The shelf is bare — no games have been onboarded yet."
            : "Prising open the goblin's cabinet…"}
        </p>
      ) : filtered.length === 0 ? (
        <p className="picker__empty">
          No tome matches “{filter.trim()}” — clear the search to see all {games.length} games.
        </p>
      ) : (
        <>
          {showFeatured ? (
            <button type="button" className="featured" onClick={() => onPick(featured.id)}>
              <span className="featured__token">
                <span className="featured__token-dot" />
              </span>
              <span className="featured__body">
                <span className="featured__kicker">★ The goblin's favourite</span>
                <span className="featured__name">{featured.name}</span>
                <span className="featured__blurb">
                  {gameMetaLabel(featured)} — every rule indexed, cited to the page.
                </span>
              </span>
              <span className="featured__enter">Enter →</span>
            </button>
          ) : null}

          {shelfGames.length > 0 ? (
            <>
              {showFeatured ? <div className="picker__shelf-label">◆ More in the hoard</div> : null}
              <div className="hoard">
                {shelfGames.map((game) => (
                  <button
                    type="button"
                    key={game.id}
                    className="hoardcard"
                    onClick={() => onPick(game.id)}
                  >
                    <span
                      className="hoardcard__token"
                      style={
                        {
                          background: tokenColorFor(game.id),
                          borderRadius: tokenShape(game.id),
                        } as CSSProperties
                      }
                    />
                    <span className="hoardcard__name">{game.name}</span>
                    <span className="hoardcard__meta">{gameMetaLabel(game)}</span>
                  </button>
                ))}
              </div>
            </>
          ) : null}
        </>
      )}

      <button type="button" className="picker__about" onClick={onAbout}>
        About the parlour ▸
      </button>
    </div>
  );
}
