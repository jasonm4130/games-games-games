import { type FormEvent, useEffect, useRef, useState } from "react";
import type { Citation, GameSummary, RulesUIMessage } from "../shared/types";
import { GoblinAvatar } from "./Goblin";
import { RulingText } from "./markdown";
import { citationsOf, sourceLabel, textOf } from "./theme";

const STARTER_QUESTIONS: Record<string, string[]> = {
  "Flip 7": [
    "How do I score the x2 multiplier with plus cards?",
    "What happens if I draw a second Second Chance?",
    "Do modifier cards count toward Flip 7?",
    "How does Flip Three work?",
  ],
  "The Mind": [
    "How many levels and lives for 3 players?",
    "What happens if someone plays a card out of order?",
    "How do throwing stars work?",
    "How does Blind Mode work?",
  ],
  Catan: [
    "What happens when a 7 is rolled?",
    "How do you break a tie for Longest Road?",
    "What resources build a ship in Seafarers?",
  ],
  Monopoly: [
    "How do I get out of Jail?",
    "Do I need the full colour set before buying houses?",
    "What happens on three doubles in a row?",
  ],
  "Exploding Kittens": [
    "How many Exploding Kittens go in the deck?",
    "Can I play a Nope out of turn?",
    "How does stacking Attack cards work?",
  ],
  "Sushi Go!": [
    "How many cards are dealt in a 4-player game?",
    "What do I do with Chopsticks after using them?",
    "How do puddings score in a 2-player game?",
  ],
  "The Quacks of Quedlinburg": [
    "What causes a pot to explode?",
    "When can I use my flask?",
    "How many chips can I buy each turn?",
  ],
};

const DEFAULT_STARTERS = [
  "How many players can play?",
  "How do you win?",
  "What happens on your turn?",
];

interface Props {
  game: GameSummary;
  messages: RulesUIMessage[];
  isStreaming: boolean;
  onSend: (text: string) => void;
  onStop: () => void;
  onNewConversation: () => void;
  onBack: () => void;
  onOpenCitation: (citations: Citation[], index: number) => void;
  onToggleSpeak: (id: string) => void;
  speakingId: string | null;
  loadingId: string | null;
  errorId: string | null;
}

/** The per-Game chat: the goblin's ledger of questions, each ruling cited inline and to the page. */
export function Chat({
  game,
  messages,
  isStreaming,
  onSend,
  onStop,
  onNewConversation,
  onBack,
  onOpenCitation,
  onToggleSpeak,
  speakingId,
  loadingId,
  errorId,
}: Props) {
  const [input, setInput] = useState("");
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const threadRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = threadRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, isStreaming]);

  function submit(event: FormEvent) {
    event.preventDefault();
    const text = input.trim();
    if (!text || isStreaming) return;
    setInput("");
    onSend(text);
  }

  async function copyRuling(messageId: string, text: string, cites: Citation[]) {
    const footer =
      cites.length > 0
        ? `\n\nSources (${game.name}): ${cites
            .map(
              (c, i) =>
                `[${i + 1}] ${c.documentTitle}${sourceLabel(c) ? ` (${sourceLabel(c)})` : ""}`,
            )
            .join(", ")}`
        : "";
    try {
      await navigator.clipboard.writeText(`${text.trim()}${footer}`);
      setCopiedId(messageId);
      setTimeout(() => {
        setCopiedId((curr) => (curr === messageId ? null : curr));
      }, 1800);
    } catch {
      /* ignore clipboard denial */
    }
  }

  const turns = messages.filter((m) => m.role === "user").length;
  const turnLabel =
    turns === 0 ? "New session" : turns === 1 ? "1 question asked" : `${turns} questions asked`;
  const starters = STARTER_QUESTIONS[game.name] ?? DEFAULT_STARTERS;

  const last = messages[messages.length - 1];
  const awaiting =
    isStreaming &&
    (!last || last.role === "user" || (last.role === "assistant" && textOf(last).trim() === ""));

  return (
    <div className="chat">
      <div className="chathead">
        <button type="button" className="chathead__back" onClick={onBack}>
          ← Games
        </button>
        <span className="chathead__game">★ {game.name}</span>
        <span className="chathead__right">
          <button
            type="button"
            className="chathead__new"
            onClick={onNewConversation}
            disabled={messages.length === 0}
          >
            New
          </button>
          <span className="chathead__turns">{turnLabel}</span>
        </span>
      </div>

      <div className="thread" ref={threadRef}>
        {messages.length === 0 ? (
          <div className="turn turn--goblin">
            <GoblinAvatar className="turn__avatar" />
            <div className="bubble bubble--goblin">
              <div className="bubble__label">◆ The Goblin</div>
              <div className="bubble__ruling">
                Welcome to my parlour, seeker. Ask me anything about <strong>{game.name}</strong> —
                rules, rulings, the lot — and I shall cite you the very page.
              </div>
              <div className="starters">
                {starters.map((q) => (
                  <button
                    key={q}
                    type="button"
                    className="starterchip"
                    onClick={() => onSend(q)}
                    disabled={isStreaming}
                  >
                    {q}
                  </button>
                ))}
              </div>
            </div>
          </div>
        ) : (
          messages.map((message) => {
            if (message.role === "user") {
              return (
                <div key={message.id} className="turn turn--you">
                  <div className="turn__tag">You asked</div>
                  <div className="bubble bubble--you">{textOf(message)}</div>
                </div>
              );
            }

            const text = textOf(message);
            if (text.trim() === "" && citationsOf(message).length === 0) return null;
            const cites = citationsOf(message);
            const isSpeaking = speakingId === message.id;
            const isLoading = loadingId === message.id;
            const isCopied = copiedId === message.id;
            return (
              <div key={message.id} className="turn turn--goblin">
                <GoblinAvatar className="turn__avatar" />
                <div className="bubble bubble--goblin">
                  <div className="bubble__label">◆ The Goblin</div>
                  <div className="bubble__ruling">
                    <RulingText
                      text={text}
                      citations={cites}
                      onOpenCitation={(_, n) => onOpenCitation(cites, n - 1)}
                    />
                  </div>

                  {cites.length > 0 ? (
                    <div className="cited">
                      <span className="cited__label">Cited:</span>
                      {cites.map((citation, i) => {
                        const page = sourceLabel(citation);
                        return (
                          <button
                            key={citation.chunkId}
                            type="button"
                            className="citechip"
                            onClick={() => onOpenCitation(cites, i)}
                          >
                            <span className="citechip__n">[{i + 1}]</span>
                            <span className="citechip__spine" aria-hidden="true" />
                            <span className="citechip__title">{citation.documentTitle}</span>
                            {page ? <span className="citechip__page">{page}</span> : null}
                          </button>
                        );
                      })}
                    </div>
                  ) : null}

                  {text.trim() !== "" ? (
                    <div className="bubble__actions">
                      {errorId === message.id ? (
                        <span className="hear hear--error" role="alert">
                          🔇 the goblin couldn't read that aloud
                        </span>
                      ) : (
                        <button
                          type="button"
                          className="hear"
                          onClick={() => onToggleSpeak(message.id)}
                          disabled={isStreaming || (loadingId !== null && !isLoading)}
                          aria-label={isSpeaking ? "Stop reading" : "Read this ruling aloud"}
                        >
                          {isSpeaking ? (
                            <>
                              <span className="hear__wave" aria-hidden="true">
                                <span />
                                <span />
                                <span />
                                <span />
                              </span>
                              Speaking…
                            </>
                          ) : isLoading ? (
                            "Summoning his voice…"
                          ) : (
                            <>
                              <span className="hear__play" aria-hidden="true" />
                              Hear it read aloud
                            </>
                          )}
                        </button>
                      )}
                      <button
                        type="button"
                        className="copybtn"
                        onClick={() => copyRuling(message.id, text, cites)}
                        aria-label="Copy ruling"
                      >
                        {isCopied ? "Copied ✓" : "Copy ruling"}
                      </button>
                    </div>
                  ) : null}
                </div>
              </div>
            );
          })
        )}

        {awaiting ? (
          <div className="turn turn--goblin">
            <GoblinAvatar className="turn__avatar" />
            <div className="thinking">
              <span className="thinking__dot" />
              <span className="thinking__dot" />
              <span className="thinking__dot" />
              <span className="thinking__text">thumbing the tome…</span>
            </div>
          </div>
        ) : null}
      </div>

      <form className="composer" onSubmit={submit}>
        <input
          className="composer__input"
          value={input}
          onChange={(event) => setInput(event.target.value)}
          placeholder={`Ask the goblin a ${game.name} rules question…`}
          aria-label="Rules question"
        />
        {isStreaming ? (
          <button type="button" className="composer__btn composer__btn--stop" onClick={onStop}>
            Stop
          </button>
        ) : (
          <button type="submit" className="composer__btn" disabled={!input.trim()}>
            Ask
          </button>
        )}
      </form>
    </div>
  );
}
