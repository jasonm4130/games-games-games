/**
 * Zero-LLM-cost D1 → Vectorize re-embedder (for shadow embedding A/B tests and approved cutovers).
 *
 * Reads existing chunks (`context_blurb`, `heading_path`, `text`, `hype_questions`) straight from
 * D1, embeds them with `--embed-model` (using `{ documents }` for asymmetric `qwen3-embedding-0.6b`
 * or `{ text }` for `bge-m3`), and upserts to Vectorize:
 *   - `--shadow-suffix " (Qwen3 Shadow)"` clones the game+documents+chunks rows into a shadow Game
 *     in D1 so live games and vectors are COMPLETELY untouched.
 *   - `--cleanup` removes a shadow Game and its vectors (including `#q0..#q9` suffixes).
 *   - `--dry-run` reports chunk & question vector counts without writing anything.
 *
 * Do NOT run without `--shadow-suffix` on live games until explicitly approved!
 */

import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { ALL_EMBEDDING_MODELS, EMBEDDING_MODEL, type EmbeddingModel } from "worker/rag/models";

import {
  D1_DATABASE,
  d1Select,
  fail,
  resolveCloudflareAuth,
  resolveGameId,
  sqlStr,
  workersAiRun,
  wrangler,
} from "./lib/wrangler";

const VECTORIZE_INDEX = "ggg-rules-index";
const EMBED_BATCH = 50; // conservative for both bge-m3 and qwen3-embedding-0.6b token caps
const DELETE_BATCH = 100;
const HYPE_SUFFIXES = 10;

interface DocRow {
  id: string;
  title: string;
  kind: string;
  r2_key: string;
}

interface ChunkRow {
  id: string;
  document_id: string;
  ordinal: number;
  text: string;
  page_start: number | null;
  page_end: number | null;
  context_blurb: string | null;
  heading_path: string | null;
  hype_questions: string | null;
}

async function d1File(path: string): Promise<void> {
  await wrangler(["d1", "execute", D1_DATABASE, "--remote", "--file", path]);
}

async function d1Exec(sql: string): Promise<void> {
  await wrangler(["d1", "execute", D1_DATABASE, "--remote", "--command", sql]);
}

async function embedDocs(
  texts: string[],
  model: EmbeddingModel,
  auth: { accountId: string; aiToken: string },
): Promise<number[][]> {
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += EMBED_BATCH) {
    const batch = texts.slice(i, i + EMBED_BATCH);
    const body = model === "@cf/qwen/qwen3-embedding-0.6b" ? { documents: batch } : { text: batch };
    const json = await workersAiRun<{
      result: { data: number[][] };
      success: boolean;
      errors: unknown[];
    }>(model, body, auth);
    if (!json.success) throw new Error(`Workers AI embed failed: ${JSON.stringify(json.errors)}`);
    out.push(...json.result.data);
  }
  return out;
}

async function deleteVectors(ids: string[]): Promise<void> {
  for (let i = 0; i < ids.length; i += DELETE_BATCH) {
    const batch = ids.slice(i, i + DELETE_BATCH);
    await wrangler(["vectorize", "delete-vectors", VECTORIZE_INDEX, "--ids", ...batch]);
  }
}

async function cleanupShadow(gameName: string): Promise<void> {
  const gameId = await resolveGameId(gameName);
  if (!gameId) {
    console.log(`Shadow game "${gameName}" not found — nothing to clean up.`);
    return;
  }
  const chunkRows = await d1Select<{ id: string }>(
    `SELECT c.id FROM chunks c JOIN documents d ON d.id = c.document_id WHERE d.game_id = ${sqlStr(gameId)}`,
  );
  const allIds: string[] = [];
  for (const r of chunkRows) {
    allIds.push(r.id);
    for (let q = 0; q < HYPE_SUFFIXES; q++) allIds.push(`${r.id}#q${q}`);
  }
  console.log(`→ deleting ${allIds.length} shadow vectors for "${gameName}"`);
  if (allIds.length > 0) await deleteVectors(allIds);
  await d1Exec(`DELETE FROM games WHERE id = ${sqlStr(gameId)}`);
  console.log(`✓ deleted shadow game "${gameName}"`);
}

function parseQs(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((q): q is string => typeof q === "string" && q.trim().length > 0)
      : [];
  } catch {
    return [];
  }
}

function numOrNull(n: number | null): string {
  return n === null ? "NULL" : String(n);
}

function strOrNull(s: string | null): string {
  return s === null ? "NULL" : sqlStr(s);
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      game: { type: "string" },
      "embed-model": { type: "string", default: EMBEDDING_MODEL },
      "shadow-suffix": { type: "string" },
      "dry-run": { type: "boolean", default: false },
      cleanup: { type: "boolean", default: false },
    },
  });

  const game = values.game ?? fail("--game is required");
  if (values.cleanup) {
    const shadowName = values["shadow-suffix"] ? `${game}${values["shadow-suffix"]}` : game;
    await cleanupShadow(shadowName);
    return;
  }

  const embedModel = (values["embed-model"] ?? EMBEDDING_MODEL) as EmbeddingModel;
  if (!(ALL_EMBEDDING_MODELS as readonly string[]).includes(embedModel)) {
    fail(`invalid --embed-model "${embedModel}"`);
  }
  const shadowSuffix = values["shadow-suffix"];
  if (!shadowSuffix && !values["dry-run"]) {
    fail("refusing in-place live re-embed without --shadow-suffix (or --dry-run)");
  }

  const srcGameId = await resolveGameId(game);
  if (!srcGameId) fail(`game "${game}" not found in D1`);

  const docs = await d1Select<DocRow>(
    `SELECT id, title, kind, r2_key FROM documents WHERE game_id = ${sqlStr(srcGameId)}`,
  );
  const chunks = await d1Select<ChunkRow>(
    `SELECT c.id, c.document_id, c.ordinal, c.text, c.page_start, c.page_end, c.context_blurb, c.heading_path, c.hype_questions
     FROM chunks c JOIN documents d ON d.id = c.document_id
     WHERE d.game_id = ${sqlStr(srcGameId)} ORDER BY c.document_id, c.ordinal`,
  );
  const qCount = chunks.reduce((sum, c) => sum + parseQs(c.hype_questions).length, 0);
  console.log(
    `Game "${game}": ${docs.length} docs, ${chunks.length} chunks, ${qCount} HyPE questions → ${embedModel}`,
  );
  if (values["dry-run"]) return;

  const targetGameName = `${game}${shadowSuffix}`;
  // Clean up any previous shadow with the same name so re-runs stay idempotent.
  await cleanupShadow(targetGameName);

  const auth = await resolveCloudflareAuth();
  const embedTexts = chunks.map((c) => {
    const prefix = [c.context_blurb, c.heading_path].filter(Boolean).join("\n");
    return prefix ? `${prefix}\n${c.text}` : c.text;
  });
  const allQs = chunks.map((c) => parseQs(c.hype_questions));
  const flatQs = allQs.flat();

  console.log(`→ embedding ${embedTexts.length} chunks with ${embedModel}`);
  const chunkVecs = await embedDocs(embedTexts, embedModel, auth);
  console.log(`→ embedding ${flatQs.length} HyPE questions with ${embedModel}`);
  const qVecs = flatQs.length > 0 ? await embedDocs(flatQs, embedModel, auth) : [];

  const targetGameId = randomUUID();
  const docIdMap = new Map<string, string>();
  const sqlLines: string[] = [
    `INSERT INTO games (id, name, edition) VALUES (${sqlStr(targetGameId)}, ${sqlStr(targetGameName)}, NULL);`,
  ];
  for (const d of docs) {
    const newDocId = randomUUID();
    docIdMap.set(d.id, newDocId);
    const count = chunks.filter((c) => c.document_id === d.id).length;
    sqlLines.push(
      `INSERT INTO documents (id, game_id, title, kind, r2_key, status, chunks_count, ingested_at) VALUES (${sqlStr(newDocId)}, ${sqlStr(targetGameId)}, ${sqlStr(d.title)}, ${sqlStr(d.kind)}, ${sqlStr(d.r2_key)}, 'ready', ${count}, datetime('now'));`,
    );
  }

  const ndjsonLines: string[] = [];
  let qi = 0;

  chunks.forEach((c, i) => {
    const newChunkId = randomUUID();
    const newDocId = docIdMap.get(c.document_id) as string;
    sqlLines.push(
      `INSERT INTO chunks (id, document_id, ordinal, text, page_start, page_end, context_blurb, heading_path, hype_questions) VALUES (${sqlStr(newChunkId)}, ${sqlStr(newDocId)}, ${c.ordinal}, ${sqlStr(c.text)}, ${numOrNull(c.page_start)}, ${numOrNull(c.page_end)}, ${strOrNull(c.context_blurb)}, ${strOrNull(c.heading_path)}, ${strOrNull(c.hype_questions)});`,
    );
    ndjsonLines.push(
      JSON.stringify({
        id: newChunkId,
        values: chunkVecs[i],
        metadata: { game_id: targetGameId, document_id: newDocId },
      }),
    );
    for (let q = 0; q < (allQs[i]?.length ?? 0); q++) {
      ndjsonLines.push(
        JSON.stringify({
          id: `${newChunkId}#q${q}`,
          values: qVecs[qi++],
          metadata: { game_id: targetGameId, document_id: newDocId },
        }),
      );
    }
  });

  const workdir = await mkdtemp(join(tmpdir(), "ggg-reembed-"));
  try {
    const sqlPath = join(workdir, "shadow.sql");
    const ndjsonPath = join(workdir, "vectors.ndjson");
    await writeFile(sqlPath, sqlLines.join("\n"));
    await writeFile(ndjsonPath, ndjsonLines.join("\n"));
    console.log(`→ writing shadow D1 rows for "${targetGameName}"`);
    await d1File(sqlPath);
    console.log(`→ upserting ${ndjsonLines.length} vectors to Vectorize`);
    await wrangler(["vectorize", "upsert", VECTORIZE_INDEX, "--file", ndjsonPath]);
    console.log(
      `✓ shadow ready: "${targetGameName}" (${chunks.length} chunks, ${qVecs.length} HyPE Qs)`,
    );
  } finally {
    await rm(workdir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? (error.stack ?? error.message) : error);
  process.exit(1);
});
