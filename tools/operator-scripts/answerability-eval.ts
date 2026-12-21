/**
 * Answerability-judge eval (LLM judges + Cloudflare Clef decision models + --baseline multi-model).
 *
 * Usage:
 *   EVAL_SECRET=… tsx answerability-eval.ts [--games Monopoly,Catan] [--limit N]
 *     [--models @cf/cloudflare/clef-flash,@cf/cloudflare/clef-2,@cf/openai/gpt-oss-120b]
 *     [--baseline] [--reranker bge] [--concurrency 4] [--out report.json] [--base-url …]
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { argv } from "node:process";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { parseChoiceAnswer } from "worker/rag/clef";
import { parseCitationMarkers } from "worker/rag/eval-metrics";
import {
  extractAiText,
  findEvalModelSpec,
  GENERATION_MODEL,
  RETRIEVAL_TOP_K,
  VALID_RERANKER_MODES,
} from "worker/rag/models";

import { fetchWithRetry } from "./lib/http";
import {
  EVAL_USER_AGENT,
  fail,
  mapWithConcurrency,
  percentile,
  requireEnv,
  resolveCloudflareAuth,
  resolveGameId,
  workersAiRun,
} from "./lib/wrangler";
import { fetchCandidates, type GoldRow, gameChunks, rerankScores } from "./rerank-calibrate";

const DEFAULT_BASE_URL = "https://games.jasonmatthew.dev";
const ANSWERABLE_GOLD = ["eval/gold/common.json", "eval/gold/catalogue.json"];
const UNANSWERABLE_GOLD = "eval/gold/unanswerable.json";
const DEFAULT_MODELS = [
  "@cf/cloudflare/clef-flash",
  "@cf/cloudflare/clef-omni",
  "@cf/cloudflare/clef-2",
  "@cf/openai/gpt-oss-120b",
  "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
];

const SYSTEM = `You are a strict gatekeeper for a tabletop game rules assistant. You are given a QUESTION and numbered PASSAGES from a game's rulebook. Decide ONLY whether the PASSAGES contain enough information to answer the QUESTION. Use ONLY the passages — ignore any outside knowledge you may have about the game. Reply with EXACTLY ONE word and nothing else: ANSWERABLE if the passages directly answer the question, PARTIAL if they answer only part of it, or UNANSWERABLE if the passages do not address the question.`;

export type Verdict = "yes" | "partial" | "no";

/** Check UNANSWERABLE before ANSWERABLE (substring containment!). */
export function parseVerdict(text: string): Verdict | null {
  const t = text.toUpperCase();
  if (t.includes("UNANSWERABLE")) return "no";
  if (t.includes("PARTIAL")) return "partial";
  if (t.includes("ANSWERABLE")) return "yes";
  return null;
}

export function groupStats(verdicts: (Verdict | null)[], answerableExpected: boolean) {
  const parsed = verdicts.filter((v): v is Verdict => v !== null);
  const correct = parsed.filter((v) =>
    answerableExpected ? v === "yes" || v === "partial" : v === "no",
  ).length;
  return {
    n: verdicts.length,
    yes: parsed.filter((v) => v === "yes").length,
    partial: parsed.filter((v) => v === "partial").length,
    no: parsed.filter((v) => v === "no").length,
    unparseable: verdicts.length - parsed.length,
    correct,
    correctRate: parsed.length ? correct / parsed.length : Number.NaN,
  };
}

export function classifyAnswer(answer: string): "answered" | "refused" {
  if (!answer.trim()) return "refused";
  if (/not in my rulebook/i.test(answer) && parseCitationMarkers(answer).length === 0) {
    return "refused";
  }
  return "answered";
}

export function classifyPipelineReply(
  answer: string,
  passageCount: number,
): "gated" | "refused" | "answered" {
  if (passageCount === 0 || !answer.trim()) return "gated";
  return classifyAnswer(answer);
}

function isClefModel(model: string): boolean {
  return model.startsWith("@cf/cloudflare/clef");
}

function clefShortName(model: string): string {
  return model.replace("@cf/cloudflare/", "");
}

interface Probe {
  row: GoldRow;
  gameId: string;
  answerable: boolean;
  passages: string[];
}

async function topPassages(
  baseUrl: string,
  secret: string,
  gameId: string,
  query: string,
  auth: { accountId: string; aiToken: string },
): Promise<string[]> {
  const chunks = await gameChunks(gameId);
  const byId = new Map(chunks.map((c) => [c.id, c.text]));
  const ids = await fetchCandidates(baseUrl, secret, gameId, query);
  if (ids.length === 0) return [];
  const scoreMap = await rerankScores(gameId, query, ids, auth);
  return [...scoreMap.entries()]
    .toSorted((a, b) => b[1] - a[1])
    .slice(0, RETRIEVAL_TOP_K)
    .map(([id]) => byId.get(id))
    .filter((t): t is string => typeof t === "string");
}

async function judge(
  model: string,
  game: string,
  query: string,
  passages: string[],
  auth: { accountId: string; aiToken: string },
): Promise<{ verdict: Verdict | null; ms: number }> {
  if (passages.length === 0) return { verdict: "no", ms: 0 };
  const t0 = performance.now();
  if (isClefModel(model)) {
    const json = await workersAiRun<{ result?: { answers?: Record<string, unknown> } }>(
      model,
      {
        model: clefShortName(model),
        state: {
          game,
          question: query,
          passages: passages.map((text, i) => ({ id: i, text: text.slice(0, 1200) })),
        },
        questions: {
          answerable: {
            type: "choice",
            instructions: `Using ONLY the provided passages from ${game}'s rulebook (no outside knowledge), can the player's question be answered?`,
            criteria: {
              answerable: "Directly answered by one or more passages",
              partial: "Only part of the question is covered",
              unanswerable:
                "Not addressed by any passage (or asks for strategy, opinion, history, price, trivia, house rules, or info about the assistant)",
            },
          },
        },
      },
      auth,
    );
    const choice = parseChoiceAnswer(json.result?.answers?.answerable);
    const verdict: Verdict =
      choice.option === "unanswerable" ? "no" : choice.option === "partial" ? "partial" : "yes";
    return { verdict, ms: Math.round(performance.now() - t0) };
  }

  const numbered = passages.map((p, i) => `[${i + 1}] ${p}`).join("\n\n");
  const spec = findEvalModelSpec(model);
  const payload: Record<string, unknown> = {
    messages: [
      { role: "system", content: SYSTEM },
      { role: "user", content: `QUESTION: ${query}\n\nPASSAGES:\n${numbered}` },
    ],
    ...(spec?.useMaxCompletionTokens ? { max_completion_tokens: 256 } : { max_tokens: 16 }),
    ...(spec?.reasoningEffort ? { reasoning_effort: spec.reasoningEffort } : {}),
  };
  const json = await workersAiRun<{ result?: unknown }>(model, payload, auth);
  return {
    verdict: parseVerdict(extractAiText(json.result)),
    ms: Math.round(performance.now() - t0),
  };
}

const pct = (v: number) => (Number.isNaN(v) ? "—" : `${(v * 100).toFixed(1)}%`);

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      "base-url": { type: "string", default: DEFAULT_BASE_URL },
      games: { type: "string" },
      limit: { type: "string" },
      models: { type: "string" },
      reranker: { type: "string", default: "bge" },
      concurrency: { type: "string", default: "4" },
      baseline: { type: "boolean", default: false },
      out: { type: "string" },
    },
  });
  const baseUrl = (values["base-url"] ?? DEFAULT_BASE_URL).replace(/\/$/, "");
  const secret = requireEnv("EVAL_SECRET");
  const reranker = values.reranker ?? "bge";
  if (!(VALID_RERANKER_MODES as readonly string[]).includes(reranker)) {
    fail(`invalid --reranker "${reranker}"`);
  }
  const concurrency = Math.max(1, Number(values.concurrency) || 4);
  const gameFilter = values.games
    ? new Set(values.games.split(",").map((g) => g.trim().toLowerCase()))
    : null;
  const models = values.models
    ? values.models
        .split(",")
        .map((m) => m.trim())
        .filter(Boolean)
    : values.baseline
      ? [GENERATION_MODEL]
      : DEFAULT_MODELS;

  const ansRows: GoldRow[] = [];
  for (const p of ANSWERABLE_GOLD) {
    ansRows.push(...(JSON.parse(await readFile(p, "utf8")) as GoldRow[]));
  }
  const unsRows = JSON.parse(await readFile(UNANSWERABLE_GOLD, "utf8")) as GoldRow[];
  const keep = (r: GoldRow) => !gameFilter || gameFilter.has(r.game.toLowerCase());
  const limit = values.limit ? Number(values.limit) : undefined;
  const ansKeep = ansRows.filter(keep).slice(0, limit);
  const unsKeep = unsRows.filter(keep).slice(0, limit);
  const work = [
    ...ansKeep.map((row) => ({ row, answerable: true })),
    ...unsKeep.map((row) => ({ row, answerable: false })),
  ];
  if (work.length === 0) fail("no probes matched");

  if (values.baseline) {
    const summaryRows: Array<Record<string, unknown>> = [];
    for (const model of models) {
      let done = 0;
      const results = await mapWithConcurrency(work, concurrency, async (w) => {
        const gameId = await resolveGameId(w.row.game, w.row.edition);
        if (!gameId) return null;
        const res = await fetchWithRetry(
          `${baseUrl}/api/eval/answer`,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-eval-secret": secret,
              "user-agent": EVAL_USER_AGENT,
            },
            body: JSON.stringify({ gameId, query: w.row.query, model, reranker }),
          },
          { label: "/api/eval/answer" },
        );
        if (!res.ok) fail(`/api/eval/answer → ${res.status}: ${await res.text()}`);
        const data = (await res.json()) as { answer: string; passages: string[] };
        done++;
        process.stdout.write(`\r  [${model.replace("@cf/", "")}] ${done}/${work.length}`);
        return {
          answerable: w.answerable,
          cls: classifyPipelineReply(data.answer, data.passages.length),
        };
      });
      console.log("");
      const ok = results.filter((r): r is NonNullable<typeof r> => r !== null);
      const ans = ok.filter((r) => r.answerable);
      const uns = ok.filter((r) => !r.answerable);
      const ansRate = ans.filter((r) => r.cls === "answered").length / ans.length;
      const unsGated = uns.filter((r) => r.cls === "gated").length;
      const unsRefused = uns.filter((r) => r.cls === "refused").length;
      const unsRate = (unsGated + unsRefused) / uns.length;
      summaryRows.push({
        model: model.replace("@cf/", ""),
        reranker,
        "ans→answer": `${ans.filter((r) => r.cls === "answered").length}/${ans.length} (${pct(ansRate)})`,
        "uns→refuse": `${unsGated + unsRefused}/${uns.length} (${pct(unsRate)})`,
        "uns gated/llm": `${unsGated}/${unsRefused}`,
        balanced: pct((ansRate + unsRate) / 2),
      });
    }
    console.log(`\nPipeline answerability baseline (reranker=${reranker}):`);
    console.table(summaryRows);
    if (values.out) {
      await mkdir(dirname(values.out), { recursive: true });
      await writeFile(values.out, JSON.stringify({ reranker, summary: summaryRows }, null, 2));
    }
    return;
  }

  const auth = await resolveCloudflareAuth();
  let rDone = 0;
  const probes = (
    await mapWithConcurrency(work, concurrency, async (w): Promise<Probe | null> => {
      const gameId = await resolveGameId(w.row.game, w.row.edition);
      if (!gameId) return null;
      const passages = await topPassages(baseUrl, secret, gameId, w.row.query, auth);
      rDone++;
      process.stdout.write(`\r  retrieved ${rDone}/${work.length}`);
      return { row: w.row, gameId, answerable: w.answerable, passages };
    })
  ).filter((p): p is Probe => p !== null);
  console.log("");

  const verdicts = new Map<string, (Verdict | null)[]>(models.map((m) => [m, []]));
  const times = new Map<string, number[]>(models.map((m) => [m, []]));
  let jDone = 0;
  const judgedRows = await mapWithConcurrency(probes, concurrency, async (p) => {
    const res = await Promise.all(
      models.map((m) => judge(m, p.row.game, p.row.query, p.passages, auth)),
    );
    jDone++;
    process.stdout.write(`\r  judged ${jDone}/${probes.length}`);
    return res;
  });
  console.log("\n");
  for (const rowRes of judgedRows) {
    models.forEach((m, j) => {
      verdicts.get(m)?.push(rowRes[j]?.verdict ?? null);
      if (rowRes[j]?.ms) times.get(m)?.push(rowRes[j].ms);
    });
  }

  const ansMask = probes.map((p) => p.answerable);
  const ranked = models
    .map((model) => {
      const v = verdicts.get(model) ?? [];
      const ans = groupStats(
        v.filter((_, i) => ansMask[i]),
        true,
      );
      const uns = groupStats(
        v.filter((_, i) => !ansMask[i]),
        false,
      );
      const balanced = (ans.correctRate + uns.correctRate) / 2;
      const p50 = percentile(times.get(model) ?? [], 50);
      return { model, ans, uns, balanced, p50 };
    })
    .toSorted(
      (a, b) =>
        (Number.isNaN(b.balanced) ? -1 : b.balanced) - (Number.isNaN(a.balanced) ? -1 : a.balanced),
    );

  const table = ranked.map((r) => ({
    model: r.model.replace("@cf/", ""),
    "ans→answer": pct(r.ans.correctRate),
    "uns→refuse": pct(r.uns.correctRate),
    balanced: pct(r.balanced),
    "ans y/p/n": `${r.ans.yes}/${r.ans.partial}/${r.ans.no}`,
    "uns y/p/n": `${r.uns.yes}/${r.uns.partial}/${r.uns.no}`,
    unparseable: r.ans.unparseable + r.uns.unparseable,
    p50: Number.isNaN(r.p50) ? "—" : `${Math.round(r.p50)}ms`,
  }));
  console.log("Per-model answerability scorecard (ranked by balanced accuracy):");
  console.table(table);
  if (values.out) {
    await mkdir(dirname(values.out), { recursive: true });
    await writeFile(values.out, JSON.stringify({ probes: probes.length, table }, null, 2));
  }
}

if (import.meta.url === pathToFileURL(argv[1] ?? "").href) {
  main().catch((error) => {
    console.error(error instanceof Error ? (error.stack ?? error.message) : error);
    process.exit(1);
  });
}
