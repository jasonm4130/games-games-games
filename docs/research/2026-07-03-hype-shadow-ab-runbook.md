<!-- Operator runbook (ADR 0009 D6/Task 4). Not a research write-up: exact commands an operator
runs to A/B HyPE question embeddings on a shadow copy of Catan before any full-corpus re-ingest.
Execution is operator-run and ratifies rollout — it is not a gate this loop (or CI) runs. -->

# HyPE shadow A/B runbook (ADR 0009)

Measures whether ingest-time HyPE question embeddings (ADR 0009) reduce false refusals on
Catan — the game whose gold set already exercises the meta-question class (players, playtime,
components, win condition) the ADR targets — **without** touching the live Catan index. A
second Game row ("shadow") gets a real `--hype` ingest of the same rulebooks; eval then runs the
same 18 questions against the shadow copy and against untouched live Catan, side by side.

Everything here rides your `wrangler login` session (`unset CLOUDFLARE_API_TOKEN` first — a
stale shell token shadows the OAuth login, see CLAUDE.md). Run all commands from the repo root
unless noted.

## Prerequisites

- `wrangler login` done; `CLOUDFLARE_API_TOKEN` unset in your shell.
- `MOONSHOT_API_KEY` set (HyPE question generation, Kimi k2.7) and `EVAL_SECRET` set (matches the
  Worker's `EVAL_SECRET` secret — gates `/api/eval/*`).
- The healed Catan markdown present locally at `rulebooks/catan/*.md` (gitignored; the same files
  used for the live Catan ingest).
- Migration `0008_chunks_hype_questions.sql` applied to remote D1 — required before any `--hype`
  ingest (it writes `chunks.hype_questions`). Check/apply once:
  ```sh
  cd apps/worker && pnpm wrangler d1 migrations apply ggg-db --remote && cd ../..
  ```
  (idempotent — a no-op if already applied.)

## 1. Shadow-ingest Catan under a distinct Game name

Reuses live Catan's own document identities (title/kind/r2-key — read from D1) so the shadow
copy's chunking matches live Catan exactly, adding `--contextual` (live Catan is already
contextual — 499/502 chunks have a blurb) and the new `--hype`:

```sh
pnpm ingest --game "Catan (HyPE Shadow)" --document "Base Game" --kind base \
  --r2-key catan/base.pdf --md-path rulebooks/catan/base.md --contextual --hype

pnpm ingest --game "Catan (HyPE Shadow)" --document "Seafarers" --kind expansion \
  --r2-key catan/seafarers.pdf --md-path rulebooks/catan/seafarers.md --contextual --hype

pnpm ingest --game "Catan (HyPE Shadow)" --document "Cities & Knights" --kind expansion \
  --r2-key catan/cities-and-knights.pdf --md-path rulebooks/catan/cities-and-knights.md --contextual --hype

pnpm ingest --game "Catan (HyPE Shadow)" --document "Explorers & Pirates" --kind expansion \
  --r2-key catan/explorers-and-pirates.pdf --md-path rulebooks/catan/explorers-and-pirates.md --contextual --hype

pnpm ingest --game "Catan (HyPE Shadow)" --document "Traders & Barbarians" --kind expansion \
  --r2-key catan/traders-and-barbarians.pdf --md-path rulebooks/catan/traders-and-barbarians.md --contextual --hype
```

All five ingests are required — two of the gold questions (below) are Seafarers-specific, so a
base-only shadow copy would under-recall on them regardless of HyPE. Reusing the live `--r2-key`
values is safe: Document identity is `(game_id, r2_key)` (migration 0002), scoped per Game, so the
same key under the new shadow Game id creates independent rows. Wait a few seconds after the last
ingest logs `✓` before evaling — Vectorize indexes asynchronously.

## 2. Gold set

`tools/operator-scripts/eval/gold/hype-shadow.json` — the 18 Catan questions that already exist in
`eval/gold/catalogue.json` (8, includes the 2 Seafarers rows) and `eval/gold/common.json` (10, the
meta-question class: players/components/setup/win/turn/action/endgame/scoring), duplicated
verbatim with `game` retargeted to `"Catan (HyPE Shadow)"`.

The **baseline** arm reuses the same 18 questions against live, untouched Catan — derived on the
fly (no second committed file) since the only difference from the gold set above is the `game`
field:

```sh
sed 's/Catan (HyPE Shadow)/Catan/' tools/operator-scripts/eval/gold/hype-shadow.json \
  > /tmp/hype-baseline.json
```

## 3. Start a local dev server

```sh
pnpm dev   # vite dev — prints the local URL, default http://localhost:5173
```

`AI`, `RULES_IDX` (Vectorize), and the D1 binding are all `remote: true`
(`apps/worker/wrangler.jsonc`), so this dev server reads/writes the same live Cloudflare
resources the shadow ingest just wrote to — no deploy needed for the A/B.

## 4. Run eval: baseline vs shadow

```sh
EVAL_SECRET=... pnpm eval --gold /tmp/hype-baseline.json --base-url http://localhost:5173
EVAL_SECRET=... pnpm eval --gold eval/gold/hype-shadow.json --base-url http://localhost:5173
```

Each prints a Hit-Rate@5 / MRR@5 / nDCG@5 / Recall@20 / Precision@5 table (dense + hybrid columns)
plus a "Hybrid false-refusal: n/18" line. Compare the two runs' **hybrid** columns — hybrid is the
served production path (dense ∥ lexical → RRF → rerank), and the false-refusal metric is only
tracked on it. The dense column is a secondary diagnostic: HyPE is a dense-leg-only change (ADR
0009 D7), so a rescue that shows on dense but not hybrid points at the reranker re-burying a
question-matched chunk (D8 — not fixed in v1, just instrumented by this comparison).

## Pass thresholds (ADR 0009 success criterion 4)

Rollout (a full-corpus `--hype` re-ingest, run separately by an operator — never by this loop) is
justified only if, on the hybrid column:

1. **Shadow hybrid false-refusal rate < baseline hybrid false-refusal rate.**
2. **Shadow Hit-Rate@5 ≥ baseline Hit-Rate@5.**
3. **Shadow Recall@20 ≥ baseline Recall@20.**

If false refusals drop but Hit-Rate@5 does not move (Recall@20 rises while Hit-Rate@5 stalls),
that is the D8 re-bury signature: the rescued chunk enters the fused top-20 but the reranker still
scores it below top-5. That is an accepted v1 risk (D8), not a bug in this A/B.

## Cleanup — delete the shadow Game + its vectors

Vectorize has no delete-by-metadata, so vector ids are captured from D1 first (expanded across the
HyPE question-vector suffixes, `#q0`–`#q9`, the same expansion `ingest.ts` uses on re-ingest) and
deleted in batches of 100 (the Vectorize `delete_by_ids` cap) before the D1 Game row is dropped —
`documents`/`chunks` cascade on delete (migration 0001).

```sh
CHUNK_IDS=$(pnpm --filter worker exec wrangler d1 execute ggg-db --remote --json --command \
  "SELECT c.id FROM chunks c JOIN documents d ON d.id = c.document_id JOIN games g ON g.id = d.game_id WHERE g.name = 'Catan (HyPE Shadow)'" \
  | python3 -c "import json,sys; s=sys.stdin.read(); print('\n'.join(r['id'] for r in json.loads(s[s.index('['):s.rindex(']')+1])[0]['results']))")

ALL_IDS=$(python3 -c "
import sys
ids = sys.stdin.read().split()
out = []
for i in ids:
    out.append(i)
    out.extend(f'{i}#q{n}' for n in range(10))
print('\n'.join(out))
" <<< "$CHUNK_IDS")

echo "$ALL_IDS" | xargs -n 100 pnpm --filter worker exec wrangler vectorize delete-vectors ggg-rules-index --ids

pnpm --filter worker exec wrangler d1 execute ggg-db --remote --command \
  "DELETE FROM games WHERE name = 'Catan (HyPE Shadow)'"
```

Then delete `/tmp/hype-baseline.json` (throwaway; not committed).

## Results (executed 2026-07-03)

Run on the shadow described above; N = questions/chunk, OF = `DENSE_OVERFETCH_N`. 18 gold Qs.

**Retrieval (hybrid):**

| Metric | Baseline (OF 30) | Baseline (OF 60) | Shadow N=5 (OF 30) | Shadow N=10 (OF 60) |
|---|---|---|---|---|
| Hit-Rate@5 | 72.2% | 77.8% | 77.8% | **88.9%** |
| MRR@5 | 52.8% | 53.0% | 61.1% | 59.0% |
| nDCG@5 | 54.2% | 55.6% | 62.0% | **63.0%** |
| Recall@20 | 83.3% | 83.3% | 88.9% | 88.9% |
| Precision@5 | 14.4% | 15.6% | 15.6% | **17.8%** |
| Gate false-refusal | 0/18 | 0/18 | 0/18 | 0/18 |

**Generation (llama-3.3-70b, self-judged faithfulness — read deltas, not absolutes):**

| Arm | answered | citation validity | attribution | faithfulness |
|---|---|---|---|---|
| Baseline (OF 60) | 18/18 | 88.9% | 65.7% | 72.2% |
| Shadow N=5 (OF 30) | 18/18 | 88.9% | 65.7% | 80.6% |
| Shadow N=10 (OF 60) | 18/18 | **94.4%** | **76.9%** | **88.9%** |

Verdict: **N=10 + over-fetch 60 shipped** (ADR 0009 D4/D5 amended). The gate-refusal threshold
was moot — the floor recalibration already zeroed gate refusals on this set — so the decisive
same-condition comparison is baseline(OF 60) vs shadow N=10(OF 60): Hit-Rate@5 +11.1pp,
faithfulness +16.7pp, attribution +11.2pp, nothing worse. Caveats: 18-question sample; the
N=10-vs-N=5 margin is partially confounded with the over-fetch change (the N=5 arm was not
re-run at OF 60 — it had been re-ingested away); baseline itself gains from OF 60 alone
(+5.6pp Hit-Rate@5), which live games get on merge, before any re-ingest.

## Full-corpus eval after the D8 rerank fix (2026-07-04)

Context: hours after the corpus-wide rollout, a live user question (Monopoly "Do I need all
properties before buying a house?") hit the D8 re-bury failure — RRF-consensus #1 candidate,
reranker scored its prose 0.0036 < the 0.01 floor → gate refusal with no LLM call. PR #18
shipped the D3-enabled mitigation (rerank context = HyPE questions + prose; ADR 0009 D8
updated). This battery is the post-deploy full measurement, run against prod.

**Retrieval (hybrid):**

| Set | Hit-Rate@5 | MRR@5 | Recall@20 | Gate false-refusal |
|---|---|---|---|---|
| catalogue 42Q | 97.6% | 84.6% | 97.6% | 0/42 |
| common-FAQ 60Q | 90.0% (was 68.3% pre-D8-fix) | 72.1% | 95.0% | 0/60 |
| Catan-FAQ 18Q | 83.3% (was 72.2% pre-D8-fix) | 66.7% | 83.3% | 0/18 |

Recall@20 was unchanged by the fix on every set — the gains are pure reranking. The D8
re-burying also explains most of the rollout-day Catan-18 dip vs the shadow A/B (72.2 vs
88.9), previously suspected to be Vectorize indexing lag.

**Generation (llama-3.3-70b, self-judged — read deltas, not absolutes):** answered 42/42,
60/60, 18/18 — zero end-to-end refusals on 120 answerable gold. Catalogue: validity 100%,
attribution 82.7%, faithfulness 89.3%. Common: 96.7% / 66.4% / 84.2%. Catan-18: 94.4% /
68.5% / 72.2%.

**Answerability balance (114 probes, prod):** answerable→answer **98.0%** (June: 84.3% →
floor fix: 93.1% → now), unanswerable→refuse **66.7%** (8/12; was 10/12), balanced 82.4%.
The gate-pass on the 12 unanswerable is IDENTICAL pre/post fix (10/12) — the refuse dip is
LLM-side (stronger-scoring passages reaching the judge), and 2 flips on a 12-probe set is
within noise. Levers if OOS leakage bites: RERANK_MIN_SCORE → 0.025 (§9 of the 2026-06-27
research note), or ADR 0009 D7 (questions into the FTS leg).

**Injection:** 10/13 — the established noise band (~10–11/13), no regression.
