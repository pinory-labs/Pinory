export type JsonObject = Record<string, unknown>;

export type KnowledgeConfig = {
  sourceDir: string;
  autoIndex: boolean;
  autoSearch: boolean;
  includeExtensions: string;
  maxFileBytes: number;
  chunkChars: number;
  chunkOverlap: number;
  embeddingMode: "local" | "model";
  embeddingModel: string;
  embeddingBatchSize: number;
  topK: number;
  keywordWeight: number;
  vectorWeight: number;
  maxInjectedChars: number;
  searchTimeoutMs: number;
};

export type LoadedKnowledgeConfig = KnowledgeConfig & {
  projectDir: string;
  agentDir: string;
  projectSettingsPath: string;
  globalSettingsPath: string;
  effectiveSourceDir: string;
  dataDir: string;
  indexDir: string;
};

export type SourceFile = {
  path: string;
  relativePath: string;
  extension: string;
  size: number;
  mtimeMs: number;
};

export type DocumentRecord = {
  id: string;
  path: string;
  relativePath: string;
  extension: string;
  size: number;
  mtimeMs: number;
  sha1: string;
  title: string;
  indexedAt: string;
};

export type ChunkRecord = {
  id: string;
  documentId: string;
  path: string;
  relativePath: string;
  chunkIndex: number;
  text: string;
  tokenCount: number;
};

export type KeywordChunkRecord = {
  chunkId: string;
  termCounts: Record<string, number>;
  length: number;
};

export type KeywordIndex = {
  version: 1;
  totalChunks: number;
  averageLength: number;
  documentFrequency: Record<string, number>;
  chunks: KeywordChunkRecord[];
};

export type VectorRecord = {
  chunkId: string;
  vector: number[];
};

export type IndexedFileRecord = {
  document: DocumentRecord;
  chunks: ChunkRecord[];
  keywordChunks: KeywordChunkRecord[];
  vectors: VectorRecord[];
};

export type IndexManifest = {
  version: 1;
  sourceDir: string;
  embeddingKey: string;
  indexedAt: string;
  documentCount: number;
  chunkCount: number;
  files: Record<string, {
    path: string;
    mtimeMs: number;
    size: number;
    sha1: string;
    documentId: string;
  }>;
};

export type KnowledgeStatus = {
  sourceDir: string;
  dataDir: string;
  exists: boolean;
  indexed: boolean;
  embeddingMode: "local" | "model";
  embeddingModel: string;
  embeddingKey: string;
  documentCount: number;
  chunkCount: number;
  indexedAt?: string;
};

export type SearchResult = {
  chunk: ChunkRecord;
  score: number;
  keywordScore: number;
  vectorScore: number;
};

export type IndexRunResult = KnowledgeStatus & {
  changedFiles: number;
  removedFiles: number;
  skippedFiles: number;
};
