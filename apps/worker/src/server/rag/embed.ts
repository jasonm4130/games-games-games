import { EMBEDDING_MODEL, type EmbeddingModel, QWEN3_QUERY_INSTRUCTION } from "./models";

export interface EmbedOptions {
  /** Embedding model id (default: production bge-m3). */
  model?: EmbeddingModel;
  /** Role hint for asymmetric models such as qwen3-embedding-0.6b. Ignored by bge-m3. */
  role?: "query" | "document";
  /** Override instruction prefix for asymmetric query embedding. */
  instruction?: string;
}

/**
 * Embed text with the selected Workers AI embedding model (default: bge-m3, 1024-dim).
 *
 * - `@cf/baai/bge-m3` is symmetric and pools internally: `{ text: texts }`.
 * - `@cf/qwen/qwen3-embedding-0.6b` is asymmetric (instruction-aware): queries pass
 *   `{ queries: texts, instruction }`, documents pass `{ documents: texts }`.
 */
export async function embed(ai: Ai, texts: string[], opts: EmbedOptions = {}): Promise<number[][]> {
  if (texts.length === 0) return [];
  const model = opts.model ?? EMBEDDING_MODEL;

  if (model === "@cf/qwen/qwen3-embedding-0.6b") {
    const role = opts.role ?? "query";
    const payload =
      role === "document"
        ? { documents: texts }
        : { queries: texts, instruction: opts.instruction ?? QWEN3_QUERY_INSTRUCTION };
    const result = (await (ai.run as (m: string, i: Record<string, unknown>) => Promise<unknown>)(
      model,
      payload,
    )) as { data?: number[][]; embeddings?: number[][] };
    if (Array.isArray(result.data)) return result.data;
    if (Array.isArray(result.embeddings)) return result.embeddings;
    throw new Error(
      `Unexpected response shape from ${model}: ${JSON.stringify(result).slice(0, 200)}`,
    );
  }

  const result = await ai.run(model, { text: texts });
  return (result as { data: number[][] }).data;
}
