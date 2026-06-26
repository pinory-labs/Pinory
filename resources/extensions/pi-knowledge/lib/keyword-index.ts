import { countTerms, tokenize } from "./text.ts";
import type { KeywordChunkRecord, KeywordIndex } from "./types.ts";

const k1 = 1.4;
const b = 0.75;

export function createKeywordChunk(chunkId: string, text: string): KeywordChunkRecord {
  const tokens = tokenize(text);
  return {
    chunkId,
    termCounts: countTerms(tokens),
    length: tokens.length
  };
}

export function buildKeywordIndex(chunks: KeywordChunkRecord[]): KeywordIndex {
  const documentFrequency: Record<string, number> = {};
  let totalLength = 0;
  for (const chunk of chunks) {
    totalLength += chunk.length;
    for (const term of Object.keys(chunk.termCounts)) {
      documentFrequency[term] = (documentFrequency[term] ?? 0) + 1;
    }
  }
  return {
    version: 1,
    totalChunks: chunks.length,
    averageLength: chunks.length > 0 ? totalLength / chunks.length : 0,
    documentFrequency,
    chunks
  };
}

export function scoreKeyword(index: KeywordIndex, chunk: KeywordChunkRecord, query: string): number {
  if (index.totalChunks === 0 || chunk.length === 0) return 0;
  const queryTerms = countTerms(tokenize(query));
  let score = 0;
  for (const [term, queryCount] of Object.entries(queryTerms)) {
    const tf = chunk.termCounts[term] ?? 0;
    if (tf <= 0) continue;
    const df = index.documentFrequency[term] ?? 0;
    const idf = Math.log(1 + (index.totalChunks - df + 0.5) / (df + 0.5));
    const lengthRatio = index.averageLength > 0 ? chunk.length / index.averageLength : 1;
    const termScore = idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + b * lengthRatio)));
    score += termScore * Math.sqrt(queryCount);
  }
  return score <= 0 ? 0 : score / (score + 5);
}
