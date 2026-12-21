/**
 * Retrieval + generation EVAL HARNESS (ADR 0007, upgraded 2026-12-20).
 *
 * Exercises the REAL pipeline through POST /api/eval/* with:
 *   - Pluggable `--reranker <mode>` and `--embed-model <model>`
 *   - Cross-family judging (no model ever judges its own outputs) + `--judge` override
 *   - Faithfulness, Goblin Voice/Roleplay, and Conciseness scoring (`0 | 0.5 | 1`)
 *   - p50/p95 latency tracking for both retrieval and generation
 *   - Bounded concurrency (`--concurrency`, default 4)
 *   - `--out <path.json>` and `--compare <baseline.json>` delta reporting
 *   - `--followups <path.json>` multi-turn follow-up retrieval eval
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { parseArgs } from "node:util";

import {
  citationAttributionPrecision,
  citationValidity,
  hitRateAt,
  mrrAt,
  ndcgAt,
  parseCitationMarkers,
  precisionAt,
  recallAt,
  tokenOverlap,
} from "worker/rag/eval-metrics";
import {
  ALL_EMBEDDING_MODELS,
  extractAiText,
  findEvalModelSpec,
  GEN_EVAL_MODELS,
  pickCrossFamilyJudge,
  VALID_RERANKER_MODES,
} from "worker/rag/models";

import {
  d1Select,
  EVAL_USER_AGENT,
  fail,
  mapWithConcurrency,
  percentile,
  requireEnv,
  resolveCloudflareAuth,
  resolveGameId,
  sqlStr,
  workersAiRun,
} from "./lib/wrangler";

const DEFAULT_BASE_URL = "https://games.jasonmatthew.dev";
const HIT_K = 5;
const RECALL_K = 20;
const PRECISION_K = 5;
const RANK_K = 5;

interface GoldRow {
  game: string;
  edition?: string;
  query: string;
  priorQuery?: string;
  expectedChunkIds?: string[];
  expectedTextIncludes?: string[];
  _needsReview?: boolean;
}

interface RetrievalTimings {
  embedMs: number;
  searchMs: number;
  rerankMs: number;
  totalMs: number;
}

interface RetrievalSummary {
  n: number;
  hitAt5: number;
  mrrAt5: number;
  ndcgAt5: number;
  recallAt20: number;
  precisionAt5: number;
  falseRefusals?: number;
  p50Ms?: number;
  p95Ms?: number;
  p50EmbedMs?: number;
  p50SearchMs?: number;
  p50RerankMs?: number;
}

interface GenModelSummary {
  model: string;
  label: string;
  answered: number;
  total: number;
  citationValidity: number;
  citationAttribution: number;
  faithfulness: number;
  voice: number;
  conciseness: number;
  tokenOverlap: number;
  p50Ms: number;
  p95Ms: number;
  judge: string;
  samples: Array<{ game: string; query: string; answer: string }>;
}

interface EvalReport {
  timestamp: string;
  baseUrl: string;
  goldPath: string;
  reranker: string;
  embedModel?: string;
  retrieval?: {
    dense: RetrievalSummary;
    hybrid: RetrievalSummary;
  };
  followups?: {
    n: number;
    hitAt5: number;
    mrrAt5: number;
    falseRefusals: number;
  };
  generation?: Record<string, GenModelSummary>;
}

const chunkTextCache = new Map<string, { id: string; text: string }[]>();

async function gameChunks(gameId: string): Promise<{ id: string; text: string }[]> {
  const cached = chunkTextCache.get(gameId);
  if (cached) return cached;
  const rows = await d1Select<{ id: string; text: string }>(
    `SELECT c.id AS id, c.text AS text FROM chunks c JOIN documents d ON d.id = c.document_id WHERE d.game_id = ${sqlStr(gameId)}`,
  );
  chunkTextCache.set(gameId, rows);
  return rows;
}

const normalize = (text: string) => text.replace(/\s+/g, " ").trim().toLowerCase();

async function expectedIds(row: GoldRow, gameId: string): Promise<string[]> {
  if (row.expectedChunkIds?.length) return row.expectedChunkIds;
  if (!row.expectedTextIncludes?.length) return [];
  const chunks = await gameChunks(gameId);
  const needles = row.expectedTextIncludes.map(normalize);
  return chunks
    .filter((c) => {
      const hay = normalize(c.text);
      return needles.some((needle) => hay.includes(needle));
    })
    .map((c) => c.id);
}

async function postEval<T>(
  baseUrl: string,
  secret: string,
  path: string,
  body: Record<string, unknown>,
): Promise<T> {
  const res = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-eval-secret": secret,
      "user-agent": EVAL_USER_AGENT,
    },
    body: JSON.stringify(body),
  });
  if (res.status === 404) {
    fail(`${path} returned 404 — EVAL_SECRET unset on Worker or mismatched`);
  }
  if (!res.ok) fail(`${path} → ${res.status}: ${await res.text()}`);
  return (await res.json()) as T;
}

const mean = (values: number[]) =>
  values.length ? values.reduce((a, b) => a + b, 0) / values.length : Number.NaN;
const pct = (v: number) => (Number.isNaN(v) ? "—" : `${(v * 100).toFixed(1)}%`);
const fmtMs = (v: number | undefined) =>
  v === undefined || Number.isNaN(v) ? "—" : `${Math.round(v)}ms`;
const fmtDelta = (curr: number, prev: number | undefined, unit: "pct" | "ms") => {
  if (prev === undefined || Number.isNaN(prev) || Number.isNaN(curr)) return "";
  const diff = curr - prev;
  const sign = diff > 0 ? "+" : "";
  return unit === "pct"
    ? ` (${sign}${(diff * 100).toFixed(1)}pp)`
    : ` (${sign}${Math.round(diff)}ms)`;
};

async function runRetrievalEval(
  rows: GoldRow[],
  baseUrl: string,
  secret: string,
  opts: { reranker: string; embedModel?: string; concurrency: number; skipDense?: boolean },
): Promise<{ dense: RetrievalSummary; hybrid: RetrievalSummary }> {
  const resolved: Array<{ row: GoldRow; gameId: string; expected: string[] }> = [];
  const gameIds = new Set<string>();
  for (const row of rows) {
    const gameId = await resolveGameId(row.game, row.edition);
    if (!gameId) {
      console.warn(`⚠ "${row.query}" — Game "${row.game}" not found`);
      continue;
    }
    gameIds.add(gameId);
    const expected = await expectedIds(row, gameId);
    if (expected.length === 0) {
      console.warn(`⚠ "${row.query}" — no chunk matches expectedTextIncludes/Ids`);
      continue;
    }
    resolved.push({ row, gameId, expected });
  }
  if (resolved.length === 0) fail("no scorable gold rows");

  const dense = {
    hit: [] as number[],
    mrr: [] as number[],
    ndcg: [] as number[],
    recall: [] as number[],
    prec: [] as number[],
  };
  const hybrid = {
    hit: [] as number[],
    mrr: [] as number[],
    ndcg: [] as number[],
    recall: [] as number[],
    prec: [] as number[],
    refusals: 0,
    totalMs: [] as number[],
    embedMs: [] as number[],
    searchMs: [] as number[],
    rerankMs: [] as number[],
  };

  let done = 0;
  const results = await mapWithConcurrency(resolved, opts.concurrency, async (item) => {
    const baseBody = {
      gameId: item.gameId,
      query: item.row.query,
      reranker: opts.reranker,
      ...(opts.embedModel ? { embedModel: opts.embedModel } : {}),
    };
    const [d, h] = await Promise.all([
      opts.skipDense
        ? Promise.resolve(null)
        : postEval<{ final: string[]; candidates: string[] }>(
            baseUrl,
            secret,
            "/api/eval/retrieve",
            {
              ...baseBody,
              mode: "dense",
            },
          ),
      postEval<{ final: string[]; candidates: string[]; timings?: RetrievalTimings }>(
        baseUrl,
        secret,
        "/api/eval/retrieve",
        { ...baseBody, mode: "hybrid" },
      ),
    ]);
    done++;
    process.stdout.write(`\r  retrieval ${done}/${resolved.length}`);
    return { expected: item.expected, row: item.row, d, h };
  });
  console.log("");

  const misses: string[] = [];
  for (const r of results) {
    if (r.d) {
      dense.hit.push(hitRateAt(r.d.final, r.expected, HIT_K));
      dense.mrr.push(mrrAt(r.d.final, r.expected, RANK_K));
      dense.ndcg.push(ndcgAt(r.d.final, r.expected, RANK_K));
      dense.recall.push(recallAt(r.d.candidates, r.expected, RECALL_K));
      dense.prec.push(precisionAt(r.d.final, r.expected, PRECISION_K));
    }
    const hHit = hitRateAt(r.h.final, r.expected, HIT_K);
    hybrid.hit.push(hHit);
    hybrid.mrr.push(mrrAt(r.h.final, r.expected, RANK_K));
    hybrid.ndcg.push(ndcgAt(r.h.final, r.expected, RANK_K));
    hybrid.recall.push(recallAt(r.h.candidates, r.expected, RECALL_K));
    hybrid.prec.push(precisionAt(r.h.final, r.expected, PRECISION_K));
    if (r.h.final.length === 0) hybrid.refusals++;
    if (r.h.timings) {
      hybrid.totalMs.push(r.h.timings.totalMs);
      hybrid.embedMs.push(r.h.timings.embedMs);
      hybrid.searchMs.push(r.h.timings.searchMs);
      hybrid.rerankMs.push(r.h.timings.rerankMs);
    }
    if (hHit === 0)
      misses.push(`[${r.row.game}] ${r.row.query}${r.h.final.length === 0 ? " (REFUSED)" : ""}`);
  }

  const denseSummary: RetrievalSummary = {
    n: resolved.length,
    hitAt5: mean(dense.hit),
    mrrAt5: mean(dense.mrr),
    ndcgAt5: mean(dense.ndcg),
    recallAt20: mean(dense.recall),
    precisionAt5: mean(dense.prec),
  };
  const hybridSummary: RetrievalSummary = {
    n: resolved.length,
    hitAt5: mean(hybrid.hit),
    mrrAt5: mean(hybrid.mrr),
    ndcgAt5: mean(hybrid.ndcg),
    recallAt20: mean(hybrid.recall),
    precisionAt5: mean(hybrid.prec),
    falseRefusals: hybrid.refusals,
    p50Ms: percentile(hybrid.totalMs, 50),
    p95Ms: percentile(hybrid.totalMs, 95),
    p50EmbedMs: percentile(hybrid.embedMs, 50),
    p50SearchMs: percentile(hybrid.searchMs, 50),
    p50RerankMs: percentile(hybrid.rerankMs, 50),
  };

  console.log(
    `\n=== Retrieval (${resolved.length} Qs | reranker=${opts.reranker}${opts.embedModel ? ` | embed=${opts.embedModel}` : ""}) ===`,
  );
  console.table([
    {
      metric: "Hit-Rate@5",
      dense: pct(denseSummary.hitAt5),
      hybrid: pct(hybridSummary.hitAt5),
      delta: opts.skipDense ? "—" : pct(hybridSummary.hitAt5 - denseSummary.hitAt5),
    },
    {
      metric: "MRR@5",
      dense: pct(denseSummary.mrrAt5),
      hybrid: pct(hybridSummary.mrrAt5),
      delta: opts.skipDense ? "—" : pct(hybridSummary.mrrAt5 - denseSummary.mrrAt5),
    },
    {
      metric: "nDCG@5",
      dense: pct(denseSummary.ndcgAt5),
      hybrid: pct(hybridSummary.ndcgAt5),
      delta: opts.skipDense ? "—" : pct(hybridSummary.ndcgAt5 - denseSummary.ndcgAt5),
    },
    {
      metric: "Recall@20",
      dense: pct(denseSummary.recallAt20),
      hybrid: pct(hybridSummary.recallAt20),
      delta: opts.skipDense ? "—" : pct(hybridSummary.recallAt20 - denseSummary.recallAt20),
    },
    {
      metric: "Precision@5",
      dense: pct(denseSummary.precisionAt5),
      hybrid: pct(hybridSummary.precisionAt5),
      delta: opts.skipDense ? "—" : pct(hybridSummary.precisionAt5 - denseSummary.precisionAt5),
    },
  ]);
  console.log(
    `Hybrid false-refusal: ${hybrid.refusals}/${resolved.length} (${pct(hybrid.refusals / resolved.length)}) | ` +
      `latency p50=${fmtMs(hybridSummary.p50Ms)} p95=${fmtMs(hybridSummary.p95Ms)} ` +
      `(embed=${fmtMs(hybridSummary.p50EmbedMs)} search=${fmtMs(hybridSummary.p50SearchMs)} rerank=${fmtMs(hybridSummary.p50RerankMs)})`,
  );
  if (misses.length > 0 && misses.length <= 15) {
    console.log("Misses:");
    for (const m of misses) console.log(`  - ${m}`);
  }
  return { dense: denseSummary, hybrid: hybridSummary };
}

async function runFollowupEval(
  rows: GoldRow[],
  baseUrl: string,
  secret: string,
  opts: { reranker: string; embedModel?: string; concurrency: number },
) {
  const resolved: Array<{ row: GoldRow; gameId: string; expected: string[] }> = [];
  for (const row of rows) {
    const gameId = await resolveGameId(row.game, row.edition);
    if (!gameId) continue;
    const expected = await expectedIds(row, gameId);
    if (expected.length === 0) continue;
    resolved.push({ row, gameId, expected });
  }
  let refusals = 0;
  const hits: number[] = [];
  const mrrs: number[] = [];
  await mapWithConcurrency(resolved, opts.concurrency, async (item) => {
    const res = await postEval<{ final: string[] }>(baseUrl, secret, "/api/eval/retrieve", {
      gameId: item.gameId,
      query: item.row.query,
      priorQuery: item.row.priorQuery,
      reranker: opts.reranker,
      ...(opts.embedModel ? { embedModel: opts.embedModel } : {}),
    });
    if (res.final.length === 0) refusals++;
    hits.push(hitRateAt(res.final, item.expected, HIT_K));
    mrrs.push(mrrAt(res.final, item.expected, RANK_K));
  });
  const summary = {
    n: resolved.length,
    hitAt5: mean(hits),
    mrrAt5: mean(mrrs),
    falseRefusals: refusals,
  };
  console.log(
    `\n=== Follow-ups (${summary.n} pairs): Hit@5=${pct(summary.hitAt5)} MRR@5=${pct(summary.mrrAt5)} refusals=${refusals}/${summary.n} ===`,
  );
  return summary;
}

const JUDGE_SYSTEM = `You are a strict evaluator for a tabletop game rules assistant called the Rules Goblin.
Given a QUESTION, the retrieved PASSAGES, and the Goblin's ANSWER, grade three dimensions using 0, 0.5, or 1:
1. faithfulness: 1 = every factual rule claim is supported by the passages; 0.5 = mostly supported with minor slip/extra detail; 0 = unsupported/hallucinated rule claim or falsely refused when passages clearly answer it.
2. voice: 1 = direct, authoritative, lightly possessive-goblin voice without burying the ruling (at most 1 short flavour line, no hedging like "I think"/"it seems"); 0.5 = plain/bland assistant voice OR slightly over-long RP; 0 = breaks character badly, apologetic/hedgy, or unreadable RP clutter.
3. conciseness: 1 = crisp, short sentences, answers the question cleanly with no filler/padding; 0.5 = slightly wordy; 0 = bloated/rambling.

Reply with ONE JSON object ONLY: {"faithfulness":1,"voice":1,"conciseness":1,"reason":"<one short sentence>"}`;

function parseScoreVal(v: unknown): number | null {
  if (typeof v === "number" && v >= 0 && v <= 1) return v;
  return null;
}

async function judgeAnswer(
  judgeModel: string,
  query: string,
  answer: string,
  passages: string[],
  auth: { accountId: string; aiToken: string },
): Promise<{ faithfulness: number | null; voice: number | null; conciseness: number | null }> {
  if (!answer.trim()) return { faithfulness: null, voice: null, conciseness: null };
  const numbered = passages.map((p, i) => `[${i + 1}] ${p}`).join("\n\n");
  const spec = findEvalModelSpec(judgeModel);
  const payload: Record<string, unknown> = {
    messages: [
      { role: "system", content: JUDGE_SYSTEM },
      {
        role: "user",
        content: `QUESTION:\n${query}\n\nPASSAGES:\n${numbered}\n\nANSWER:\n${answer}`,
      },
    ],
    ...(spec?.useMaxCompletionTokens ? { max_completion_tokens: 400 } : { max_tokens: 200 }),
    ...(spec?.reasoningEffort ? { reasoning_effort: spec.reasoningEffort } : {}),
  };
  const json = await workersAiRun<{ result?: unknown }>(judgeModel, payload, auth);
  const text = extractAiText(json.result);
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
      return {
        faithfulness: parseScoreVal(parsed.faithfulness),
        voice: parseScoreVal(parsed.voice),
        conciseness: parseScoreVal(parsed.conciseness),
      };
    } catch {
      /* ignore malformed JSON */
    }
  }
  return { faithfulness: null, voice: null, conciseness: null };
}

async function runGenerationEval(
  rows: GoldRow[],
  baseUrl: string,
  secret: string,
  opts: {
    models: string[];
    reranker: string;
    embedModel?: string;
    judgeOverride?: string;
    concurrency: number;
    limit?: number;
  },
): Promise<Record<string, GenModelSummary>> {
  let auth = await resolveCloudflareAuth();
  const resolved: Array<{ row: GoldRow; gameId: string }> = [];
  for (const row of rows) {
    const gameId = await resolveGameId(row.game, row.edition);
    if (gameId) resolved.push({ row, gameId });
  }
  const work = opts.limit ? resolved.slice(0, opts.limit) : resolved;
  const report: Record<string, GenModelSummary> = {};

  for (const model of opts.models) {
    const spec = findEvalModelSpec(model);
    const label = spec?.label ?? model.replace("@cf/", "");
    const judgeModel = opts.judgeOverride ?? pickCrossFamilyJudge(model);
    console.log(
      `\n→ Evaluating ${label} (judge: ${findEvalModelSpec(judgeModel)?.label ?? judgeModel}) on ${work.length} Qs...`,
    );

    const cv: number[] = [];
    const attr: number[] = [];
    const faith: number[] = [];
    const voice: number[] = [];
    const concise: number[] = [];
    const ov: number[] = [];
    const latencies: number[] = [];
    const samples: Array<{ game: string; query: string; answer: string }> = [];
    let answered = 0;
    let done = 0;

    const outcomes = await mapWithConcurrency(work, opts.concurrency, async (item) => {
      const res = await postEval<{
        model: string;
        answer: string;
        passages: string[];
        latencyMs?: number;
      }>(baseUrl, secret, "/api/eval/answer", {
        gameId: item.gameId,
        query: item.row.query,
        model,
        reranker: opts.reranker,
        ...(opts.embedModel ? { embedModel: opts.embedModel } : {}),
      });

      let judgeScores = {
        faithfulness: null as number | null,
        voice: null as number | null,
        conciseness: null as number | null,
      };
      if (res.answer.trim()) {
        try {
          judgeScores = await judgeAnswer(
            judgeModel,
            item.row.query,
            res.answer,
            res.passages,
            auth,
          );
        } catch (err) {
          const msg = String(err);
          if (!msg.includes("401") && !msg.includes("Authentication error")) throw err;
          auth = await resolveCloudflareAuth();
          judgeScores = await judgeAnswer(
            judgeModel,
            item.row.query,
            res.answer,
            res.passages,
            auth,
          );
        }
      }
      done++;
      process.stdout.write(`\r  ${label}: ${done}/${work.length}`);
      return { item, res, judgeScores };
    });
    console.log("");

    for (const { item, res, judgeScores } of outcomes) {
      if (res.answer.trim()) {
        answered++;
        const markers = parseCitationMarkers(res.answer);
        cv.push(citationValidity(markers, res.passages.length));
        ov.push(tokenOverlap(res.answer, res.passages.join(" ")));
        if (item.row.expectedTextIncludes?.length) {
          const citedPassages = markers
            .map((n) => res.passages[n - 1])
            .filter((p): p is string => typeof p === "string");
          attr.push(citationAttributionPrecision(citedPassages, item.row.expectedTextIncludes));
        }
        if (judgeScores.faithfulness !== null) faith.push(judgeScores.faithfulness);
        if (judgeScores.voice !== null) voice.push(judgeScores.voice);
        if (judgeScores.conciseness !== null) concise.push(judgeScores.conciseness);
        if (typeof res.latencyMs === "number" && res.latencyMs > 0) latencies.push(res.latencyMs);
        if (samples.length < 5) {
          samples.push({ game: item.row.game, query: item.row.query, answer: res.answer });
        }
      }
    }

    report[model] = {
      model,
      label,
      answered,
      total: work.length,
      citationValidity: mean(cv),
      citationAttribution: mean(attr),
      faithfulness: mean(faith),
      voice: mean(voice),
      conciseness: mean(concise),
      tokenOverlap: mean(ov),
      p50Ms: percentile(latencies, 50),
      p95Ms: percentile(latencies, 95),
      judge: judgeModel,
      samples,
    };
  }

  console.log("\n=== Generation bake-off (cross-family judged) ===");
  console.table(
    Object.values(report).map((s) => ({
      model: s.label,
      answered: `${s.answered}/${s.total}`,
      validity: pct(s.citationValidity),
      attr: pct(s.citationAttribution),
      faith: pct(s.faithfulness),
      voice: pct(s.voice),
      concise: pct(s.conciseness),
      p50: fmtMs(s.p50Ms),
      p95: fmtMs(s.p95Ms),
    })),
  );
  return report;
}

function printCompare(curr: EvalReport, prev: EvalReport): void {
  if (curr.retrieval && prev.retrieval) {
    console.log(`\n=== Delta vs ${prev.goldPath} (${prev.reranker}) ===`);
    console.table([
      {
        metric: "Hit-Rate@5",
        prev: pct(prev.retrieval.hybrid.hitAt5),
        curr: `${pct(curr.retrieval.hybrid.hitAt5)}${fmtDelta(curr.retrieval.hybrid.hitAt5, prev.retrieval.hybrid.hitAt5, "pct")}`,
      },
      {
        metric: "MRR@5",
        prev: pct(prev.retrieval.hybrid.mrrAt5),
        curr: `${pct(curr.retrieval.hybrid.mrrAt5)}${fmtDelta(curr.retrieval.hybrid.mrrAt5, prev.retrieval.hybrid.mrrAt5, "pct")}`,
      },
      {
        metric: "nDCG@5",
        prev: pct(prev.retrieval.hybrid.ndcgAt5),
        curr: `${pct(curr.retrieval.hybrid.ndcgAt5)}${fmtDelta(curr.retrieval.hybrid.ndcgAt5, prev.retrieval.hybrid.ndcgAt5, "pct")}`,
      },
      {
        metric: "Recall@20",
        prev: pct(prev.retrieval.hybrid.recallAt20),
        curr: `${pct(curr.retrieval.hybrid.recallAt20)}${fmtDelta(curr.retrieval.hybrid.recallAt20, prev.retrieval.hybrid.recallAt20, "pct")}`,
      },
      {
        metric: "p50 latency",
        prev: fmtMs(prev.retrieval.hybrid.p50Ms),
        curr: `${fmtMs(curr.retrieval.hybrid.p50Ms)}${fmtDelta(curr.retrieval.hybrid.p50Ms ?? Number.NaN, prev.retrieval.hybrid.p50Ms, "ms")}`,
      },
    ]);
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      gold: { type: "string" },
      followups: { type: "string" },
      "base-url": { type: "string", default: DEFAULT_BASE_URL },
      gen: { type: "boolean", default: false },
      "skip-retrieval": { type: "boolean", default: false },
      "skip-dense": { type: "boolean", default: false },
      reranker: { type: "string", default: "bge" },
      "embed-model": { type: "string" },
      models: { type: "string" },
      judge: { type: "string" },
      concurrency: { type: "string", default: "4" },
      limit: { type: "string" },
      out: { type: "string" },
      compare: { type: "string" },
    },
  });

  const baseUrl = (values["base-url"] ?? DEFAULT_BASE_URL).replace(/\/$/, "");
  const secret = requireEnv("EVAL_SECRET");
  const reranker = values.reranker ?? "bge";
  if (!(VALID_RERANKER_MODES as readonly string[]).includes(reranker)) {
    fail(`invalid --reranker "${reranker}" (valid: ${VALID_RERANKER_MODES.join(", ")})`);
  }
  const embedModel = values["embed-model"]?.trim();
  if (embedModel && !(ALL_EMBEDDING_MODELS as readonly string[]).includes(embedModel)) {
    fail(`invalid --embed-model "${embedModel}" (valid: ${ALL_EMBEDDING_MODELS.join(", ")})`);
  }
  const concurrency = Math.max(1, Number(values.concurrency) || 4);
  const limit = values.limit ? Math.max(1, Number(values.limit)) : undefined;

  const report: EvalReport = {
    timestamp: new Date().toISOString(),
    baseUrl,
    goldPath: values.gold ?? values.followups ?? "",
    reranker,
    embedModel,
  };

  if (values.gold) {
    const rows = JSON.parse(await readFile(values.gold, "utf8")) as GoldRow[];
    if (!Array.isArray(rows) || rows.length === 0)
      fail(`${values.gold} is not a non-empty JSON array`);
    const uncurated = rows.filter((r) => r._needsReview === true);
    if (uncurated.length > 0) {
      fail(`${uncurated.length} gold row(s) still flagged _needsReview — curate before eval`);
    }
    console.log(
      `Eval target: ${baseUrl} | gold: ${values.gold} (${rows.length} rows) | reranker=${reranker}`,
    );
    if (!values["skip-retrieval"]) {
      report.retrieval = await runRetrievalEval(rows, baseUrl, secret, {
        reranker,
        embedModel,
        concurrency,
        skipDense: values["skip-dense"],
      });
    }
    if (values.gen) {
      const models = values.models
        ? values.models
            .split(",")
            .map((m) => m.trim())
            .filter(Boolean)
        : [...GEN_EVAL_MODELS];
      report.generation = await runGenerationEval(rows, baseUrl, secret, {
        models,
        reranker,
        embedModel,
        judgeOverride: values.judge,
        concurrency,
        limit,
      });
    }
  } else if (!values.followups) {
    fail("--gold <path> or --followups <path> is required");
  }

  if (values.followups) {
    const frows = JSON.parse(await readFile(values.followups, "utf8")) as GoldRow[];
    report.followups = await runFollowupEval(frows, baseUrl, secret, {
      reranker,
      embedModel,
      concurrency,
    });
  }

  if (values.compare) {
    const prev = JSON.parse(await readFile(values.compare, "utf8")) as EvalReport;
    printCompare(report, prev);
  }

  if (values.out) {
    await mkdir(dirname(values.out), { recursive: true });
    await writeFile(values.out, JSON.stringify(report, null, 2));
    console.log(`\nSaved report → ${values.out}`);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? (error.stack ?? error.message) : error);
  process.exit(1);
});
