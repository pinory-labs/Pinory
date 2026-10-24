import { createHash } from "node:crypto";
import { getPinoryHostApi, withExtensionLock } from "../../../extension-runtime/pinory-host.ts";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { chunkText } from "./chunker.ts";
import { buildKeywordIndex, createKeywordChunk } from "./keyword-index.ts";
import {
  chunksFile,
  documentsFile,
  keywordIndexFile,
  manifestFile,
  runsFile,
  vectorsFile
} from "./paths.ts";
import { parseSourceFile } from "./parsers.ts";
import { scanSourceFiles } from "./scanner.ts";
import { appendJsonl, readJsonObject, readJsonl, writeJsonObject, writeJsonl } from "./storage.ts";
import { tokenize } from "./text.ts";
import { embeddingIndexKey } from "./embeddings.ts";
import { createVectorRecords } from "./vector-index.ts";
import type {
  ChunkRecord,
  DocumentRecord,
  IndexedFileRecord,
  IndexManifest,
  IndexRunResult,
  KeywordChunkRecord,
  KeywordIndex,
  KnowledgeStatus,
  LoadedKnowledgeConfig,
  SourceFile,
  VectorRecord
} from "./types.ts";

export async function ensureKnowledgeDirectories(config: LoadedKnowledgeConfig): Promise<void> {
  await mkdir(config.effectiveSourceDir, { recursive: true });
  await mkdir(config.dataDir, { recursive: true });
  await mkdir(config.indexDir, { recursive: true });
}

export async function readKnowledgeStatus(config: LoadedKnowledgeConfig): Promise<KnowledgeStatus> {
  const rawManifest = await readJsonObject(manifestFile(config.projectDir));
  const manifest = readManifest(rawManifest);
  const currentEmbeddingKey = embeddingIndexKey(config);
  const indexed = manifest !== undefined && manifest.embeddingKey === currentEmbeddingKey;
  return {
    sourceDir: config.effectiveSourceDir,
    dataDir: config.dataDir,
    exists: existsSync(config.effectiveSourceDir),
    indexed,
    embeddingMode: config.embeddingMode,
    embeddingModel: config.embeddingModel,
    embeddingKey: currentEmbeddingKey,
    documentCount: indexed ? manifest.documentCount : 0,
    chunkCount: indexed ? manifest.chunkCount : 0,
    indexedAt: indexed ? manifest.indexedAt : undefined
  };
}

export async function runKnowledgeIndex(config: LoadedKnowledgeConfig, options: { force?: boolean; signal?: AbortSignal } = {}): Promise<IndexRunResult> {
  return withExtensionLock(getPinoryHostApi("pi-knowledge", config.projectDir), "knowledge-index", () => indexLocked(config, options), { signal: options.signal });
}
async function indexLocked(config: LoadedKnowledgeConfig, options: { force?: boolean; signal?: AbortSignal }): Promise<IndexRunResult> {
  options.signal?.throwIfAborted();
  await ensureKnowledgeDirectories(config);
  const startedAt = new Date().toISOString();
  const sourceFiles = await scanSourceFiles(config.effectiveSourceDir, config);
  const sourceFileKeys = new Set(sourceFiles.map((file) => file.relativePath));
  const previous = options.force ? undefined : await readExistingIndex(config.projectDir, embeddingIndexKey(config));
  const indexedFiles: IndexedFileRecord[] = [];
  let changedFiles = 0;
  let skippedFiles = 0;

  for (const sourceFile of sourceFiles) {
    options.signal?.throwIfAborted();
    const oldFile = previous?.manifest.files[sourceFile.relativePath];
    const oldRecord = oldFile ? previous.recordsByDocumentId.get(oldFile.documentId) : undefined;
    if (oldFile && oldRecord && oldFile.size === sourceFile.size && oldFile.mtimeMs === sourceFile.mtimeMs) {
      indexedFiles.push(oldRecord);
      skippedFiles++;
      continue;
    }
    const indexed = await indexSourceFile(sourceFile, config, options.signal);
    if (indexed) {
      indexedFiles.push(indexed);
      changedFiles++;
    } else {
      skippedFiles++;
    }
  }

  const removedFiles = previous
    ? Object.keys(previous.manifest.files).filter((key) => !sourceFileKeys.has(key)).length
    : 0;
  const documents = indexedFiles.map((file) => file.document);
  const chunks = indexedFiles.flatMap((file) => file.chunks);
  const keywordChunks = indexedFiles.flatMap((file) => file.keywordChunks);
  const vectors = indexedFiles.flatMap((file) => file.vectors);
  const keywordIndex = buildKeywordIndex(keywordChunks);
  const manifest = buildManifest(config.effectiveSourceDir, embeddingIndexKey(config), documents, chunks.length, startedAt);
  options.signal?.throwIfAborted();

  await writeJsonl(documentsFile(config.projectDir), documents);
  await writeJsonl(chunksFile(config.projectDir), chunks);
  await writeJsonl(vectorsFile(config.projectDir), vectors);
  await writeJsonObject(keywordIndexFile(config.projectDir), keywordIndex);
  await writeJsonObject(manifestFile(config.projectDir), manifest);

  const status = await readKnowledgeStatus(config);
  const result = {
    ...status,
    changedFiles,
    removedFiles,
    skippedFiles
  };
  await appendJsonl(runsFile(config.projectDir), {
    type: "index",
    at: startedAt,
    sourceDir: config.effectiveSourceDir,
    documentCount: status.documentCount,
    chunkCount: status.chunkCount,
    changedFiles,
    removedFiles,
    skippedFiles,
    force: options.force === true
  });
  return result;
}

export async function readIndexedChunks(projectDir: string): Promise<{
  chunks: ChunkRecord[];
  keywordIndex: KeywordIndex;
  vectorsByChunkId: Map<string, VectorRecord>;
}> {
  const chunks = (await readJsonl(chunksFile(projectDir))).filter(isChunkRecord);
  const keywordIndex = readKeywordIndex(await readJsonObject(keywordIndexFile(projectDir)));
  const vectorsByChunkId = new Map<string, VectorRecord>();
  for (const vector of (await readJsonl(vectorsFile(projectDir))).filter(isVectorRecord)) {
    vectorsByChunkId.set(vector.chunkId, vector);
  }
  return { chunks, keywordIndex, vectorsByChunkId };
}

async function readExistingIndex(projectDir: string, expectedEmbeddingKey: string): Promise<{
  manifest: IndexManifest;
  recordsByDocumentId: Map<string, IndexedFileRecord>;
} | undefined> {
  const manifest = readManifest(await readJsonObject(manifestFile(projectDir)));
  if (!manifest) return undefined;
  if (manifest.embeddingKey !== expectedEmbeddingKey) return undefined;
  const documents = (await readJsonl(documentsFile(projectDir))).filter(isDocumentRecord);
  const chunks = (await readJsonl(chunksFile(projectDir))).filter(isChunkRecord);
  const keywordIndex = readKeywordIndex(await readJsonObject(keywordIndexFile(projectDir)));
  const vectors = (await readJsonl(vectorsFile(projectDir))).filter(isVectorRecord);
  const chunksByDocumentId = groupBy(chunks, (chunk) => chunk.documentId);
  const keywordByChunkId = new Map(keywordIndex.chunks.map((chunk) => [chunk.chunkId, chunk]));
  const vectorByChunkId = new Map(vectors.map((vector) => [vector.chunkId, vector]));
  const recordsByDocumentId = new Map<string, IndexedFileRecord>();

  for (const document of documents) {
    const documentChunks = chunksByDocumentId.get(document.id) ?? [];
    recordsByDocumentId.set(document.id, {
      document,
      chunks: documentChunks,
      keywordChunks: documentChunks.flatMap((chunk) => {
        const keyword = keywordByChunkId.get(chunk.id);
        return keyword ? [keyword] : [];
      }),
      vectors: documentChunks.flatMap((chunk) => {
        const vector = vectorByChunkId.get(chunk.id);
        return vector ? [vector] : [];
      })
    });
  }

  return { manifest, recordsByDocumentId };
}

async function indexSourceFile(file: SourceFile, config: LoadedKnowledgeConfig, signal?: AbortSignal): Promise<IndexedFileRecord | undefined> {
  const parsed = await parseSourceFile(file);
  if (!parsed) return undefined;
  const documentId = `doc-${hashStable(file.relativePath)}`;
  const now = new Date().toISOString();
  const document: DocumentRecord = {
    id: documentId,
    path: file.path,
    relativePath: file.relativePath,
    extension: file.extension,
    size: file.size,
    mtimeMs: file.mtimeMs,
    sha1: parsed.sha1,
    title: parsed.title,
    indexedAt: now
  };
  const texts = chunkText(parsed.text, config.chunkChars, config.chunkOverlap);
  const chunks: ChunkRecord[] = texts.map((text, index) => ({
    id: `chk-${hashStable(`${documentId}\0${index}\0${text}`)}`,
    documentId,
    path: file.path,
    relativePath: file.relativePath,
    chunkIndex: index,
    text,
    tokenCount: tokenize(text).length
  }));
  const vectors = await createVectorRecords(chunks, config, signal);
  return {
    document,
    chunks,
    keywordChunks: chunks.map((chunk) => createKeywordChunk(chunk.id, chunk.text)),
    vectors
  };
}

function buildManifest(sourceDir: string, embeddingKey: string, documents: DocumentRecord[], chunkCount: number, indexedAt: string): IndexManifest {
  const files: IndexManifest["files"] = {};
  for (const document of documents) {
    files[document.relativePath] = {
      path: document.path,
      mtimeMs: document.mtimeMs,
      size: document.size,
      sha1: document.sha1,
      documentId: document.id
    };
  }
  return {
    version: 1,
    sourceDir,
    embeddingKey,
    indexedAt,
    documentCount: documents.length,
    chunkCount,
    files
  };
}

function readManifest(value: Record<string, unknown>): IndexManifest | undefined {
  if (value.version !== 1 || typeof value.sourceDir !== "string" || !isRecord(value.files)) return undefined;
  const files: IndexManifest["files"] = {};
  for (const [key, rawFile] of Object.entries(value.files)) {
    if (!isRecord(rawFile)) continue;
    if (
      typeof rawFile.path !== "string" ||
      typeof rawFile.mtimeMs !== "number" ||
      typeof rawFile.size !== "number" ||
      typeof rawFile.sha1 !== "string" ||
      typeof rawFile.documentId !== "string"
    ) {
      continue;
    }
    files[key] = {
      path: rawFile.path,
      mtimeMs: rawFile.mtimeMs,
      size: rawFile.size,
      sha1: rawFile.sha1,
      documentId: rawFile.documentId
    };
  }
  return {
    version: 1,
    sourceDir: value.sourceDir,
    embeddingKey: typeof value.embeddingKey === "string" ? value.embeddingKey : "local-hash-v1",
    indexedAt: typeof value.indexedAt === "string" ? value.indexedAt : "",
    documentCount: typeof value.documentCount === "number" ? value.documentCount : Object.keys(files).length,
    chunkCount: typeof value.chunkCount === "number" ? value.chunkCount : 0,
    files
  };
}

function readKeywordIndex(value: Record<string, unknown>): KeywordIndex {
  if (value.version !== 1 || !Array.isArray(value.chunks) || !isRecord(value.documentFrequency)) {
    return { version: 1, totalChunks: 0, averageLength: 0, documentFrequency: {}, chunks: [] };
  }
  const documentFrequency: Record<string, number> = {};
  for (const [term, count] of Object.entries(value.documentFrequency)) {
    if (typeof count === "number") documentFrequency[term] = count;
  }
  return {
    version: 1,
    totalChunks: typeof value.totalChunks === "number" ? value.totalChunks : 0,
    averageLength: typeof value.averageLength === "number" ? value.averageLength : 0,
    documentFrequency,
    chunks: value.chunks.flatMap(readKeywordChunkRecord)
  };
}

function readKeywordChunkRecord(value: unknown): KeywordChunkRecord[] {
  if (!isRecord(value) || typeof value.chunkId !== "string" || typeof value.length !== "number" || !isRecord(value.termCounts)) {
    return [];
  }
  const termCounts: Record<string, number> = {};
  for (const [term, count] of Object.entries(value.termCounts)) {
    if (typeof count === "number") termCounts[term] = count;
  }
  return [{ chunkId: value.chunkId, length: value.length, termCounts }];
}

function groupBy<T>(items: T[], keyOf: (item: T) => string): Map<string, T[]> {
  const result = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const old = result.get(key) ?? [];
    old.push(item);
    result.set(key, old);
  }
  return result;
}

function hashStable(value: string): string {
  return createHash("sha1").update(value).digest("hex").slice(0, 16);
}

function isDocumentRecord(value: unknown): value is DocumentRecord {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === "string" &&
    typeof value.path === "string" &&
    typeof value.relativePath === "string" &&
    typeof value.extension === "string" &&
    typeof value.size === "number" &&
    typeof value.mtimeMs === "number" &&
    typeof value.sha1 === "string" &&
    typeof value.title === "string" &&
    typeof value.indexedAt === "string"
  );
}

function isChunkRecord(value: unknown): value is ChunkRecord {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === "string" &&
    typeof value.documentId === "string" &&
    typeof value.path === "string" &&
    typeof value.relativePath === "string" &&
    typeof value.chunkIndex === "number" &&
    typeof value.text === "string" &&
    typeof value.tokenCount === "number"
  );
}

function isVectorRecord(value: unknown): value is VectorRecord {
  if (!isRecord(value) || typeof value.chunkId !== "string" || !Array.isArray(value.vector)) return false;
  return value.vector.every((item) => typeof item === "number");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
