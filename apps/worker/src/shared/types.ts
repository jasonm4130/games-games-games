// Domain model — see CONTEXT.md for the canonical definitions.

import type { UIMessage } from "ai";

export type DocumentStatus = "pending" | "ingesting" | "ready" | "failed";

/** Per-Session state held by the RulesAgent Durable Object (persists across hibernation). */
export interface RulesAgentState {
  /** The Game the Session is scoped to; undefined until the user picks one (ADR 0004). */
  activeGameId: string | undefined;
  /**
   * The last user question that grounded on its own. Folded into a terse follow-up's retrieval so
   * an anaphoric question ("what about 4 players?") stays in scope. Undefined until one grounds.
   */
  lastGroundedQuery?: string;
}

/** A Rulebook's role within its Game; errata overrides base rules (ADR 0004). */
export type DocumentKind = "base" | "expansion" | "errata";

/** A specific tabletop game whose rules the system can answer about. */
export interface Game {
  id: string;
  name: string;
  edition: string | null;
  createdAt: string;
}

/** The Catalogue-facing subset of a Game sent to the client (no internal timestamps). */
export interface GameSummary extends Pick<Game, "id" | "name" | "edition"> {
  /** Number of indexed rulebooks (base + expansions + errata) for this Game. */
  documentCount?: number;
  /** Number of expansion rulebooks indexed for this Game. */
  expansionCount?: number;
}

/** A source document describing a Game's rules, stored in R2. */
export interface RulebookDocument {
  id: string;
  gameId: string;
  r2Key: string;
  title: string;
  kind: DocumentKind;
  status: DocumentStatus;
  /** Number of indexed Chunks once status is "ready"; null otherwise. */
  chunksCount: number | null;
  ingestedAt: string | null;
  createdAt: string;
}

/**
 * A retrievable segment of a Rulebook — the unit embedded into Vectorize. The Chunk `id`
 * doubles as the Vectorize vector id (ADR 0004).
 */
export interface Chunk {
  id: string;
  documentId: string;
  ordinal: number;
  text: string;
  /** Source page span for Citations; null for non-paginated sources. */
  pageStart: number | null;
  pageEnd: number | null;
  /** Contextual-retrieval blurb; prepended to `text` at embed time only. */
  contextBlurb: string | null;
  headingPath: string | null;
  createdAt: string;
}

/**
 * A chunk ready to embed + persist. `text` is the raw chunk stored in D1 and shown in
 * Citations; `embedText` carries the heading-path prefix and is used only for embedding.
 */
export interface ChunkInput {
  text: string;
  embedText: string;
  pageStart: number | null;
  pageEnd: number | null;
  headingPath: string | null;
  isTable: boolean;
}

/** A Chunk returned from Retrieval, with its similarity score. */
export interface RetrievedChunk {
  chunk: Pick<
    Chunk,
    "id" | "documentId" | "ordinal" | "text" | "pageStart" | "pageEnd" | "headingPath"
  >;
  /** Name of the Game the chunk belongs to (retrieval is Game-scoped) — for Citations. */
  gameName: string;
  /** Title of the source Rulebook (Document) — disambiguates which book within a Game. */
  documentTitle: string;
  /** base | expansion | errata — lets the grounding tell the model which book a passage is from. */
  documentKind: DocumentKind;
  score: number;
}

/** A reference from a Ruling back to the Chunk that supports it, for verification. */
export interface Citation {
  chunkId: string;
  documentId: string;
  gameName: string;
  /** Title of the source Rulebook — shown so a Citation names which book within a Game. */
  documentTitle: string;
  ordinal: number;
  pageStart: number | null;
  pageEnd: number | null;
  headingPath: string | null;
  text: string;
  score: number;
}

/**
 * The chat's UI message shape: assistant turns carry a `data-citations` part alongside the
 * streamed text, so the client can render verifiable Citation cards keyed to the [N] markers.
 */
export type RulesUIMessage = UIMessage<never, { citations: Citation[] }>;

/**
 * Result of the RulesAgent `speak` RPC (goblin TTS). Returns a short-lived signed streaming URL
 * (`GET /api/tts/stream?token=...`) so audio starts playing progressively without base64 buffering
 * over the WebSocket; `audio` remains optional for backwards compatibility. On a rate-limit,
 * daily-cap, or configuration failure, `reason` is an in-character message for the client.
 */
export type SpeakResult =
  | { ok: true; url: string; audio?: string }
  | { ok: true; audio: string; url?: string }
  | { ok: false; reason: string };

/** When each character of a ruling is spoken, from the start of its audio. */
export interface SpeechTimings {
  chars: string[];
  startsMs: number[];
  endsMs: number[];
}

/**
 * Body of `GET /api/tts/timings`: `pending` while the speech is still being generated, `none` when
 * this audio will never have timings.
 */
export type SpeechTimingsResponse =
  | ({ status: "ready" } & SpeechTimings)
  | { status: "pending" }
  | { status: "none" };

/**
 * Structural RPC contract between the browser SPA (`useAgent`) and the `RulesAgent` Durable
 * Object. Keeping this in `shared/` lets `tsconfig.client.json` typecheck without pulling
 * `@cloudflare/workers-types` or Node globals into the client bundle.
 */
export interface RulesAgentRpc {
  readonly state: RulesAgentState;
  selectGame(gameId: string): Promise<void>;
  listGames(): Promise<GameSummary[]>;
  speak(messageId: string): Promise<SpeakResult>;
}

export type StarterSource = "llm" | "hype" | "default";

export interface StarterQuestionsResponse {
  questions: string[];
  source: StarterSource;
  cached: boolean;
  generatedAt: string;
  expiresAt: string;
}

export const DEFAULT_STARTERS = [
  "How many players can play?",
  "How do you win?",
  "What happens on your turn?",
] as const;
