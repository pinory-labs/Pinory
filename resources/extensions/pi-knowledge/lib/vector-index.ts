import { cosineSimilarity, embedTexts } from "./embeddings.ts";
import type { ChunkRecord, LoadedKnowledgeConfig, VectorRecord } from "./types.ts";

export async function createVectorRecords(chunks: ChunkRecord[], config: LoadedKnowledgeConfig, signal?: AbortSignal): Promise<VectorRecord[]> {
  const vectors = await embedTexts(config, chunks.map((chunk) => chunk.text), signal);
  return chunks.map((chunk, index) => ({
    chunkId: chunk.id,
    vector: vectors[index] ?? []
  }));
}

export function scoreVector(record: VectorRecord | undefined, queryVector: number[]): number {
  if (!record) return 0;
  const cosine = cosineSimilarity(record.vector, queryVector);
  return Math.max(0, Math.min(1, cosine));
}
