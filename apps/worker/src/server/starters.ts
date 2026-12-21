import { sql } from "drizzle-orm";

import {
  DEFAULT_STARTERS,
  type StarterQuestionsResponse,
  type StarterSource,
} from "../shared/types";
import { db } from "./db";
import { extractAiText, findEvalModelSpec, GENERATION_MODEL } from "./rag/models";

export const STARTER_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
export const STARTER_HYPE_FALLBACK_TTL_MS = 24 * 60 * 60 * 1000; // 1 day
export const STARTER_DEFAULT_FALLBACK_TTL_MS = 60 * 60 * 1000; // 1 hour

const MAX_CHUNKS_SAMPLE = 60;
const MAX_PROMPT_CANDIDATES = 24;
const MAX_PROMPT_HEADINGS = 16;
const MIN_STARTER_COUNT = 3;
const MAX_STARTER_COUNT = 4;
const MIN_STARTER_LEN = 12;
const MAX_STARTER_LEN = 115;

interface CachedStarterRecord {
  fingerprint: string;
  questions: string[];
  source: StarterSource;
  generatedAt: string;
  expiresAt: string;
}

// Per-isolate coalescing for concurrent cold misses on the same game/fingerprint.
const inFlight = new Map<string, Promise<StarterQuestionsResponse>>();

export function starterCacheKey(gameId: string): string {
  return `starters/${encodeURIComponent(gameId)}.json`;
}

export function parseHypeQuestionsColumn(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is string => typeof item === "string")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
  } catch {
    return [];
  }
}

export function sampleEvenly<T>(items: readonly T[], count: number): T[] {
  if (count <= 0 || items.length === 0) return [];
  if (items.length <= count) return [...items];
  if (count === 1) {
    const first = items[0];
    return first === undefined ? [] : [first];
  }
  const out: T[] = [];
  const step = (items.length - 1) / (count - 1);
  for (let i = 0; i < count; i++) {
    const idx = Math.round(i * step);
    const item = items[idx];
    if (item !== undefined) out.push(item);
  }
  return out;
}

function cleanQuestionList(items: readonly unknown[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    if (typeof raw !== "string") continue;
    const q = raw.trim().replaceAll(/\s+/g, " ");
    if (q.length < MIN_STARTER_LEN || q.length > MAX_STARTER_LEN || !q.endsWith("?")) continue;
    const key = q.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(q);
    if (out.length >= MAX_STARTER_COUNT) break;
  }
  return out;
}

export function parseStarterResponse(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];

  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  const candidates = [unfenced];
  const start = unfenced.indexOf("[");
  const end = unfenced.lastIndexOf("]");
  if (start !== -1 && end > start && (start > 0 || end < unfenced.length - 1)) {
    candidates.push(unfenced.slice(start, end + 1));
  }

  for (const text of candidates) {
    try {
      const parsed: unknown = JSON.parse(text);
      if (Array.isArray(parsed)) return cleanQuestionList(parsed);
    } catch {
      // try next candidate
    }
  }
  return [];
}

export function buildStarterPrompt(
  gameName: string,
  candidates: readonly string[],
  headings: readonly string[],
): string {
  const sections: string[] = [
    `You are curating 4 crisp, engaging starter rules questions for a tabletop game app featuring "${gameName}".`,
    "Return ONLY a JSON array of 4 question strings. No prose, no markdown fences, no numbering.",
    "Rules for each question:",
    "- Specific to the game's actual mechanics, edge cases, or scoring (not generic filler).",
    "- Short and scannable (under 80 characters ideally, strictly 12-115 characters).",
    "- Ends with a question mark.",
    "- Cover varied parts of the game (setup, turn actions, special cards/rules, scoring/winning).",
  ];

  if (headings.length > 0) {
    sections.push(`\nRulebook section headings:\n${headings.map((h) => `- ${h}`).join("\n")}`);
  }
  if (candidates.length > 0) {
    sections.push(
      `\nSample questions derived from the indexed rulebook:\n${candidates.map((q) => `- ${q}`).join("\n")}`,
    );
  }
  return sections.join("\n");
}

function isValidCachedRecord(
  value: unknown,
  fingerprint: string,
  nowMs: number,
): value is CachedStarterRecord {
  if (!value || typeof value !== "object") return false;
  const rec = value as Partial<CachedStarterRecord>;
  if (rec.fingerprint !== fingerprint) return false;
  if (rec.source !== "llm" && rec.source !== "hype" && rec.source !== "default") return false;
  if (typeof rec.generatedAt !== "string" || typeof rec.expiresAt !== "string") return false;
  if (!Array.isArray(rec.questions) || rec.questions.length < MIN_STARTER_COUNT) return false;
  if (!rec.questions.every((q) => typeof q === "string" && q.trim().length > 0)) return false;
  const expiresMs = Date.parse(rec.expiresAt);
  return Number.isFinite(expiresMs) && nowMs < expiresMs;
}

function uniqueStrings(items: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

async function generateStarterRecord(
  env: Env,
  gameId: string,
  gameName: string,
  fingerprint: string,
): Promise<StarterQuestionsResponse> {
  const chunkRows = await db(env).all<{
    hypeQuestions: string | null;
    headingPath: string | null;
  }>(sql`
    SELECT c.hype_questions AS hypeQuestions, c.heading_path AS headingPath
    FROM chunks c
    INNER JOIN documents d ON d.id = c.document_id
    WHERE d.game_id = ${gameId} AND d.status = 'ready'
    ORDER BY
      CASE d.kind
        WHEN 'base' THEN 0
        WHEN 'expansion' THEN 1
        WHEN 'errata' THEN 2
        ELSE 3
      END,
      c.ordinal
    LIMIT ${MAX_CHUNKS_SAMPLE}
  `);

  const allHype: string[] = [];
  const allHeadings: string[] = [];
  for (const row of chunkRows) {
    allHype.push(...parseHypeQuestionsColumn(row.hypeQuestions));
    if (row.headingPath) allHeadings.push(row.headingPath);
  }

  const sampledCandidates = sampleEvenly(uniqueStrings(allHype), MAX_PROMPT_CANDIDATES);
  const sampledHeadings = sampleEvenly(uniqueStrings(allHeadings), MAX_PROMPT_HEADINGS);

  let llmQuestions: string[] = [];
  if (sampledCandidates.length > 0 || sampledHeadings.length > 0) {
    try {
      const spec = findEvalModelSpec(GENERATION_MODEL);
      const payload: Record<string, unknown> = {
        messages: [
          {
            role: "system",
            content:
              "You curate concise tabletop game starter questions and respond strictly with a JSON array of strings.",
          },
          {
            role: "user",
            content: buildStarterPrompt(gameName, sampledCandidates, sampledHeadings),
          },
        ],
        ...(spec?.useMaxCompletionTokens ? { max_completion_tokens: 240 } : { max_tokens: 240 }),
        ...(spec?.reasoningEffort ? { reasoning_effort: spec.reasoningEffort } : {}),
      };
      const raw = await (
        env.AI.run as (model: string, input: Record<string, unknown>) => Promise<unknown>
      )(GENERATION_MODEL, payload);
      llmQuestions = parseStarterResponse(extractAiText(raw));
    } catch (err) {
      console.error("[starters] LLM generation failed, falling back:", err);
    }
  }

  const nowMs = Date.now();
  let questions: string[];
  let source: StarterSource;
  let ttlMs: number;

  if (llmQuestions.length >= MIN_STARTER_COUNT) {
    questions = llmQuestions;
    source = "llm";
    ttlMs = STARTER_TTL_MS;
  } else {
    const cleanHype = cleanQuestionList(sampledCandidates);
    if (cleanHype.length >= MIN_STARTER_COUNT) {
      questions = cleanHype;
      source = "hype";
      ttlMs = STARTER_HYPE_FALLBACK_TTL_MS;
    } else {
      questions = [...DEFAULT_STARTERS];
      source = "default";
      ttlMs = STARTER_DEFAULT_FALLBACK_TTL_MS;
    }
  }

  const generatedAt = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + ttlMs).toISOString();
  const record: CachedStarterRecord = {
    fingerprint,
    questions,
    source,
    generatedAt,
    expiresAt,
  };

  try {
    await env.RULEBOOKS?.put(starterCacheKey(gameId), JSON.stringify(record), {
      httpMetadata: { contentType: "application/json" },
    });
  } catch (err) {
    console.error("[starters] R2 cache write failed:", err);
  }

  return {
    questions,
    source,
    cached: false,
    generatedAt,
    expiresAt,
  };
}

export async function getGameStarterQuestions(
  env: Env,
  gameId: string,
): Promise<{ status: "ok"; payload: StarterQuestionsResponse } | { status: "not_found" }> {
  const rows = await db(env).all<{
    id: string;
    name: string;
    docCount: number;
    latestIngest: string;
  }>(sql`
    SELECT
      g.id AS id,
      g.name AS name,
      COUNT(d.id) AS docCount,
      COALESCE(MAX(d.ingested_at), '') AS latestIngest
    FROM games g
    LEFT JOIN documents d ON d.game_id = g.id AND d.status = 'ready'
    WHERE g.id = ${gameId}
    GROUP BY g.id
    LIMIT 1
  `);

  const game = rows[0];
  if (!game) return { status: "not_found" };

  const fingerprint = `${game.docCount}:${game.latestIngest}`;
  const key = starterCacheKey(gameId);

  try {
    const obj = await env.RULEBOOKS?.get(key);
    if (obj) {
      const parsed: unknown = await obj.json();
      if (isValidCachedRecord(parsed, fingerprint, Date.now())) {
        return {
          status: "ok",
          payload: {
            questions: parsed.questions,
            source: parsed.source,
            cached: true,
            generatedAt: parsed.generatedAt,
            expiresAt: parsed.expiresAt,
          },
        };
      }
    }
  } catch {
    // Cache read/parse failure — regenerate below.
  }

  const flightKey = `${gameId}:${fingerprint}`;
  const existing = inFlight.get(flightKey);
  if (existing) {
    const payload = await existing;
    return { status: "ok", payload };
  }

  const task = generateStarterRecord(env, gameId, game.name, fingerprint).finally(() => {
    inFlight.delete(flightKey);
  });
  inFlight.set(flightKey, task);
  const payload = await task;
  return { status: "ok", payload };
}
