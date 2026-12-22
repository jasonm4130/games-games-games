import { useAgentChat } from "@cloudflare/ai-chat/react";
import { useAgent } from "agents/react";
import { AnimatePresence, domMax, LayoutGroup, LazyMotion, m, MotionConfig } from "motion/react";
import { Tooltip } from "radix-ui";
import { lazy, Suspense, useCallback, useEffect, useState } from "react";

import type {
  Citation,
  GameSummary,
  RulesAgentRpc,
  RulesAgentState,
  RulesUIMessage,
} from "../shared/types";
import { Catalogue } from "./Catalogue";
import { Chat } from "./Chat";
import { setFoleyEnabled } from "./foley";
import { Parlour } from "./Parlour";
import { useGoblinVoice } from "./useGoblinVoice";

const About = lazy(() => import("./About").then((mod) => ({ default: mod.About })));
const CitationModal = lazy(() =>
  import("./CitationModal").then((mod) => ({ default: mod.CitationModal })),
);

type RouteState = { view: "catalogue" | "about"; gameId: null } | { view: "chat"; gameId: string };
type GoblinMode = "25d" | "3d";

function readGoblinModeFromLocation(): GoblinMode {
  if (typeof window === "undefined") return "3d";
  return new URLSearchParams(window.location.search).get("goblin") === "25d" ? "25d" : "3d";
}

function writeGoblinModeToHistory(mode: GoblinMode): void {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  url.searchParams.set("goblin", mode);
  window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
}

function readRouteFromLocation(): RouteState {
  if (typeof window === "undefined") return { view: "catalogue", gameId: null };
  const params = new URLSearchParams(window.location.search);
  const gameId = params.get("game")?.trim();
  if (gameId) return { view: "chat", gameId };
  if (params.get("about") === "1") return { view: "about", gameId: null };
  return { view: "catalogue", gameId: null };
}

function writeRouteToHistory(route: RouteState, replace = false): void {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  url.searchParams.delete("game");
  url.searchParams.delete("about");
  if (route.view === "chat") {
    url.searchParams.set("game", route.gameId);
  } else if (route.view === "about") {
    url.searchParams.set("about", "1");
  }
  const next = `${url.pathname}${url.search}${url.hash}`;
  const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  if (next === current) return;
  if (replace) {
    window.history.replaceState(null, "", next);
  } else {
    window.history.pushState(null, "", next);
  }
}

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
  const [route, setRoute] = useState<RouteState>(readRouteFromLocation);
  const [citeState, setCiteState] = useState<{
    open: boolean;
    citations: Citation[];
    index: number;
  } | null>(null);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [goblinMode, setGoblinMode] = useState<GoblinMode>(readGoblinModeFromLocation);
  const [searchFocusTick, setSearchFocusTick] = useState(0);
  const [sessionName] = useState(getSessionId);

  const agent = useAgent<RulesAgentRpc, RulesAgentState>({
    agent: "rules-agent",
    name: sessionName,
  });
  const { messages, sendMessage, status, clearHistory, stop } = useAgentChat<
    RulesAgentState,
    RulesUIMessage
  >({ agent });

  const voice = useGoblinVoice((id) => agent.stub.speak(id));
  const { stop: stopVoice } = voice;

  const activeGameId = agent.state?.activeGameId;
  const isStreaming = status === "streaming" || status === "submitted";

  useEffect(() => {
    setFoleyEnabled(soundEnabled);
  }, [soundEnabled]);

  useEffect(() => {
    let cancelled = false;
    const loadGames = async () => {
      try {
        await agent.ready;
        const list = await agent.stub.listGames();
        if (!cancelled) setGames(list);
      } catch {
        // leave shelf empty so UI shows error/empty state cleanly
      } finally {
        if (!cancelled) setLoaded(true);
      }
    };
    void loadGames();
    return () => {
      cancelled = true;
    };
    // oxlint-disable-next-line react-hooks/exhaustive-deps, react/exhaustive-effect-dependencies -- run once on mount; the agent stub is stable for the connection.
  }, []);

  // Keep browser Back/Forward aligned with the active view and deep-linked game.
  useEffect(() => {
    const onPopState = () => {
      stopVoice();
      setCiteState((curr) => (curr ? { ...curr, open: false } : null));
      setSearchFocusTick(0);
      setGoblinMode(readGoblinModeFromLocation());
      setRoute(readRouteFromLocation());
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [stopVoice]);

  // Once the catalogue loads, sync a deep-linked game with the DO session or strip stale ids.
  useEffect(() => {
    if (!loaded || route.view !== "chat") return;
    const found = games.some((game) => game.id === route.gameId);
    if (!found) {
      writeRouteToHistory({ view: "catalogue", gameId: null }, true);
      return;
    }
    if (route.gameId !== activeGameId) {
      clearHistory();
      void agent.stub.selectGame(route.gameId);
    }
    // oxlint-disable-next-line react-hooks/exhaustive-deps, react/exhaustive-effect-dependencies -- only reconcile once catalogue loads or deep-link id changes.
  }, [loaded, route.view, route.gameId]);

  const navigate = useCallback((next: RouteState) => {
    writeRouteToHistory(next);
    setRoute(next);
  }, []);

  const focusSearch = useCallback(() => {
    stopVoice();
    navigate({ view: "catalogue", gameId: null });
    setSearchFocusTick((tick) => tick + 1);
  }, [stopVoice, navigate]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (citeState?.open) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        focusSearch();
        return;
      }
      if (event.key === "/" && !event.metaKey && !event.ctrlKey && !event.altKey) {
        const target = event.target as HTMLElement | null;
        const tag = target?.tagName;
        if (
          tag === "INPUT" ||
          tag === "TEXTAREA" ||
          tag === "SELECT" ||
          target?.isContentEditable
        ) {
          return;
        }
        event.preventDefault();
        focusSearch();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [focusSearch, citeState?.open]);

  function enterGame(id: string) {
    if (id !== activeGameId) clearHistory();
    setSearchFocusTick(0);
    navigate({ view: "chat", gameId: id });
    if (typeof window !== "undefined" && window.scrollY > 0) {
      const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
      window.scrollTo({ top: 0, behavior: reduced ? "auto" : "smooth" });
    }
    void agent.stub.selectGame(id);
  }

  const selectedGame =
    route.view === "chat" ? (games.find((game) => game.id === route.gameId) ?? null) : null;
  const speaking = voice.speakingId !== null;
  const inChat = route.view === "chat" && selectedGame !== null;

  const stepLabel = inChat ? `In session · ${selectedGame.name}` : "Pick a game";
  const ribbon = inChat
    ? isStreaming
      ? "Mmm… let me thumb the tome and find the very line…"
      : `Ask on. Every ${selectedGame.name} rule is inked in my ledger — I cite chapter and verse.`
    : "Welcome, seeker. Which game's tome shall I guard for you today?";

  return (
    <LazyMotion features={domMax} strict>
      <MotionConfig reducedMotion="user">
        <Tooltip.Provider delayDuration={160} skipDelayDuration={250}>
          {route.view === "about" ? (
            <Suspense fallback={null}>
              <About
                gameCount={games.length}
                onBack={() => {
                  setSearchFocusTick(0);
                  navigate({ view: "catalogue", gameId: null });
                }}
              />
            </Suspense>
          ) : (
            <Parlour
              stepLabel={stepLabel}
              ribbon={ribbon}
              speaking={speaking}
              thinking={inChat && isStreaming}
              amplitude={voice.amplitude}
              mouth={voice.mouth}
              voicePeak={voice.voicePeak}
              hasLiveAudio={voice.hasLiveAudio}
              compactMobile={inChat}
              soundEnabled={soundEnabled}
              goblinMode={goblinMode}
              onToggleGoblinMode={() => {
                setGoblinMode((prev) => {
                  const next: GoblinMode = prev === "3d" ? "25d" : "3d";
                  writeGoblinModeToHistory(next);
                  return next;
                });
              }}
              onToggleSound={() => {
                setSoundEnabled((prev) => {
                  const next = !prev;
                  setFoleyEnabled(next);
                  return next;
                });
              }}
              onFocusSearch={games.length > 6 ? focusSearch : undefined}
            >
              <LayoutGroup>
                <AnimatePresence mode="popLayout" initial={false}>
                  {inChat ? (
                    <m.div
                      key={`chat-${selectedGame.id}`}
                      className="w-full"
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      exit={{ opacity: 0 }}
                      transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
                    >
                      <Chat
                        game={selectedGame}
                        messages={messages}
                        isStreaming={isStreaming}
                        amplitude={voice.amplitude}
                        onSend={(text) => {
                          stopVoice();
                          void sendMessage({ role: "user", parts: [{ type: "text", text }] });
                        }}
                        onStop={() => void stop()}
                        onNewConversation={() => {
                          stopVoice();
                          clearHistory();
                        }}
                        onBack={() => {
                          stopVoice();
                          setSearchFocusTick(0);
                          navigate({ view: "catalogue", gameId: null });
                        }}
                        onOpenCitation={(citations, index) =>
                          setCiteState({ open: true, citations, index })
                        }
                        onToggleSpeak={voice.toggle}
                        speakingId={voice.speakingId}
                        loadingId={voice.loadingId}
                        errorId={voice.errorId}
                      />
                    </m.div>
                  ) : (
                    <m.div
                      key="catalogue"
                      className="w-full"
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      exit={{ opacity: 0 }}
                      transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
                    >
                      <Catalogue
                        games={games}
                        ready={loaded}
                        focusSearchTick={searchFocusTick}
                        onPick={enterGame}
                        onAbout={() => {
                          navigate({ view: "about", gameId: null });
                          if (typeof window !== "undefined" && window.scrollY > 0) {
                            const reduced =
                              window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ??
                              false;
                            window.scrollTo({ top: 0, behavior: reduced ? "auto" : "smooth" });
                          }
                        }}
                      />
                    </m.div>
                  )}
                </AnimatePresence>
              </LayoutGroup>
            </Parlour>
          )}

          {citeState !== null ? (
            <Suspense fallback={null}>
              <CitationModal
                open={citeState.open}
                citations={citeState.citations}
                index={citeState.index}
                onChangeIndex={(nextIndex) => {
                  setCiteState((curr) => (curr ? { ...curr, index: nextIndex } : null));
                }}
                onClose={() => {
                  setCiteState((curr) => (curr ? { ...curr, open: false } : null));
                }}
              />
            </Suspense>
          ) : null}
        </Tooltip.Provider>
      </MotionConfig>
    </LazyMotion>
  );
}
