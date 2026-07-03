-- HyPE (Hypothetical Paragraph Embeddings) questions: ingest-time generated questions for
-- enhanced dense retrieval. Stored as a nullable JSON array; indexed by separate Vectorize
-- vectors with id suffix `${chunkId}#q${i}` (ADR 0009). Deliberately NOT added to chunks_fts
-- (the FTS triggers remain contextual over text/context_blurb/heading_path only).
ALTER TABLE chunks ADD COLUMN hype_questions TEXT;
