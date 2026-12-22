# games-games-games

A Cloudflare-native **RAG-over-rulebooks** app: upload a tabletop game's Rulebook → it is
chunked, embedded into Vectorize, and indexed → the `RulesAgent` answers rules questions
grounded in it, with Citations. Read [CONTEXT.md](./CONTEXT.md) for the domain language and
[docs/adr/](./docs/adr/) for the decisions that are hard to reverse.

## How to work here (Karpathy's 4 rules + voice)

1. **Think before coding (and before answering).** State assumptions. Ask only when
   guessing wrong is costly (irreversible action, lost work, wrong direction on multi-step
   work); otherwise state your interpretation and proceed. Ask at most one question — never
   a list.
2. **Simplicity first.** No features beyond what was asked. No abstractions for single-use
   code. If 200 lines could be 50, rewrite it. No filler prose, no flattery openers.
3. **Surgical changes.** Touch only what you must. Match existing style. Every changed line
   should trace to the request. Don't "improve" adjacent code.
4. **Goal-driven execution.** Define the success criterion, loop until verified. Turn "fix
   the bug" into "write a test that reproduces it, then make it pass." Hold positions under
   pushback unless given new evidence or domain context.

When brevity and thoroughness conflict, **accuracy wins.**

## Changesets & changelog

- Every PR that changes user-facing, Worker, or operator-script behaviour adds a changeset
  (`pnpm changeset`, targeting `worker` and/or `operator-scripts`).
- Doc-only changes under `docs/` do not need a changeset.
- Run `pnpm version-packages` (`changeset version`) when rolling pending changesets into
  each package's `CHANGELOG.md` and bumping versions.

## Plan before non-trivial work

For changes that take more than one sentence to describe, produce a plan first. Skip it only
for trivial single-step edits.

## Verification before claiming complete

Before saying work is done: run `pnpm check` / `pnpm test` / `pnpm build`, read the actual
output, and quote a specific success line. "Looks good" without verification is a fail. If
a step can't run in the current environment, say so — don't imply success.

## Cloudflare: retrieve, don't recall

This stack moves fast and your training data is stale. **Before writing Cloudflare code,
retrieve current docs** — verify package names and config shapes against docs, not memory.

## Stack (verified 2026-12-20) — gotchas that bite

- **Models & retrieval defaults:** embeddings `@cf/baai/bge-m3` (1024 dims, cosine, ADR 0002),
  reranker `clef-2-rank` (`@cf/cloudflare/clef-2` listwise scorer, no hard `unanswerable` gate),
  generation `@cf/deepseek-ai/deepseek-v4.1-flash-1214` with `reasoning_effort: "none"`.
- **Agent class** `AIChatAgent` is imported from **`@cloudflare/ai-chat`** (a separate
  package), not from `agents`. `routeAgentRequest` is from `agents`.
- **React hooks are split:** `useAgent` from `agents/react`; `useAgentChat` from
  `@cloudflare/ai-chat/react`.
- **Agent route name is kebab-case.** `routeAgentRequest` matches the agent in the URL as the
  kebab-cased DO class name (`RulesAgent` → `/agents/rules-agent/:id`), and
  `useAgent({ agent })` must pass that same kebab string (`"rules-agent"`). PascalCase can
  silently fail to connect.
- **`onChatMessage`'s first param is a no-op callback** — message persistence is automatic via
  `toUIMessageStreamResponse()`. Keep the second `options?` param (it carries `abortSignal`).
- **AI SDK v6 message shape is `parts[]`**, not `content`. `sendMessage({ role, parts })`.
- **Durable Object migration uses `new_sqlite_classes`** (NOT `new_classes`) — the legacy
  key breaks Agents SDK SQLite state.
- **`nodejs_compat`** compatibility flag is required.
- **Dev loop is `vite dev`, not `wrangler dev`** — `@cloudflare/vite-plugin` runs the
  Worker in workerd with HMR.
- **Vectorize has no local simulation.** The index dims/metric are **immutable** (we use
  `@cf/baai/bge-m3`, 1024, cosine — see ADR 0002). `remote: true` on the binding routes
  local dev to the deployed index. The official TF provider has no native Vectorize
  resource, so the central infra repo manages it via the magodo/restful stopgap (ADR 0003).
- **Workers AI always hits the network** — billed even during `vite dev`.
- After editing `apps/worker/wrangler.jsonc`, run **`pnpm types`** to regenerate `apps/worker/env.d.ts`.
- **Never write serial per-chunk LLM loops in operator scripts** — pool via `mapWithConcurrency`
  (`tools/operator-scripts/ingest.ts`, ~6-wide, order-preserving).
- **Enrichment runs via Workers AI DeepSeek v4.1 Flash by default** (`--llm-provider workers-ai`,
  single combined `{ blurb, questions }` call per chunk). Optional `--llm-provider moonshot`
  uses Kimi k2.7, whose thinking bills against `max_completion_tokens` (give ≥2048 headroom and
  escalate on retry).

## Provisioning (central infra repo + wrangler, see ADR 0003)

The R2 bucket, D1 database, and Vectorize index are owned by the **central Cloudflare
Terraform repo `../jasonm4130-cf`** (Vectorize via the magodo/restful stopgap). This repo
owns only the Worker + Durable Object + bindings. Provision in two steps: `make apply` in
the central repo creates the resources, then `apps/worker/provision.sh` here wires the D1 id
into `apps/worker/wrangler.jsonc` and applies the D1 migration. Do **not** add a local `terraform/`
dir — account-level resources live in the central repo.

## Repo layout (pnpm monorepo)

- `apps/worker/` — the Cloudflare Worker (the only deployable): `src/`, `wrangler.jsonc`,
  `vite`/`vitest` configs, `migrations/`, `env.d.ts`, `provision.sh`. **CF Builds' Path points here.**
- `tools/operator-scripts/` — offline TS operator tooling (`ingest`, `reenrich`, `eval`, `gen-gold`,
  `injection-eval`, `answerability-eval`, `rerank-calibrate`, `reembed`, `validate-md`, `heal` + `lib/`).
  Imports shared Worker modules via the `worker` workspace package.
- `tools/rulebook-prep/` — Python (uv) PDF→markdown tooling (`convert-pdfs.py`, `lib/clean.py`,
  `pyproject.toml`). Deliberately **NOT a pnpm package**, so CF Builds never runs `uv sync`.
- `tools/goblin-rig/` — Python (uv) builder for the 3D Goblin: `uv run build.py` turns `source.glb` into
  `apps/worker/public/art/goblin-3d-v2.glb`. Also **NOT a pnpm package**. The sharp textures in `detail/`
  come from `detail.py`, a local image model that only needs rerunning to change the look. Rename the output when it
  changes in production, so browsers don't pair a cached model with new code.
- Root holds workspace orchestration + shared dev tooling (Oxlint, Oxfmt, Turborepo, Changesets, tsc).
  `pnpm <script>` at root delegates via `--filter` or `turbo run`.

## Commands

| Command | Does |
| --- | --- |
| `pnpm dev` | `vite dev` — SPA + Worker + agent locally with HMR |
| `pnpm build` | Vite build (client bundle + Worker) |
| `pnpm deploy` | `vite build && wrangler deploy` |
| `pnpm types` | regenerate `env.d.ts` from `wrangler.jsonc` |
| `pnpm check` | Oxlint + Oxfmt + `tsc` (lint, format-check, typecheck) |
| `pnpm test` | Vitest, recursive — worker (Workers pool) + operator-scripts (Node pool) |
| `pnpm ingest` | operator ingestion — index a rulebook's markdown (`--md-path`, ADR 0008) |
| `pnpm reenrich` | re-run single-pass contextual blurb + HyPE enrichment across existing D1 docs |
| `pnpm eval` | retrieval (+ optional `--gen`) eval against a gold set |
| `pnpm gen-gold` | draft gold-set questions for a game |
| `pnpm answerability-eval` | Clef / LLM / pipeline answerability eval |
| `pnpm inject-eval` | prompt-injection eval (LLM-judged) |
| `pnpm changeset` | create a new changeset entry for the changelog |
| `pnpm version-packages` | apply pending changesets to `CHANGELOG.md` and package versions |
| `apps/worker/provision.sh` | App-side: wire D1 id + apply D1 migration (resources come from `../jasonm4130-cf`) |

## Releasing (Cloudflare Builds)

**A push/merge to `main` builds and deploys the Worker automatically via Cloudflare
Builds** (~70s on a warm cache). That is the release path — do not deploy by hand.
`pnpm deploy` (`vite build && wrangler deploy`) is a **manual fallback only**; it calls
`wrangler deploy` directly without stripping `CLOUDFLARE_API_TOKEN`, and a stale shell
token shadows the `wrangler login` OAuth session — the Worker uploads but the
route/custom-domain step dies with `Authentication error [code: 10000]`. If you must deploy
manually, strip the token first: **`env -u CLOUDFLARE_API_TOKEN pnpm deploy`**.

## The grill-with-docs skill

`.claude/skills/grill-with-docs/` stress-tests a plan against `CONTEXT.md` and the ADRs,
sharpens terminology, and updates docs inline. Use it when stress-testing a design. Keep
`CONTEXT.md` a glossary only — no implementation detail. Add an ADR only when a decision is
hard to reverse **and** surprising **and** the result of a real trade-off.
