import { embedQuery } from "./embeddings.ts";
import { readIndexedChunks } from "./indexer.ts";
import { scoreKeyword } from "./keyword-index.ts";
import { truncateText } from "./text.ts";
import { scoreVector } from "./vector-index.ts";
import type { LoadedKnowledgeConfig, SearchResult } from "./types.ts";

export async function searchKnowledge(config: LoadedKnowledgeConfig, query: string, topK?: number): Promise<SearchResult[]> {
  const normalizedQuery = query.trim();
  if (!normalizedQuery) return [];
  const { chunks, keywordIndex, vectorsByChunkId } = await readIndexedChunks(config.projectDir);
  if (chunks.length === 0) return [];
  const keywordByChunkId = new Map(keywordIndex.chunks.map((chunk) => [chunk.chunkId, chunk]));
  const queryVector = await embedQuery(config, normalizedQuery);
  const weightSum = Math.max(0.001, config.keywordWeight + config.vectorWeight);
  const results: SearchResult[] = [];

  for (const chunk of chunks) {
    const keywordChunk = keywordByChunkId.get(chunk.id);
    const keywordScore = keywordChunk ? scoreKeyword(keywordIndex, keywordChunk, normalizedQuery) : 0;
    const vectorScore = scoreVector(vectorsByChunkId.get(chunk.id), queryVector);
    const score = ((keywordScore * config.keywordWeight) + (vectorScore * config.vectorWeight)) / weightSum;
    if (score <= 0) continue;
    results.push({ chunk, score, keywordScore, vectorScore });
  }

  return results
    .sort((left, right) => right.score - left.score)
    .slice(0, Math.max(1, topK ?? config.topK));
}

export function formatSearchResults(results: SearchResult[], maxChars = 6000): string {
  if (results.length === 0) return "没有找到相关知识。";
  const sections = results.map((result, index) => {
    const score = result.score.toFixed(3);
    const source = `${result.chunk.relativePath}#${result.chunk.chunkIndex + 1}`;
    return [
      `### ${index + 1}. ${source}`,
      `score: ${score}`,
      "",
      truncateText(result.chunk.text, 900)
    ].join("\n");
  });
  return truncateText(sections.join("\n\n"), maxChars);
}

export function formatContextResults(results: SearchResult[], maxChars: number): string {
  if (results.length === 0) return "";
  const lines = results.map((result, index) => {
    const source = `${result.chunk.relativePath}#${result.chunk.chunkIndex + 1}`;
    return [
      `[${index + 1}] ${source}`,
      truncateText(result.chunk.text, 700)
    ].join("\n");
  });
  return truncateText(lines.join("\n\n"), maxChars);
}
