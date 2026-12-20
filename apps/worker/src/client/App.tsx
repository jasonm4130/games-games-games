import { useAgentChat } from "@cloudflare/ai-chat/react";
import { useAgent } from "agents/react";
import { useEffect, useState } from "react";
import type { RulesAgent } from "../server/agent";
import type { Citation, GameSummary, RulesAgentState, RulesUIMessage } from "../shared/types";
import { About } from "./About";
import { Catalogue } from "./Catalogue";
import { Chat } from "./Chat";
import { CitationModal } from "./CitationModal";
import { Parlour } from "./Parlour";
import { useGoblinVoice } from "./useGoblinVoice";

function getSessionId(): string {
  const KEY = "ggg-session-id";
  let id = sessionStorage.getItem(KEY);
  if (!id) {
    id = crypto.randomUUID();
    sessionStorage.setItem(KEY, id);
  }
  return id;
}

export default function App() {
  const [games, setGames] = useState<GameSummary[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [view, setView] = useState<"catalogue" | "chat" | "about">("catalogue");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [activeCite, setActiveCite] = useState<{ citations: Citation[]; index: number } | null>(
    null,
  );
  const [sessionName] = useState(getSessionId);

  const agent = useAgent<RulesAgent, RulesAgentState>({
    agent: "rules-agent",
    name: sessionName,
  });
  const { messages, sendMessage, status, clearHistory, stop } = useAgentChat<
    RulesAgentState,
    RulesUIMessage
  >({ agent });

  const voice = useGoblinVoice((id) => agent.stub.speak(id));

  const activeGameId = agent.state?.activeGameId;
  const isStreaming = status === "streaming" || status === "submitted";

  useEffect(() => {
    let cancelled = false;
    agent.ready
      .then(() => agent.stub.listGames())
      .then((list) => {
        if (!cancelled) setGames(list);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- run once on mount; the agent stub is stable for the connection.
  }, []);

  function enterGame(id: string) {
    if (id !== activeGameId) clearHistory();
    setSelectedId(id);
    agent.stub.selectGame(id);
    setView("chat");
  }

  const selectedGame = games.find((game) => game.id === selectedId) ?? null;
  const speaking = voice.speakingId !== null;

  const modal = activeCite ? (
    <CitationModal
      citations={activeCite.citations}
      index={activeCite.index}
      onChangeIndex={(nextIndex) => setActiveCite({ ...activeCite, index: nextIndex })}
      onClose={() => setActiveCite(null)}
    />
  ) : null;

  if (view === "about") {
    return (
      <>
        <About gameCount={games.length} onBack={() => setView("catalogue")} />
        {modal}
      </>
    );
  }

  if (view === "chat" && selectedGame) {
    const ribbon = isStreaming
      ? "Mmm… let me thumb the tome and find the very line…"
      : `Ask on. Every ${selectedGame.name} rule is inked in my ledger — I cite chapter and verse.`;
    return (
      <>
        <Parlour
          stepLabel={`In session · ${selectedGame.name}`}
          ribbon={ribbon}
          speaking={speaking}
          thinking={isStreaming}
          compactMobile
        >
          <Chat
            game={selectedGame}
            messages={messages}
            isStreaming={isStreaming}
            onSend={(text) => {
              voice.stop();
              sendMessage({ role: "user", parts: [{ type: "text", text }] });
            }}
            onStop={() => stop()}
            onNewConversation={() => {
              voice.stop();
              clearHistory();
            }}
            onBack={() => {
              voice.stop();
              setView("catalogue");
            }}
            onOpenCitation={(citations, index) => setActiveCite({ citations, index })}
            onToggleSpeak={voice.toggle}
            speakingId={voice.speakingId}
            loadingId={voice.loadingId}
            errorId={voice.errorId}
          />
        </Parlour>
        {modal}
      </>
    );
  }

  return (
    <>
      <Parlour
        stepLabel="Pick a game"
        ribbon="Welcome, seeker. Which game's tome shall I guard for you today?"
        speaking={speaking}
      >
        <Catalogue
          games={games}
          ready={loaded}
          onPick={enterGame}
          onAbout={() => setView("about")}
        />
      </Parlour>
      {modal}
    </>
  );
}
