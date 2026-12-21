/**
 * Re-enrich existing D1 documents in place with the upgraded single-pass contextual blurb + HyPE
 * pipeline (`enrichChunks` + `[Document — Heading]`-prefixed question embeddings), keeping chunk
 * ids intact and refreshing D1 + FTS5 + Vectorize atomically per document.
 *
 * Usage:
 *   pnpm reenrich [--game "Catan"] [--concurrency 6] [--llm-provider workers-ai|moonshot] [--dry-run]
 */

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { AutoTokenizer } from "@huggingface/transformers";
import { EMBEDDING_MODEL } from "worker/rag/models";

import {
  d1File,
  embedAll,
  enrichChunks,
  expandChunkIdsWithQuestionSuffixes,
  formatQuestionEmbedText,
  type VectorRecord,
  vectorizeDeleteByIds,
  vectorizeUpsert,
} from "./ingest";
import { d1Select, fail, resolveCloudflareAuth, sqlStr } from "./lib/wrangler";

interface DocRow {
  id: string;
  game_id: string;
  game_name: string;
  title: string;
  kind: string;
  chunks_count: number | null;
}

interface ChunkRow {
  id: string;
  ordinal: number;
  text: string;
  heading_path: string | null;
}

async function withRateLimitRetry<T>(label: string, fn: () => Promise<T>): Promise<T> {
  for (let attempt = 1; attempt <= 6; attempt++) {
    try {
      return await fn();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if ((msg.includes("429") || msg.includes("3021")) && attempt < 6) {
        console.warn(`  ⏸ ${label}: rate-limited (attempt ${attempt}/6); cooling down 65s…`);
        await new Promise((r) => setTimeout(r, 65_000));
        continue;
      }
      throw err;
    }
  }
  throw new Error(`unreachable: ${label}`);
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      game: { type: "string" },
      concurrency: { type: "string", default: "3" },
      "llm-provider": { type: "string", default: "workers-ai" },
      "dry-run": { type: "boolean", default: false },
    },
  });

  const gameFilter = values.game?.trim();
  const concurrency = Math.max(1, Number.parseInt(values.concurrency ?? "3", 10) || 3);
  const provider: "workers-ai" | "moonshot" =
    values["llm-provider"] === "moonshot" ? "moonshot" : "workers-ai";
  const dryRun = values["dry-run"];

  const whereGame = gameFilter ? `AND g.name = ${sqlStr(gameFilter)}` : "";
  const docs = await d1Select<DocRow>(
    `SELECT d.id, d.game_id, g.name AS game_name, d.title, d.kind, d.chunks_count
     FROM documents d
     JOIN games g ON g.id = d.game_id
     WHERE d.status = 'ready' ${whereGame}
     ORDER BY g.name, d.kind, d.title`,
  );

  if (docs.length === 0) {
    fail(gameFilter ? `No ready documents found for game "${gameFilter}"` : "No ready documents");
  }

  const totalChunks = docs.reduce((sum, d) => sum + (d.chunks_count ?? 0), 0);
  console.log(
    `Found ${docs.length} ready document(s) (~${totalChunks} chunks) | provider=${provider} | concurrency=${concurrency}${dryRun ? " | DRY RUN" : ""}`,
  );
  if (dryRun) {
    for (const d of docs) {
      console.log(`  - ${d.game_name} / ${d.title} (${d.kind}, ${d.chunks_count ?? "?"} chunks)`);
    }
    return;
  }

  const { accountId, aiToken } = await resolveCloudflareAuth();
  const tokenizer = await AutoTokenizer.from_pretrained("Xenova/bge-m3");
  const countTokens = (text: string): number => tokenizer.encode(text).length;

  let totalQuestions = 0;
  let processedChunks = 0;

  for (const [idx, doc] of docs.entries()) {
    const docLabel = `${doc.game_name} — ${doc.title}`;
    const chunks = await d1Select<ChunkRow>(
      `SELECT id, ordinal, text, heading_path
       FROM chunks
       WHERE document_id = ${sqlStr(doc.id)}
       ORDER BY ordinal ASC`,
    );
    if (chunks.length === 0) {
      console.log(`[${idx + 1}/${docs.length}] ${docLabel}: 0 chunks, skipping`);
      continue;
    }

    const reconstructedDoc = chunks
      .map((c) => (c.heading_path ? `## ${c.heading_path}\n${c.text}` : c.text))
      .join("\n\n");

    const t0 = performance.now();
    console.log(
      `\n[${idx + 1}/${docs.length}] ${docLabel} (${chunks.length} chunks, ${reconstructedDoc.length} chars) → enriching…`,
    );

    const enriched = await withRateLimitRetry(docLabel, () =>
      enrichChunks(
        reconstructedDoc,
        chunks.map((c) => ({ text: c.text, headingPath: c.heading_path })),
        {
          documentTitle: docLabel,
          provider,
          concurrency,
          cfAuth: { accountId, aiToken },
        },
      ),
    );

    const chunkEmbedTexts = chunks.map((c, i) => {
      const heading = c.heading_path ? `${c.heading_path}\n` : "";
      const blurb = enriched[i]?.blurb ? `${enriched[i].blurb}\n` : "";
      return `${blurb}${heading}${c.text}`;
    });

    const questionEmbedTexts = enriched.flatMap((e, cIdx) =>
      e.questions.map((q) =>
        formatQuestionEmbedText(docLabel, chunks[cIdx]?.heading_path ?? null, q),
      ),
    );
    const qCount = questionEmbedTexts.length;

    console.log(
      `  → embedding ${chunkEmbedTexts.length} chunks + ${qCount} contextualized HyPE questions (${EMBEDDING_MODEL})`,
    );
    const chunkVectors = await withRateLimitRetry(`${docLabel} embed-chunks`, () =>
      embedAll(chunkEmbedTexts, countTokens, accountId, aiToken, EMBEDDING_MODEL),
    );
    const questionVectors =
      questionEmbedTexts.length > 0
        ? await withRateLimitRetry(`${docLabel} embed-qs`, () =>
            embedAll(questionEmbedTexts, countTokens, accountId, aiToken, EMBEDDING_MODEL),
          )
        : [];

    const workdir = await mkdtemp(join(tmpdir(), "ggg-reenrich-"));
    try {
      // Update D1 context_blurb + hype_questions in place (chunks_fts triggers update automatically).
      const updateSql = chunks
        .map((c, i) => {
          const blurb = enriched[i]?.blurb ? sqlStr(enriched[i].blurb) : "NULL";
          const qs = enriched[i]?.questions.length
            ? sqlStr(JSON.stringify(enriched[i].questions))
            : "NULL";
          return `UPDATE chunks SET context_blurb = ${blurb}, hype_questions = ${qs} WHERE id = ${sqlStr(c.id)};`;
        })
        .join("\n");
      const sqlPath = join(workdir, "update.sql");
      await writeFile(sqlPath, updateSql);
      console.log(`  → updating ${chunks.length} chunk rows in D1 (FTS5 syncs via triggers)`);
      await d1File(sqlPath);

      // Delete old chunk + #q0..#q9 vectors so lower density-scaled question counts never leave orphans.
      const deleteIds = expandChunkIdsWithQuestionSuffixes(chunks.map((c) => c.id));
      console.log(`  → replacing ${deleteIds.length} Vectorize ids (incl. old #q suffixes)`);
      await vectorizeDeleteByIds(deleteIds);

      const records: VectorRecord[] = [];
      let qi = 0;
      for (let cIdx = 0; cIdx < chunks.length; cIdx++) {
        const chunk = chunks[cIdx];
        const cVec = chunkVectors[cIdx];
        if (!chunk || !cVec) throw new Error(`Missing chunk/vector at index ${cIdx}`);
        records.push({
          id: chunk.id,
          values: cVec,
          metadata: { game_id: doc.game_id, document_id: doc.id },
        });
        for (let i = 0; i < (enriched[cIdx]?.questions.length ?? 0); i++) {
          const qVec = questionVectors[qi];
          if (!qVec) throw new Error(`Missing question vector at index ${qi}`);
          records.push({
            id: `${chunk.id}#q${i}`,
            values: qVec,
            metadata: { game_id: doc.game_id, document_id: doc.id },
          });
          qi++;
        }
      }
      await vectorizeUpsert(records, join(workdir, "vectors.ndjson"));

      processedChunks += chunks.length;
      totalQuestions += qCount;
      const secs = ((performance.now() - t0) / 1000).toFixed(1);
      console.log(
        `  ✓ ${docLabel}: ${chunks.length} chunks, ${qCount} HyPE Qs (avg ${(qCount / chunks.length).toFixed(1)}/chunk) in ${secs}s`,
      );
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  }

  console.log(
    `\n✓ Re-enriched ${docs.length} document(s): ${processedChunks} chunks, ${totalQuestions} HyPE Qs (avg ${(totalQuestions / Math.max(1, processedChunks)).toFixed(1)}/chunk).`,
  );
}

main().catch((error) => {
  console.error(error instanceof Error ? (error.stack ?? error.message) : error);
  process.exit(1);
});
