import { tokenize } from "./text.ts";
import { embedTextsWithConfiguredModel } from "./model-embeddings.ts";
import type { LoadedKnowledgeConfig } from "./types.ts";

const dimensions = 256;
const localEmbeddingKey = "local-hash-v1";

export function embedText(text: string): number[] {
  const vector = new Array<number>(dimensions).fill(0);
  const tokens = tokenize(text);
  for (const token of tokens) {
    const hash = hashToken(token);
    const index = hash % dimensions;
    const sign = (hash & 0x80000000) === 0 ? 1 : -1;
    vector[index] += sign;
  }
  return normalizeVector(vector);
}

export async function embedTexts(config: LoadedKnowledgeConfig, texts: string[], signal?: AbortSignal): Promise<number[][]> {
  if (shouldUseModelEmbedding(config)) {
    return embedTextsWithConfiguredModel(config, texts, signal);
  }
  return texts.map((text) => embedText(text));
}

export async function embedQuery(config: LoadedKnowledgeConfig, query: string): Promise<number[]> {
  const vectors = await embedTexts(config, [query]);
  return vectors[0] ?? embedText(query);
}

export function embeddingIndexKey(config: LoadedKnowledgeConfig): string {
  return shouldUseModelEmbedding(config)
    ? `model:${config.embeddingModel}`
    : localEmbeddingKey;
}

export function cosineSimilarity(left: number[], right: number[]): number {
  const length = Math.min(left.length, right.length);
  let dot = 0;
  for (let i = 0; i < length; i++) dot += left[i] * right[i];
  return dot;
}

function shouldUseModelEmbedding(config: LoadedKnowledgeConfig): boolean {
  return config.embeddingMode === "model" && config.embeddingModel.trim().length > 0;
}

function normalizeVector(vector: number[]): number[] {
  let norm = 0;
  for (const value of vector) norm += value * value;
  if (norm === 0) return vector;
  const scale = 1 / Math.sqrt(norm);
  return vector.map((value) => Number((value * scale).toFixed(6)));
}

function hashToken(token: string): number {
  let hash = 2166136261;
  for (let i = 0; i < token.length; i++) {
    hash ^= token.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}
