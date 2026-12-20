---
"worker": minor
"operator-scripts": minor
---

Games Goblin v2 upgrade:

- Cut over generation to `@cf/deepseek-ai/deepseek-v4.1-flash-1214` (`reasoning_effort: "none"`) and reranking to `clef-2-rank` (`@cf/cloudflare/clef-2` listwise scorer without hard gate).
- Applied D1 migration `0009_chunks_fts_hype.sql` (ADR 0009 D7) indexing HyPE questions in FTS5.
- Onboarded Flip 7 and The Mind with official rulebooks and expanded gold/unanswerable/followup eval sets.
- Polished the Parlour UI (safe markdown + clickable inline `[N]` citations, game search + expansion badges, citation modal prev/next + keyboard navigation, curated starter chips, Copy ruling button, Goblin thinking state, compact mobile layout).
- Migrated linting/formatting from Biome to Oxlint + Oxfmt, added Turborepo with signed R2 remote caching, added Python `rulebook-prep` pytest CI job, and set up Changesets + `AGENTS.md`.
- Upgraded ingest enrichment to a single combined `{ blurb, questions }` call per chunk (defaulting to Workers AI DeepSeek v4.1 Flash), density-scaled table-dispute/colloquial HyPE prompts, document/section-prefixed question embeddings, and added `pnpm reenrich`.
