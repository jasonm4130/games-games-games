import { ArrowLeft, BookOpen, ExternalLink, Sparkles } from "lucide-react";
import { m } from "motion/react";

const REPO_URL = "https://github.com/jasonm4130/games-games-games";
const REQUEST_URL = `${REPO_URL}/issues/new?template=game-request.md`;

interface Props {
  /** Live catalogue size, for the "N games on the shelf" line. */
  gameCount: number;
  onBack: () => void;
}

const CARD_SPRING = {
  type: "spring",
  stiffness: 240,
  damping: 24,
  mass: 0.85,
} as const;

const HOVER_SPRING = {
  type: "spring",
  stiffness: 300,
  damping: 24,
  mass: 0.7,
} as const;

/** The parlour's back room: what the app is, how the grounded answers work, and how to request a game. */
export function About({ gameCount, onBack }: Props) {
  return (
    <main className="relative z-10 min-h-screen px-4 py-8 sm:px-6 sm:py-12">
      <div className="mx-auto max-w-[880px]">
        <m.button
          type="button"
          onClick={onBack}
          whileHover={{ x: -2 }}
          whileTap={{ scale: 0.985 }}
          transition={HOVER_SPRING}
          className="group inline-flex cursor-pointer items-center gap-2 rounded-full border border-brass-400/40 bg-walnut-900/85 px-4 py-2 font-mono text-[11px] font-medium tracking-[0.1em] text-brass-200 uppercase shadow-[0_3px_10px_rgba(4,2,1,0.42)] transition-colors hover:border-brass-300/75 hover:bg-walnut-800 hover:text-parchment-50"
        >
          <ArrowLeft
            className="h-3.5 w-3.5 transition-transform duration-150 group-hover:-translate-x-0.5"
            aria-hidden="true"
          />
          <span>Back to the shelf</span>
        </m.button>

        <m.header
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={CARD_SPRING}
          className="mt-8 flex flex-col items-center text-center sm:mt-10"
        >
          <div className="brass-socket h-16 w-16 overflow-hidden rounded-full">
            <img
              src="/art/goblin-seal.webp"
              alt=""
              className="h-full w-full scale-[1.28] rounded-full object-cover"
              decoding="async"
              draggable={false}
            />
          </div>
          <h1 className="brass-text mt-4 font-display text-[clamp(30px,4.5vw,44px)] leading-tight font-bold tracking-[-0.02em]">
            About the Parlour
          </h1>
          <p className="mt-2.5 max-w-[52ch] font-serif text-[17.5px] leading-relaxed text-parchment-200/90">
            A Rules Goblin who has actually read the rulebook — and always shows you the page.
          </p>
        </m.header>

        <div className="mt-8 grid grid-cols-1 gap-4 sm:mt-10 sm:grid-cols-2 sm:gap-5">
          <m.section
            data-surface="parchment"
            initial={{ opacity: 0, y: 14, scale: 0.99 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            whileHover={{ y: -3, transition: HOVER_SPRING }}
            transition={{ ...CARD_SPRING, delay: 0.05 }}
            className="surface-parchment rounded-[20px] border border-brass-400/45 p-6 shadow-[0_12px_32px_rgba(4,2,1,0.42),inset_0_1px_0_rgba(255,253,246,0.82)]"
          >
            <h2 className="flex items-center gap-2 font-display text-[21px] leading-snug font-bold text-espresso-950">
              <BookOpen className="h-4.5 w-4.5 text-brass-700" aria-hidden="true" />
              <span>What is this?</span>
            </h2>
            <p className="mt-3 font-serif text-[15.5px] leading-[1.66] text-espresso-900">
              Ask the goblin a rules question about any of the{" "}
              {gameCount > 0 ? `${gameCount} games` : "games"} on the shelf and he answers from the{" "}
              <em>actual rulebook</em>, quoting the passage he relied on. No invented rules, no "I
              think" — every ruling is grounded in the text and cited so you can check it.
            </p>
          </m.section>

          <m.section
            data-surface="parchment"
            initial={{ opacity: 0, y: 14, scale: 0.99 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            whileHover={{ y: -3, transition: HOVER_SPRING }}
            transition={{ ...CARD_SPRING, delay: 0.1 }}
            className="surface-parchment rounded-[20px] border border-brass-400/45 p-6 shadow-[0_12px_32px_rgba(4,2,1,0.42),inset_0_1px_0_rgba(255,253,246,0.82)]"
          >
            <h2 className="flex items-center gap-2 font-display text-[21px] leading-snug font-bold text-espresso-950">
              <Sparkles className="h-4.5 w-4.5 text-brass-700" aria-hidden="true" />
              <span>How the goblin knows</span>
            </h2>
            <ol className="mt-3 space-y-2.5 font-serif text-[15px] leading-[1.58] text-espresso-900">
              {[
                "Each rulebook is converted to clean, heading-aware text and split into small passages.",
                "Every passage is embedded into a vector index (Cloudflare Vectorize).",
                "Your question fetches candidates two ways — semantic vector search and keyword (BM25) search — which are fused and re-ranked down to the most relevant few.",
                <>
                  A language model writes the answer from <em>only</em> those passages, with a
                  citation you can open to read the source rule yourself.
                </>,
              ].map((step, idx) => (
                <li key={`how-${idx + 1}`} className="flex items-start gap-2.5">
                  <span className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-wax-600 font-mono text-[10px] font-bold text-parchment-50 shadow-[inset_0_1px_0_rgba(255,235,220,0.3)]">
                    {idx + 1}
                  </span>
                  <span>{step}</span>
                </li>
              ))}
            </ol>
          </m.section>

          <m.section
            data-surface="parchment"
            initial={{ opacity: 0, y: 14, scale: 0.99 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            whileHover={{ y: -3, transition: HOVER_SPRING }}
            transition={{ ...CARD_SPRING, delay: 0.15 }}
            className="surface-parchment rounded-[20px] border border-brass-400/45 p-6 shadow-[0_12px_32px_rgba(4,2,1,0.42),inset_0_1px_0_rgba(255,253,246,0.82)]"
          >
            <h2 className="font-display text-[21px] leading-snug font-bold text-espresso-950">
              Built with
            </h2>
            <p className="mt-3 rounded-xl border border-brass-700/20 bg-parchment-200/65 px-3.5 py-2.5 font-mono text-[11.5px] leading-[1.7] text-espresso-900">
              Cloudflare Workers · Durable Objects (Agents SDK) · Vectorize · D1 · R2 · Workers AI
              (bge-m3 embeddings, Clef-2 listwise reranking, DeepSeek v4.1 Flash) · Hono · Drizzle ·
              React · Vite
            </p>
            <p className="mt-3.5 font-serif text-[15px] text-espresso-900">
              It's open source —{" "}
              <a
                href={REPO_URL}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 font-semibold text-baize-700 underline decoration-baize-700/40 underline-offset-2 transition-colors hover:text-baize-800 hover:decoration-baize-700"
              >
                read the code on GitHub
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              </a>
            </p>
          </m.section>

          <m.section
            initial={{ opacity: 0, y: 14, scale: 0.99 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            whileHover={{ y: -3, transition: HOVER_SPRING }}
            transition={{ ...CARD_SPRING, delay: 0.2 }}
            className="foil-sheen flex flex-col justify-between rounded-[20px] border border-brass-400/55 bg-gradient-to-br from-baize-700 via-baize-800 to-baize-950 p-6 shadow-[0_14px_38px_rgba(4,2,1,0.5),inset_0_1px_0_rgba(255,245,220,0.18)]"
          >
            <div>
              <h2 className="brass-text font-display text-[22px] leading-snug font-bold">
                Don't see your game?
              </h2>
              <p className="mt-2.5 font-serif text-[15.5px] leading-[1.62] text-parchment-100/90">
                The hoard is always growing. Tell the goblin which rulebook to devour next.
              </p>
            </div>
            <div className="mt-5">
              <m.a
                href={REQUEST_URL}
                target="_blank"
                rel="noreferrer"
                whileHover={{ y: -2, scale: 1.01 }}
                whileTap={{ scale: 0.985 }}
                transition={HOVER_SPRING}
                className="inline-flex items-center gap-2 rounded-full border border-brass-200/60 bg-gradient-to-b from-brass-200 via-brass-400 to-brass-500 px-5 py-2.5 font-mono text-[11px] font-bold tracking-[0.1em] text-espresso-950 uppercase shadow-[0_4px_12px_rgba(4,2,1,0.45),inset_0_1px_0_rgba(255,250,235,0.68)] transition-[filter] hover:brightness-105"
              >
                <span>Request a game</span>
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              </m.a>
            </div>
          </m.section>
        </div>

        <footer className="mt-9 text-center font-mono text-[11px] tracking-[0.12em] text-brass-200/70 uppercase">
          Grounded answers, with citations. No rules lawyering.
        </footer>
      </div>
    </main>
  );
}
