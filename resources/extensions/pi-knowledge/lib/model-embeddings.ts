import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { JsonObject, LoadedKnowledgeConfig } from "./types.ts";

type StoredProviderConfig = {
  baseUrl: string;
  apiKey: string;
  api: string;
  authHeader: boolean;
  headers: Record<string, string>;
  models: StoredModelConfig[];
};

type StoredModelConfig = {
  id: string;
  baseUrl: string;
  api: string;
  headers: Record<string, string>;
};

type StoredCapabilityModelConfig = {
  id: string;
  provider: string;
  baseUrl: string;
  apiKey: string;
  api: string;
  authHeader?: boolean;
  dimensions?: number;
};

type ModelsConfigData = {
  providers: Record<string, StoredProviderConfig>;
  embeddingModels: StoredCapabilityModelConfig[];
};

type EmbeddingEndpoint = {
  baseUrl: string;
  modelId: string;
  apiKey: string;
  authHeader: boolean;
  headers: Record<string, string>;
  dimensions?: number;
};

export async function embedTextsWithConfiguredModel(config: LoadedKnowledgeConfig, texts: string[], signal?: AbortSignal): Promise<number[][]> {
  const endpoint = await resolveEmbeddingEndpoint(config);
  const vectors: number[][] = [];
  for (let index = 0; index < texts.length; index += config.embeddingBatchSize) {
    signal?.throwIfAborted();
    vectors.push(...await requestEmbeddingBatch(endpoint, texts.slice(index, index + config.embeddingBatchSize), signal));
  }
  return vectors;
}

async function resolveEmbeddingEndpoint(config: LoadedKnowledgeConfig): Promise<EmbeddingEndpoint> {
  const [providerName, modelId] = splitModelPattern(config.embeddingModel);
  if (!providerName || !modelId) {
    throw new Error("知识库 embedding 模型未配置");
  }
  const systemModelsPath = resolve(dirname(fileURLToPath(import.meta.url)), "../../../models.json");
  const projectModelsPath = join(config.projectDir, ".pi", "models.json");
  const modelsConfig = await readModelsConfig([systemModelsPath, join(config.agentDir, "models.json"), projectModelsPath]);
  const capabilityModel = modelsConfig.embeddingModels.find((item) => capabilityModelKey(item) === config.embeddingModel);
  if (capabilityModel) {
    return resolveCapabilityEmbeddingEndpoint(capabilityModel, modelsConfig.providers);
  }

  const provider = modelsConfig.providers[providerName];
  if (!provider) {
    throw new Error(`知识库 embedding provider 不存在：${providerName}`);
  }
  const model = provider.models.find((item) => item.id === modelId);
  if (!model) {
    throw new Error(`知识库 embedding 模型不存在：${providerName}/${modelId}`);
  }
  const api = model.api || provider.api;
  if (api && !api.startsWith("openai-")) {
    throw new Error(`知识库 embedding 目前只支持 OpenAI-compatible provider：${providerName}`);
  }
  const baseUrl = (model.baseUrl || provider.baseUrl).trim().replace(/\/+$/, "");
  if (!baseUrl) {
    throw new Error(`知识库 embedding provider 缺少 baseUrl：${providerName}`);
  }
  return {
    baseUrl,
    modelId,
    apiKey: resolveTemplateValue(provider.apiKey),
    authHeader: provider.authHeader,
    headers: {
      ...provider.headers,
      ...model.headers
    }
  };
}

function resolveCapabilityEmbeddingEndpoint(
  model: StoredCapabilityModelConfig,
  providers: Record<string, StoredProviderConfig>
): EmbeddingEndpoint {
  const provider = model.provider ? providers[model.provider] : undefined;
  const api = model.api || "openai-embeddings";
  if (api && api !== "openai-embeddings") {
    throw new Error(`Knowledge embedding only supports OpenAI-compatible /embeddings: ${capabilityModelKey(model)}`);
  }
  const baseUrl = (model.baseUrl || provider?.baseUrl || "").trim().replace(/\/+$/, "");
  if (!baseUrl) {
    throw new Error(`Knowledge embedding model is missing baseUrl: ${capabilityModelKey(model)}`);
  }
  return {
    baseUrl,
    modelId: model.id,
    apiKey: resolveTemplateValue(model.apiKey || provider?.apiKey || ""),
    authHeader: model.authHeader ?? provider?.authHeader ?? true,
    headers: provider?.headers ?? {},
    dimensions: model.dimensions
  };
}

async function requestEmbeddingBatch(endpoint: EmbeddingEndpoint, texts: string[], signal?: AbortSignal): Promise<number[][]> {
  const body: Record<string, unknown> = {
    model: endpoint.modelId,
    input: texts
  };
  if (endpoint.dimensions && endpoint.dimensions > 0) body.dimensions = endpoint.dimensions;
  const response = await fetch(`${endpoint.baseUrl}/embeddings`, {
    method: "POST",
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(120_000)]) : AbortSignal.timeout(120_000),
    headers: {
      "Content-Type": "application/json",
      ...(endpoint.authHeader && endpoint.apiKey ? { Authorization: `Bearer ${endpoint.apiKey}` } : {}),
      ...endpoint.headers
    },
    body: JSON.stringify(body)
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`知识库 embedding 请求失败：HTTP ${response.status} ${extractErrorMessage(text)}`);
  }
  const parsed = parseJsonObject(text);
  const data = Array.isArray(parsed.data) ? parsed.data : [];
  const rows = data
    .map(readEmbeddingRow)
    .filter((item): item is { index: number; vector: number[] } => item !== null)
    .sort((left, right) => left.index - right.index);
  if (rows.length !== texts.length) {
    throw new Error(`知识库 embedding 返回数量不匹配：${rows.length}/${texts.length}`);
  }
  return rows.map((row) => normalizeVector(row.vector));
}

async function readModelsConfig(filePaths: string[]): Promise<ModelsConfigData> {
  const parsed = {} as JsonObject;
  for (const filePath of filePaths) {
    const raw = await readFile(filePath, "utf8").catch(() => "");
    if (!raw) continue;
    mergeModelConfig(parsed, parseJsonObject(stripJsonComments(raw)));
  }
  const providers = isRecord(parsed.providers) ? parsed.providers : {};
  const result: Record<string, StoredProviderConfig> = {};
  for (const [name, value] of Object.entries(providers)) {
    if (!isRecord(value)) continue;
    result[name] = {
      baseUrl: readString(value.baseUrl),
      apiKey: readString(value.apiKey),
      api: readString(value.api),
      authHeader: typeof value.authHeader === "boolean" ? value.authHeader : true,
      headers: readStringRecord(value.headers),
      models: Array.isArray(value.models)
        ? value.models.flatMap((model) => isRecord(model) ? [readStoredModel(model)] : [])
        : []
    };
  }
  return {
    providers: result,
    embeddingModels: readCapabilityEmbeddingModels(parsed)
  };
}

function mergeModelConfig(target: JsonObject, source: JsonObject): void {
  for (const [key, value] of Object.entries(source)) {
    if (isRecord(value) && isRecord(target[key])) mergeModelConfig(target[key] as JsonObject, value);
    else target[key] = value;
  }
}

function readStoredModel(value: JsonObject): StoredModelConfig {
  return {
    id: readString(value.id),
    baseUrl: readString(value.baseUrl),
    api: readString(value.api),
    headers: readStringRecord(value.headers)
  };
}

function readCapabilityEmbeddingModels(parsed: JsonObject): StoredCapabilityModelConfig[] {
  const pinory = isRecord(parsed.pinory) ? parsed.pinory : isRecord(parsed.pinory) ? parsed.pinory : {};
  const capabilityModels = isRecord(pinory.capabilityModels) ? pinory.capabilityModels : {};
  const embedding = isRecord(capabilityModels.embedding) ? capabilityModels.embedding : {};
  const models = Array.isArray(embedding.models) ? embedding.models : [];
  return models.flatMap((item) => isRecord(item) ? [readCapabilityModel(item)] : []);
}

function readCapabilityModel(value: JsonObject): StoredCapabilityModelConfig {
  return {
    id: readString(value.id),
    provider: readString(value.provider),
    baseUrl: readString(value.baseUrl),
    apiKey: readString(value.apiKey),
    api: readString(value.api) || "openai-embeddings",
    authHeader: typeof value.authHeader === "boolean" ? value.authHeader : undefined,
    dimensions: typeof value.dimensions === "number" && Number.isFinite(value.dimensions) ? Math.floor(value.dimensions) : undefined
  };
}

function capabilityModelKey(model: Pick<StoredCapabilityModelConfig, "provider" | "id">): string {
  return `${model.provider.trim() || "custom"}/${model.id.trim()}`;
}

function readEmbeddingRow(value: unknown): { index: number; vector: number[] } | null {
  if (!isRecord(value) || !Array.isArray(value.embedding)) return null;
  const vector = value.embedding.filter((item): item is number => typeof item === "number" && Number.isFinite(item));
  if (vector.length !== value.embedding.length) return null;
  const index = typeof value.index === "number" ? value.index : 0;
  return { index, vector };
}

function normalizeVector(vector: number[]): number[] {
  let norm = 0;
  for (const value of vector) norm += value * value;
  if (norm === 0) return vector;
  const scale = 1 / Math.sqrt(norm);
  return vector.map((value) => Number((value * scale).toFixed(6)));
}

function splitModelPattern(value: string): [string, string] {
  const separatorIndex = value.indexOf("/");
  if (separatorIndex <= 0 || separatorIndex >= value.length - 1) return ["", ""];
  return [value.slice(0, separatorIndex), value.slice(separatorIndex + 1)];
}

function resolveTemplateValue(value: string): string {
  if (!value) return "";
  if (value.startsWith("!")) {
    throw new Error("知识库 embedding 暂不执行命令型 API Key，请改用明文或 $ENV 环境变量");
  }
  return value.replace(/\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?/g, (_match, name: string) => {
    const envValue = process.env[name];
    if (envValue === undefined) throw new Error(`环境变量 ${name} 未设置`);
    return envValue;
  });
}

function parseJsonObject(value: string): JsonObject {
  try {
    const parsed = JSON.parse(stripBom(value)) as unknown;
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function extractErrorMessage(value: string): string {
  const parsed = parseJsonObject(value);
  const error = parsed.error;
  if (typeof error === "string") return error;
  if (isRecord(error) && typeof error.message === "string") return error.message;
  if (typeof parsed.message === "string") return parsed.message;
  return value.replace(/\s+/g, " ").trim().slice(0, 240);
}

function readString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function readStringRecord(value: unknown): Record<string, string> {
  if (!isRecord(value)) return {};
  const result: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === "string") result[key] = item;
  }
  return result;
}

function stripBom(value: string): string {
  return value.charCodeAt(0) === 0xfeff ? value.slice(1) : value;
}

function stripJsonComments(value: string): string {
  let result = "";
  let inString = false;
  let escaped = false;
  for (let index = 0; index < value.length; index++) {
    const char = value[index];
    const next = value[index + 1];
    if (inString) {
      result += char;
      if (escaped) {
        escaped = false;
        continue;
      }
      if (char === "\\") {
        escaped = true;
        continue;
      }
      if (char === "\"") inString = false;
      continue;
    }
    if (char === "\"") {
      inString = true;
      result += char;
      continue;
    }
    if (char === "/" && next === "/") {
      while (index < value.length && value[index] !== "\n") index++;
      result += "\n";
      continue;
    }
    if (char === "/" && next === "*") {
      index += 2;
      while (index < value.length && !(value[index] === "*" && value[index + 1] === "/")) index++;
      index++;
      continue;
    }
    result += char;
  }
  return result;
}

function isRecord(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
