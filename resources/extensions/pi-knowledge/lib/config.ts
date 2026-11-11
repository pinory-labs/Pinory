import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pluginId, projectKnowledgeDataDir, projectKnowledgeIndexDir } from "./paths.ts";
import type { JsonObject, KnowledgeConfig, LoadedKnowledgeConfig } from "./types.ts";

export const DEFAULT_CONFIG: KnowledgeConfig = {
  sourceDir: "",
  autoIndex: true,
  autoSearch: true,
  includeExtensions: ".md,.markdown,.txt,.text,.html,.htm,.json,.jsonl,.csv,.ts,.tsx,.js,.jsx,.vue,.css,.scss,.py,.ps1,.bat,.cmd,.yml,.yaml",
  maxFileBytes: 1_048_576,
  chunkChars: 1400,
  chunkOverlap: 180,
  embeddingMode: "local",
  embeddingModel: "",
  embeddingBatchSize: 32,
  topK: 6,
  keywordWeight: 0.45,
  vectorWeight: 0.55,
  maxInjectedChars: 4000,
  searchTimeoutMs: 1200
};

export function loadConfig(projectDir: string, agentDirOverride?: string, effectiveConfig?: JsonObject): LoadedKnowledgeConfig {
  const agentDir = agentDirOverride ?? configuredAgentDir();
  const globalSettingsPath = join(agentDir, "settings.json");
  const projectSettingsPath = join(projectDir, ".pi", "settings.json");
  const effective = effectiveConfig === undefined
    ? deepMerge(deepMerge(DEFAULT_CONFIG as unknown as JsonObject, pluginConfig(readJsonObject(globalSettingsPath))), pluginConfig(readJsonObject(projectSettingsPath)))
    : deepMerge(DEFAULT_CONFIG as unknown as JsonObject, effectiveConfig);
  const config = normalizeConfig(effective);
  return {
    ...config,
    projectDir,
    agentDir,
    projectSettingsPath,
    globalSettingsPath,
    effectiveSourceDir: resolveSourceDir(projectDir, config.sourceDir),
    dataDir: projectKnowledgeDataDir(projectDir),
    indexDir: projectKnowledgeIndexDir(projectDir)
  };
}

export function configuredAgentDir(): string {
  const envAgentDir = process.env.PI_CODING_AGENT_DIR?.trim();
  if (envAgentDir) return resolve(envAgentDir);
  const home = process.env.PINORY_HOME?.trim();
  if (home) return join(resolve(home), ".pi");
  throw new Error("Pinory extension context is missing PI_CODING_AGENT_DIR/PINORY_HOME");
}

export function resolveSourceDir(projectDir: string, value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return join(projectDir, "Knowledge");
  const expanded = expandProjectPath(projectDir, trimmed);
  return resolve(projectDir, expanded);
}

export function includedExtensions(config: KnowledgeConfig): Set<string> {
  return new Set(
    config.includeExtensions
      .split(/[,\n;]/)
      .map((item) => item.trim().toLowerCase())
      .filter(Boolean)
      .map((item) => item.startsWith(".") ? item : `.${item}`)
  );
}

function normalizeConfig(raw: JsonObject): KnowledgeConfig {
  return {
    sourceDir: typeof raw.sourceDir === "string" ? raw.sourceDir : DEFAULT_CONFIG.sourceDir,
    autoIndex: typeof raw.autoIndex === "boolean" ? raw.autoIndex : DEFAULT_CONFIG.autoIndex,
    autoSearch: typeof raw.autoSearch === "boolean" ? raw.autoSearch : DEFAULT_CONFIG.autoSearch,
    includeExtensions: typeof raw.includeExtensions === "string" && raw.includeExtensions.trim()
      ? raw.includeExtensions
      : DEFAULT_CONFIG.includeExtensions,
    maxFileBytes: clampNumber(raw.maxFileBytes, DEFAULT_CONFIG.maxFileBytes, 1024, 20 * 1024 * 1024),
    chunkChars: clampNumber(raw.chunkChars, DEFAULT_CONFIG.chunkChars, 300, 8000),
    chunkOverlap: clampNumber(raw.chunkOverlap, DEFAULT_CONFIG.chunkOverlap, 0, 2000),
    embeddingMode: readEmbeddingMode(raw),
    embeddingModel: readEmbeddingModel(raw),
    embeddingBatchSize: readEmbeddingBatchSize(raw),
    topK: clampNumber(raw.topK, DEFAULT_CONFIG.topK, 1, 20),
    keywordWeight: clampFloat(raw.keywordWeight, DEFAULT_CONFIG.keywordWeight, 0, 1),
    vectorWeight: clampFloat(raw.vectorWeight, DEFAULT_CONFIG.vectorWeight, 0, 1),
    maxInjectedChars: clampNumber(raw.maxInjectedChars, DEFAULT_CONFIG.maxInjectedChars, 500, 20_000),
    searchTimeoutMs: clampNumber(raw.searchTimeoutMs, DEFAULT_CONFIG.searchTimeoutMs, 100, 10_000)
  };
}

function readEmbeddingMode(raw: JsonObject): KnowledgeConfig["embeddingMode"] {
  const embedding = isRecord(raw.embedding) ? raw.embedding : {};
  return embedding.mode === "model" ? "model" : "local";
}

function readEmbeddingModel(raw: JsonObject): string {
  const embedding = isRecord(raw.embedding) ? raw.embedding : {};
  const model = isRecord(embedding.model) ? embedding.model : {};
  return typeof model.primary === "string" ? model.primary.trim() : DEFAULT_CONFIG.embeddingModel;
}

function readEmbeddingBatchSize(raw: JsonObject): number {
  const embedding = isRecord(raw.embedding) ? raw.embedding : {};
  return clampNumber(embedding.batchSize, DEFAULT_CONFIG.embeddingBatchSize, 1, 128);
}

function pluginConfig(settings: JsonObject): JsonObject {
  const plugins = settings.plugins;
  if (!isRecord(plugins)) return {};
  const entries = plugins.entries;
  if (!isRecord(entries)) return {};
  const entry = entries[pluginId];
  if (!isRecord(entry) || !isRecord(entry.config)) return {};
  return entry.config;
}

function expandProjectPath(projectDir: string, value: string): string {
  if (value === "<project>" || value === "$PROJECT") return projectDir;
  if (value.startsWith("<project>\\") || value.startsWith("<project>/")) {
    return join(projectDir, value.slice("<project>/".length));
  }
  if (value.startsWith("$PROJECT\\") || value.startsWith("$PROJECT/")) {
    return join(projectDir, value.slice("$PROJECT/".length));
  }
  return value;
}

function readJsonObject(filePath: string): JsonObject {
  if (!existsSync(filePath)) return {};
  try {
    const raw = readFileSync(filePath, "utf8");
    const parsed = JSON.parse(stripBom(raw)) as unknown;
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function stripBom(value: string): string {
  return value.charCodeAt(0) === 0xfeff ? value.slice(1) : value;
}

function deepMerge(left: JsonObject, right: JsonObject): JsonObject {
  const result: JsonObject = { ...left };
  for (const [key, value] of Object.entries(right)) {
    const oldValue = result[key];
    result[key] = isRecord(oldValue) && isRecord(value) ? deepMerge(oldValue, value) : value;
  }
  return result;
}

function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(value)));
}

function clampFloat(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, value));
}

function isRecord(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
