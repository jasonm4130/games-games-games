-- ADR 0009 D7: index HyPE questions (`chunks.hype_questions`) into the FTS5 BM25 mirror
-- `chunks_fts` alongside `context_blurb`, `heading_path`, and `text`. Zero query-time cost, zero
-- re-embed, zero Vectorize change — players asking in conversational wording now match the BM25 leg
-- as well as the dense leg.
--
-- `hype_questions` is stored as a JSON string array (`["...","..."]`), nullable. FTS5's
-- `porter unicode61` tokenizer strips brackets, quotes, and commas cleanly, so concatenating the
-- raw JSON string directly feeds every question token into BM25. Refreshed in place via UPDATE so
-- an interrupted backfill never leaves chunks_fts empty (same pattern as migration 0007).

DROP TRIGGER IF EXISTS chunks_fts_ai;
DROP TRIGGER IF EXISTS chunks_fts_ad;
DROP TRIGGER IF EXISTS chunks_fts_au;

CREATE TRIGGER IF NOT EXISTS chunks_fts_ai AFTER INSERT ON chunks BEGIN
  INSERT INTO chunks_fts (text, chunk_id)
  VALUES (
    trim(
      coalesce(new.context_blurb, '') || ' ' ||
      coalesce(new.heading_path, '') || ' ' ||
      coalesce(new.hype_questions, '') || ' ' ||
      new.text
    ),
    new.id
  );
END;

CREATE TRIGGER IF NOT EXISTS chunks_fts_ad AFTER DELETE ON chunks BEGIN
  DELETE FROM chunks_fts WHERE chunk_id = old.id;
END;

CREATE TRIGGER IF NOT EXISTS chunks_fts_au AFTER UPDATE OF text, context_blurb, heading_path, hype_questions ON chunks BEGIN
  UPDATE chunks_fts
  SET text = trim(
    coalesce(new.context_blurb, '') || ' ' ||
    coalesce(new.heading_path, '') || ' ' ||
    coalesce(new.hype_questions, '') || ' ' ||
    new.text
  )
  WHERE chunk_id = old.id;
END;

UPDATE chunks_fts
SET text = (
  SELECT trim(
    coalesce(c.context_blurb, '') || ' ' ||
    coalesce(c.heading_path, '') || ' ' ||
    coalesce(c.hype_questions, '') || ' ' ||
    c.text
  )
  FROM chunks c
  WHERE c.id = chunks_fts.chunk_id
)
WHERE chunk_id IN (SELECT id FROM chunks);
