# 0009 — HyPE question embeddings to cut false refusals (agentic retrieval rejected)

**Status:** Accepted (D2/D3 approved by Jason, 2026-07-03)   **Date:** 2026-07-03

> Naming: this repo numbers ADRs (0001–0008); the `adr` skill's dated-slug default is
> deliberately not used.

## Context

After the rerank-floor recalibration (ADR-adjacent research, PR #14), the live pipeline answers
93.1% of answerable questions; the residual false refusals cluster on **meta-questions**
("how many players?", "how long does a game take?") and **phrasing mismatch** between
conversational questions and rulebook prose
(`docs/research/2026-06-27-rerank-abstention-calibration.md` §5, §9.1). The same research proved
no reranker/cosine score threshold can separate answerable from unanswerable — score
distributions overlap end to end — so further floor tuning is exhausted
(`apps/worker/src/server/rag/models.ts:55-78`).

Retrieval today is one up-front pass per message: bge-m3 embed → Vectorize top-20 (game_id
filter) ∥ FTS5 BM25 → RRF(k=15) → D1 hydrate → bge-reranker-base → floor 0.01 → top-5 into the
system prompt (`apps/worker/src/server/rag/retrieve.ts:67-198`). Vector id = chunk id (ADR 0004).
The corpus is 1,054 chunks across 9 games, avg ~540 chars/chunk (live D1 count, 2026-07-03).

Two options were researched (2026-07-03, three-agent fan-out: repo map, Workers AI catalog,
agentic-RAG literature):

- **Agentic tool-calling retrieval** (the model drives `search_rulebook` calls): rejected — see
  Decision 1.
- **HyPE (hypothetical prompt embeddings)**: at ingest, generate the questions each chunk
  answers and index *those*; user queries then match in question-space, directly attacking the
  vocabulary gap. Meta-questions are a closed class (players, playtime, age, components, win
  condition), so generation can be steered to always cover them. Question-space indexing is
  supported by FAQ-RAG (github.com/Pro-GenAI/FAQ-RAG, retrieved 2026-07-03) and an enterprise
  chunk-metadata study ranking "questions this chunk answers" among the highest-value generated
  metadata (arXiv 2512.05411, IEEE CAI 2026).

## Decisions

**D1 — HyPE, not an agentic retrieval loop (architecture-shaping).**
Options: (a) full agentic loop, (b) bounded "search again before refusing" tool,
(c) ingest-time HyPE questions. **Chosen: (c).** Evidence against (a): agents measured *worse*
at answer/abstain scope decisions (64.6 vs 87.9 F1) at 2.7–3.9× token cost (Ferrazzi et al.,
"Is Agentic RAG worth it?", ACL 2026 Industry); iterative ≈ one-shot on bounded corpora
(arXiv 2509.04820, 2025; arXiv 2603.08877, 2026); open-model tool-calling unreliability
(unfired calls, verbatim queries, loops — github.com/ai-dynamo/dynamo#8732 et al.); and any
LLM-driven scope decision destroys the free no-generation-call refusal path
(`docs/research/2026-06-14-rag-architecture-review.md`, `agent.ts:176-178`). (b) remains a
possible future layer on top of HyPE; it is out of scope here.

**D2 — Question vectors use id suffixing: `${chunkId}#q${i}` (data-model, approved 2026-07-03).**
Same `{game_id, document_id}` metadata as the parent. Retrieval strips `#q*` and dedupes to the
parent chunk id before RRF. Rejected alternative: parent pointer in metadata +
`returnMetadata: "indexed"` — requires a new Vectorize metadata index, which is owned by the
central infra repo (ADR 0003) and adds cross-repo coupling for zero functional gain. Chunk ids
are UUIDs, so `#` is collision-free. Reversal = re-ingest (hours, single-digit dollars).

**D3 — Generated questions stored in D1 `chunks.hype_questions` (JSON array, nullable), migration 0008 (schema, approved 2026-07-03).**
Rejected alternative: vectors-only (no migration) — leaves generated questions uninspectable
(Vectorize cannot list by prefix), blocks the D8 rerank mitigation and any future FTS leg, and
forces blind fixed-range deletes on re-ingest. The FTS5 mirror indexes only
`context_blurb‖heading_path‖text` via triggers (migrations 0004/0007), so a new column does
**not** leak into BM25.

**D4 — Generation: Kimi k2.7 via the existing Moonshot client, 10 questions/chunk** *(was 5;
raised after the 2026-07-03 shadow A/B — see the runbook's Results section — with question
quality spot-checked at the tail)*. Mirrors `contextualBlurbs()` (`tools/operator-scripts/ingest.ts:173-203`):
document in a byte-identical system message (Moonshot prefix cache), `fetchWithRetry` backoff,
one call per chunk, JSON-array output. Prompt steers coverage of the closed meta-question class
when the chunk states it. Cost: ~$2–5 one-time full corpus (Moonshot list prices unverified;
Workers AI `kimi-k2.7-code` fallback ≈ $1.50–2.50 at verified $0.95/$4.00 per M,
developers.cloudflare.com/workers-ai, retrieved 2026-07-03).

**D5 — Dense over-fetch rises to 60; the fused window stays 20** *(was 30 for N=5; scaled with
D4's N=10 — the A/B showed the higher over-fetch helps the baseline arm too, +5.6pp Hit-Rate@5
with no question vectors at all)*. Question vectors multiply the game's vector count ~11×, so a
small `topK` fills with duplicates that dedupe to fewer unique chunks. `DENSE_OVERFETCH_N` (60)
feeds the Vectorize `topK`; post-dedupe fusion still slices to `RETRIEVAL_FETCH_N = 20`, keeping
the reranker window and eval Recall@20 comparable.
Dedupe keeps the best (earliest) dense rank per parent and the max cosine for Citation display.

**D6 — Shadow-game A/B before any corpus rollout** *(process)*. Re-ingest one refusal-prone game
(default: Catan) under a distinct shadow name with `--hype`; duplicate its gold rows against the
shadow name; run `pnpm eval` retrieval mode against a **local dev server** (`--base-url`) — AI,
Vectorize, and D1 bindings are all `remote: true` (`apps/worker/wrangler.jsonc:25-52`), so no
deploy is needed. Full-corpus re-ingest is a separate operator action gated on the A/B result.

**D7 — v1 is dense-leg only** *(assuming this)*. Adding questions to the BM25/FTS leg is
deferred: it would need another FTS rebuild migration and would confound the A/B's attribution
of the effect.

**D8 — Rerank re-bury risk is accepted and instrumented, not pre-fixed.** The reranker scores
`(query, chunk.text)` (`retrieve.ts:183-189`), so a question-matched chunk can still rank below
top-5 on the same vocabulary gap. If the A/B shows rescued chunks stalling at rank 6+, the
mitigation is including the blurb/matched question in the rerank context — possible because of
D3. Not built in v1.

**D8 UPDATE (2026-07-04, post-rollout): the risk bit harder than accepted — mitigation now
built.** The v1 text assumed the permissive 0.01 floor meant a re-buried chunk "won't be
*gated*"; measured wrong in production. Monopoly "Do I need all properties before buying a
house?": the Houses chunk was the RRF-consensus #1 candidate, yet the reranker scored its
prose 0.0036 against that phrasing — below the floor, so ALL candidates were gated and the
canned refusal fired with no LLM call. The D3-enabled mitigation is implemented: the rerank
context is now the chunk's HyPE questions + prose (`rerankContext()` in `retrieve.ts`);
grounding/Citations still carry prose only. Same failing pair scores 0.92; the question now
answers. Regression (120 gold Qs, local vs the prose-only deploy): catalogue MRR@5 80.4%→84.6%,
common Hit-Rate@5 68.3%→90.0%, Catan-FAQ Hit-Rate@5 72.2%→83.3%, Recall@20 unchanged everywhere
(pure reranking gain), false-refusals 0/120, and the 12Q unanswerable set passes the gate at an
identical 10/12 before/after — no OOS loosening. This also explains most of the rollout-day
"Catan-18 dip" vs the shadow A/B (72.2 vs 88.9): re-burying, not Vectorize indexing lag.

## Success criteria

1. **[oracle]** `pnpm check` passes on the branch.
2. **[oracle]** `pnpm test` passes, including new unit tests: (a) `retrieveCandidates` dedupes
   `#q`-suffixed ids to parent chunk ids preserving best rank and max cosine; (b) plain-id
   results are unchanged (regression); (c) re-ingest vector deletion expands old chunk ids ×
   the `#q` suffixes at the current `HYPE_QUESTIONS_PER_CHUNK`.
3. **[oracle]** Ingest unit test: the question-generation pass parses model output defensively
   (malformed JSON → retry via existing backoff, then fail loudly), and D1 rows carry
   `hype_questions`.
4. **[checker]** Shadow A/B runbook is complete and executable as written: exact ingest/eval
   commands, the shadow gold file, and pass thresholds (shadow hybrid false-refusal rate <
   baseline; Hit-Rate@5 and Recall@20 ≥ baseline). Execution itself is operator-run
   (needs `EVAL_SECRET`, `MOONSHOT_API_KEY`, wrangler login) and ratifies rollout — it is not a
   loop gate.
5. **[checker]** No change to the free refusal path: out-of-scope queries still return the
   canned reply with zero generation calls (`agent.ts:176-178` untouched).

## Consequences

- **Hard-to-reverse bet:** the `#q` id convention lives in the shared Vectorize index; every
  future tool touching vector ids must strip it. Reversal requires full re-ingest.
- +~5,270 vectors (~5.4M stored dims ≈ $0.003/month); one-time generation single-digit dollars;
  **zero added query-time cost or latency** — the structural advantage over HyDE/agentic, which
  pay per query forever.
- Re-ingesting a document now deletes/creates ~6× vectors (batched 100/call → ~6× delete calls).
- Question quality varies per Kimi run; idempotent re-ingest regenerates them wholesale.
- `HYPE_QUESTIONS_PER_CHUNK` (10) is a **ratchet: raise freely, never lower** below a value any
  document was ingested with — re-ingest deletes expand suffixes from the *current* constant, so
  lowering it would orphan the higher-numbered `#q` vectors (raising over-deletes harmlessly).
  If raised materially, scale `DENSE_OVERFETCH_N` with it (60 ≈ ~11× at N=10); N=20 would push
  the ideal over-fetch past Vectorize's topK ceiling and exceed what ~135-token chunks can
  distinctly answer.
- The agentic option is documented as rejected **with evidence** so it is not re-litigated
  (pattern: PR #12 was refuted by measurement and closed).

## Grounding sources

- **Mode:** inline + this session's three-subagent research fan-out (repo map / Workers AI
  catalog / agentic-RAG literature), 2026-07-03.
- **Code read:** `tools/operator-scripts/ingest.ts:57-203,287-319`;
  `apps/worker/src/server/rag/retrieve.ts:67-198`; `apps/worker/src/server/rag/models.ts:55-98`;
  `apps/worker/src/server/agent.ts:126-228`; `apps/worker/wrangler.jsonc:25-52`;
  `apps/worker/migrations/0001–0007`; `tools/operator-scripts/eval.ts:30-59`;
  `tools/operator-scripts/eval/gold/catalogue.json`; `apps/worker/src/shared/types.ts:68-75`;
  live D1 chunk count (2026-07-03).
- **Internal research:** `docs/research/2026-06-27-rerank-abstention-calibration.md`;
  `docs/research/2026-06-14-rag-architecture-review.md`.
- **External (dated):** Ferrazzi et al., ACL 2026 Industry (aclanthology.org/2026.acl-industry.5);
  "Sufficient Context", ICLR 2025 (arXiv 2411.06037); "Fishing for Answers" (arXiv 2509.04820,
  2025); Budget-Constrained Agentic Search (arXiv 2603.08877, 2026); Anthropic Contextual
  Retrieval (anthropic.com/engineering, 2024); FAQ-RAG (github.com/Pro-GenAI/FAQ-RAG, retrieved
  2026-07-03); arXiv 2512.05411 (IEEE CAI 2026); Workers AI models/pricing + Vectorize pricing
  (developers.cloudflare.com, retrieved 2026-07-03). Moonshot k2.7 list pricing: **unverified**,
  ballpark only.

## Decomposition

### Task 1: Question-vector dedupe in retrieval
Strip `#q*` suffixes and dedupe to parent chunk ids in `retrieveCandidates` before RRF (best
rank, max cosine); add the dense `topK: 30` constant in `models.ts`. Unit tests per criteria
2a/2b. Files: `apps/worker/src/server/rag/retrieve.ts`, `models.ts`, worker tests. Tier: sonnet.

### Task 2: Migration 0008 — `chunks.hype_questions`
Nullable TEXT (JSON array) column + Drizzle schema update; verify FTS triggers untouched.
Files: `apps/worker/migrations/0008_chunks_hype_questions.sql`,
`apps/worker/src/server/db/schema.ts`. Tier: haiku. Deps: none.

### Task 3: `--hype` ingest pass
`hypeQuestions()` mirroring `contextualBlurbs()` (Moonshot client, 5 Qs/chunk, meta-question
steering, defensive JSON parse); embed questions; upsert `${chunkId}#q${i}` vectors; write
`hype_questions` to D1; expand re-ingest deletes across suffixes. Unit tests per criteria 2c/3.
Files: `tools/operator-scripts/ingest.ts`. Tier: sonnet. Deps: 1, 2.

### Task 4: Shadow A/B gold set + runbook
`eval/gold/hype-shadow.json` (Catan rows duplicated against the shadow game name) + a runbook
doc with exact shadow-ingest/eval commands, local-dev `--base-url` flow, pass thresholds, and
cleanup (delete shadow game + vectors). Files: `tools/operator-scripts/eval/gold/`,
`docs/research/` runbook. Tier: sonnet. Deps: 3.

### Task 5: Glossary + cross-references
Add "HyPE question" to `CONTEXT.md` (glossary-only); update the `models.ts` retrieval-constant
comments and ADR index references. Tier: haiku. Deps: 1–4.
