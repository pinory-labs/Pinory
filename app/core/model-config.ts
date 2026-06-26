import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { globalModelsFile } from "./paths.ts";
import type { JsonValue } from "./types.ts";

const supportedApis = new Set([
  "openai-completions",
  "openai-responses",
  "anthropic-messages",
  "google-generative-ai"
]);

const supportedThinkingCompatFormats = new Set(["", "deepseek", "openrouter", "qwen", "together"]);

type UiThinkingCompatFormat = "" | "deepseek" | "openrouter" | "qwen" | "together";

type UiThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh";

type UiThinkingLevelMap = Partial<Record<UiThinkingLevel, string | null>>;

type UiDeveloperRoleMode = "inherit" | "supported" | "unsupported";

type UiMaxTokensField = "" | "max_completion_tokens" | "max_tokens";

export type UiModelConfigModel = {
  id: string;
  name: string;
  api: string;
  baseUrl: string;
  reasoning: boolean;
  thinkingCompat: UiThinkingCompatFormat;
  thinkingLevelMap: UiThinkingLevelMap;
  developerRoleMode: UiDeveloperRoleMode;
  maxTokensField: UiMaxTokensField;
  input: string[];
  contextWindow: number | null;
  maxTokens: number | null;
};

export type UiModelConfigProvider = {
  name: string;
  displayName: string;
  baseUrl: string;
  api: string;
  apiKey: string;
  authHeader: boolean;
  supportsDeveloperRole: boolean;
  models: UiModelConfigModel[];
};

export type UiModelsConfig = {
  path: string;
  exists: boolean;
  providers: UiModelConfigProvider[];
};

export type TestProviderModelInput = {
  baseUrl: string;
  apiKey: string;
  modelId: string;
};

export type TestProviderModelResult = {
  ok: boolean;
  message: string;
  latencyMs: number;
  status?: number;
};

type ModelsConfigFile = {
  providers: Record<string, StoredProviderConfig>;
};

type StoredProviderConfig = {
  name?: string;
  baseUrl?: string;
  apiKey?: string;
  api?: string;
  headers?: Record<string, string>;
  authHeader?: boolean;
  compat?: JsonValue;
  models?: StoredModelConfig[];
  modelOverrides?: Record<string, JsonValue>;
};

type StoredModelConfig = {
  id: string;
  name?: string;
  api?: string;
  baseUrl?: string;
  reasoning?: boolean;
  thinkingLevelMap?: JsonValue;
  input?: string[];
  cost?: JsonValue;
  contextWindow?: number;
  maxTokens?: number;
  headers?: Record<string, string>;
  compat?: JsonValue;
};

export type SaveProviderInput = {
  originalName?: string;
  name: string;
  displayName?: string;
  baseUrl: string;
  api: string;
  apiKey: string;
  authHeader?: boolean;
  supportsDeveloperRole?: boolean;
  models: UiModelConfigModel[];
};

export function readModelsConfig(): UiModelsConfig {
  const config = readModelsConfigFile();
  return {
    path: globalModelsFile,
    exists: existsSync(globalModelsFile),
    providers: Object.entries(config.providers)
      .map(([providerName, providerConfig]) => toUiProvider(providerName, providerConfig))
      .sort((a, b) => a.name.localeCompare(b.name))
  };
}

export function saveProviderConfig(input: SaveProviderInput): UiModelsConfig {
  const providerName = normalizeProviderName(input.name);
  const api = input.api.trim();
  const baseUrl = input.baseUrl.trim();
  const apiKey = input.apiKey.trim();
  const models = input.models
    .map((model) => ({
      id: model.id.trim(),
      name: model.name.trim(),
      api: model.api.trim(),
      baseUrl: model.baseUrl.trim(),
      reasoning: model.reasoning,
      thinkingCompat: model.reasoning ? normalizeThinkingCompatFormat(model.thinkingCompat) : "",
      thinkingLevelMap: model.reasoning ? normalizeThinkingLevelMap(model.thinkingLevelMap) : {},
      developerRoleMode: normalizeDeveloperRoleMode(model.developerRoleMode),
      maxTokensField: normalizeMaxTokensField(model.maxTokensField),
      input: normalizeRuntimeModelInput(providerName, baseUrl, model.id, model.input),
      contextWindow: normalizeOptionalNumber(model.contextWindow),
      maxTokens: normalizeOptionalNumber(model.maxTokens)
    }))
    .filter((model) => model.id);

  if (!providerName) throw new Error("provider 名称不能为空");
  if (!baseUrl) throw new Error("baseUrl 不能为空");
  if (!apiKey) throw new Error("apiKey 不能为空");
  if (!supportedApis.has(api)) throw new Error(`api 必须是 ${Array.from(supportedApis).join(" / ")}`);
  if (models.length === 0) throw new Error("至少添加一个模型");

  const config = readModelsConfigFile();
  const originalName = input.originalName ? normalizeProviderName(input.originalName) : providerName;
  const existing = originalName ? config.providers[originalName] : undefined;
  if (originalName && originalName !== providerName) {
    delete config.providers[originalName];
  }

  const existingModels = new Map((existing?.models ?? []).map((model) => [model.id, model]));
  config.providers[providerName] = {
    ...existing,
    name: input.displayName?.trim() || providerName,
    baseUrl,
    api,
    apiKey,
    authHeader: input.authHeader ?? existing?.authHeader,
    compat: mergeProviderCompat(existing?.compat, input.supportsDeveloperRole),
    models: models.map((model) => mergeStoredModel(existingModels.get(model.id), model))
  };

  writeModelsConfigFile(config);
  return readModelsConfig();
}

export async function fetchProviderModelIds(baseUrlInput: string, apiKeyInput: string): Promise<string[]> {
  const baseUrl = baseUrlInput.trim().replace(/\/+$/, "");
  const apiKey = resolveTemplateConfigValue(apiKeyInput.trim());
  if (!baseUrl) throw new Error("baseUrl 不能为空");

  const response = await fetch(`${baseUrl}/models`, {
    headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : undefined
  });
  if (!response.ok) {
    throw new Error(`拉取模型失败：HTTP ${response.status}`);
  }

  const parsed = (await response.json()) as unknown;
  return extractModelIds(parsed);
}

export async function testProviderModel(input: TestProviderModelInput): Promise<TestProviderModelResult> {
  const baseUrl = input.baseUrl.trim().replace(/\/+$/, "");
  const apiKey = resolveTemplateConfigValue(input.apiKey.trim());
  const modelId = input.modelId.trim();
  if (!baseUrl) throw new Error("baseUrl 不能为空");
  if (!modelId) throw new Error("模型 ID 不能为空");

  const started = Date.now();
  try {
    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {})
      },
      body: JSON.stringify({
        model: modelId,
        messages: [{ role: "user", content: "Reply exactly: ok" }],
        stream: false,
        max_tokens: 8
      })
    });
    const latencyMs = Date.now() - started;
    const text = await response.text();
    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        latencyMs,
        message: trimForDisplay(extractErrorMessage(text) || `HTTP ${response.status}`)
      };
    }
    return {
      ok: true,
      status: response.status,
      latencyMs,
      message: trimForDisplay(extractAssistantText(text) || "请求成功")
    };
  } catch (error) {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      message: error instanceof Error ? trimForDisplay(error.message) : trimForDisplay(String(error))
    };
  }
}

function resolveTemplateConfigValue(value: string): string | undefined {
  if (!value) return undefined;
  if (value.startsWith("!")) {
    throw new Error("拉取模型暂不执行命令型 API Key，请填写真实 key 或 $ENV 环境变量。");
  }

  let resolved = "";
  let index = 0;
  while (index < value.length) {
    const dollarIndex = value.indexOf("$", index);
    if (dollarIndex < 0) {
      resolved += value.slice(index);
      break;
    }

    resolved += value.slice(index, dollarIndex);
    const nextChar = value[dollarIndex + 1];
    if (nextChar === "$" || nextChar === "!") {
      resolved += nextChar;
      index = dollarIndex + 2;
      continue;
    }

    if (nextChar === "{") {
      const endIndex = value.indexOf("}", dollarIndex + 2);
      if (endIndex < 0) {
        resolved += "$";
        index = dollarIndex + 1;
        continue;
      }
      const name = value.slice(dollarIndex + 2, endIndex);
      if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
        const envValue = process.env[name];
        if (!envValue) throw new Error(`环境变量 ${name} 未设置`);
        resolved += envValue;
      } else {
        resolved += value.slice(dollarIndex, endIndex + 1);
      }
      index = endIndex + 1;
      continue;
    }

    const match = value.slice(dollarIndex + 1).match(/^[A-Za-z_][A-Za-z0-9_]*/);
    if (match) {
      const envValue = process.env[match[0]];
      if (!envValue) throw new Error(`环境变量 ${match[0]} 未设置`);
      resolved += envValue;
      index = dollarIndex + 1 + match[0].length;
      continue;
    }

    resolved += "$";
    index = dollarIndex + 1;
  }
  return resolved;
}

function readModelsConfigFile(): ModelsConfigFile {
  if (!existsSync(globalModelsFile)) return { providers: {} };
  const parsed = JSON.parse(stripJsonComments(readFileSync(globalModelsFile, "utf8"))) as unknown;
  if (!isRecord(parsed)) throw new Error("models.json 顶层必须是对象");
  const providers = parsed.providers;
  if (!isRecord(providers)) throw new Error("models.json 缺少 providers 对象");

  const result: ModelsConfigFile = { providers: {} };
  for (const [providerName, providerConfig] of Object.entries(providers)) {
    if (isRecord(providerConfig)) {
      result.providers[providerName] = normalizeStoredProvider(providerConfig);
    }
  }
  return result;
}

function writeModelsConfigFile(config: ModelsConfigFile): void {
  mkdirSync(dirname(globalModelsFile), { recursive: true });
  writeFileSync(globalModelsFile, `${JSON.stringify(config, null, 2)}\n`, "utf8");
}

function toUiProvider(providerName: string, providerConfig: StoredProviderConfig): UiModelConfigProvider {
  return {
    name: providerName,
    displayName: providerConfig.name ?? providerName,
    baseUrl: providerConfig.baseUrl ?? "",
    api: providerConfig.api ?? "openai-completions",
    apiKey: providerConfig.apiKey ?? "",
    authHeader: providerConfig.authHeader ?? false,
    supportsDeveloperRole: readSupportsDeveloperRole(providerConfig.compat),
    models: (providerConfig.models ?? []).map((model) => ({
      id: model.id,
      name: model.name ?? "",
      api: model.api ?? "",
      baseUrl: model.baseUrl ?? "",
      reasoning: model.reasoning ?? false,
      thinkingCompat: readThinkingCompatFormat(model.compat),
      thinkingLevelMap: readThinkingLevelMap(model.thinkingLevelMap),
      developerRoleMode: readDeveloperRoleMode(model.compat),
      maxTokensField: readMaxTokensField(model.compat),
      input: normalizeRuntimeModelInput(providerName, providerConfig.baseUrl, model.id, model.input),
      contextWindow: model.contextWindow ?? null,
      maxTokens: model.maxTokens ?? null
    }))
  };
}

function normalizeStoredProvider(value: Record<string, unknown>): StoredProviderConfig {
  return {
    name: readOptionalString(value.name),
    baseUrl: readOptionalString(value.baseUrl),
    apiKey: readOptionalString(value.apiKey),
    api: readOptionalString(value.api),
    headers: readStringRecord(value.headers),
    authHeader: typeof value.authHeader === "boolean" ? value.authHeader : undefined,
    compat: readJsonValue(value.compat),
    models: Array.isArray(value.models)
      ? value.models.map((model) => (isRecord(model) ? normalizeStoredModel(model) : null)).filter((model) => model !== null)
      : undefined,
    modelOverrides: readJsonRecord(value.modelOverrides)
  };
}

function normalizeStoredModel(value: Record<string, unknown>): StoredModelConfig | null {
  const id = readOptionalString(value.id);
  if (!id) return null;
  return {
    id,
    name: readOptionalString(value.name),
    api: readOptionalString(value.api),
    baseUrl: readOptionalString(value.baseUrl),
    reasoning: typeof value.reasoning === "boolean" ? value.reasoning : undefined,
    thinkingLevelMap: readJsonValue(value.thinkingLevelMap),
    input: normalizeModelInput(Array.isArray(value.input) ? value.input.filter((item) => typeof item === "string") : undefined),
    cost: readJsonValue(value.cost),
    contextWindow: readOptionalNumber(value.contextWindow),
    maxTokens: readOptionalNumber(value.maxTokens),
    headers: readStringRecord(value.headers),
    compat: readJsonValue(value.compat)
  };
}

function mergeStoredModel(existing: StoredModelConfig | undefined, input: UiModelConfigModel): StoredModelConfig {
  return {
    ...existing,
    id: input.id,
    ...(input.name ? { name: input.name } : { name: undefined }),
    ...(input.api ? { api: input.api } : { api: undefined }),
    ...(input.baseUrl ? { baseUrl: input.baseUrl } : { baseUrl: undefined }),
    reasoning: input.reasoning ? true : undefined,
    thinkingLevelMap: Object.keys(input.thinkingLevelMap).length > 0 ? input.thinkingLevelMap : undefined,
    input: input.input.length > 0 ? input.input : undefined,
    contextWindow: input.contextWindow ?? undefined,
    maxTokens: input.maxTokens ?? undefined,
    compat: mergeModelCompat(existing?.compat, input.thinkingCompat, input.developerRoleMode, input.maxTokensField)
  };
}

function normalizeProviderName(value: string): string {
  return value.trim().replace(/\s+/g, "-");
}

function normalizeModelInput(value: string[] | undefined): string[] {
  const allowed = new Set(["text", "image"]);
  const normalized = (value ?? ["text"]).filter((item) => allowed.has(item));
  return normalized.length > 0 ? Array.from(new Set(normalized)) : ["text"];
}

export function normalizeRuntimeModelInput(providerName: string, baseUrl: string | undefined, modelId: string, value: string[] | undefined): string[] {
  const normalized = normalizeModelInput(value);
  if (isKnownTextOnlyVisionIncompatibleModel(providerName, baseUrl, modelId)) return ["text"];
  return normalized;
}

function isKnownTextOnlyVisionIncompatibleModel(providerName: string, baseUrl: string | undefined, modelId: string): boolean {
  const value = `${providerName} ${baseUrl ?? ""} ${modelId}`.toLowerCase();
  return value.includes("deepseek");
}

function normalizeThinkingCompatFormat(value: string): UiThinkingCompatFormat {
  return supportedThinkingCompatFormats.has(value) ? value as UiThinkingCompatFormat : "";
}

function normalizeDeveloperRoleMode(value: string): UiDeveloperRoleMode {
  return value === "supported" || value === "unsupported" ? value : "inherit";
}

function normalizeMaxTokensField(value: string): UiMaxTokensField {
  return value === "max_completion_tokens" || value === "max_tokens" ? value : "";
}

function normalizeThinkingLevelMap(value: UiThinkingLevelMap): UiThinkingLevelMap {
  const allowed = new Set<UiThinkingLevel>(["off", "minimal", "low", "medium", "high", "xhigh"]);
  const result: UiThinkingLevelMap = {};
  for (const [key, item] of Object.entries(value)) {
    if (!allowed.has(key as UiThinkingLevel)) continue;
    if (item === null) {
      result[key as UiThinkingLevel] = null;
      continue;
    }
    if (typeof item === "string" && item.trim()) {
      result[key as UiThinkingLevel] = item.trim();
    }
  }
  return result;
}

function readThinkingLevelMap(value: JsonValue | undefined): UiThinkingLevelMap {
  if (!isRecord(value)) return {};
  return normalizeThinkingLevelMap(value as UiThinkingLevelMap);
}

function readThinkingCompatFormat(value: JsonValue | undefined): UiThinkingCompatFormat {
  if (!isRecord(value)) return "";
  const thinkingFormat = value.thinkingFormat;
  return typeof thinkingFormat === "string" ? normalizeThinkingCompatFormat(thinkingFormat) : "";
}

function readDeveloperRoleMode(value: JsonValue | undefined): UiDeveloperRoleMode {
  if (!isRecord(value)) return "inherit";
  if (value.supportsDeveloperRole === true) return "supported";
  if (value.supportsDeveloperRole === false) return "unsupported";
  return "inherit";
}

function readMaxTokensField(value: JsonValue | undefined): UiMaxTokensField {
  if (!isRecord(value)) return "";
  return typeof value.maxTokensField === "string" ? normalizeMaxTokensField(value.maxTokensField) : "";
}

function mergeModelCompat(
  existing: JsonValue | undefined,
  thinkingCompat: UiThinkingCompatFormat,
  developerRoleMode: UiDeveloperRoleMode,
  maxTokensField: UiMaxTokensField
): JsonValue | undefined {
  const base = isRecord(existing) ? { ...existing } : {};
  if (thinkingCompat) {
    base.thinkingFormat = thinkingCompat;
    if (thinkingCompat === "deepseek") {
      base.requiresReasoningContentOnAssistantMessages ??= true;
    }
  } else {
    delete base.thinkingFormat;
  }
  if (developerRoleMode === "supported") {
    base.supportsDeveloperRole = true;
  } else if (developerRoleMode === "unsupported") {
    base.supportsDeveloperRole = false;
  } else {
    delete base.supportsDeveloperRole;
  }
  if (maxTokensField) {
    base.maxTokensField = maxTokensField;
  } else {
    delete base.maxTokensField;
  }
  return Object.keys(base).length > 0 ? base as JsonValue : undefined;
}

function readSupportsDeveloperRole(value: JsonValue | undefined): boolean {
  if (!isRecord(value)) return true;
  return typeof value.supportsDeveloperRole === "boolean" ? value.supportsDeveloperRole : true;
}

function mergeProviderCompat(existing: JsonValue | undefined, supportsDeveloperRole: boolean | undefined): JsonValue | undefined {
  const base = isRecord(existing) ? { ...existing } : {};
  if (supportsDeveloperRole === false) {
    base.supportsDeveloperRole = false;
  } else {
    delete base.supportsDeveloperRole;
  }
  return Object.keys(base).length > 0 ? base as JsonValue : undefined;
}

function normalizeOptionalNumber(value: number | null): number | null {
  if (value === null || !Number.isFinite(value) || value <= 0) return null;
  return Math.floor(value);
}

function extractModelIds(value: unknown): string[] {
  const rows = Array.isArray(value)
    ? value
    : isRecord(value) && Array.isArray(value.data)
      ? value.data
      : [];
  const ids = rows
    .map((row) => {
      if (typeof row === "string") return row;
      if (isRecord(row) && typeof row.id === "string") return row.id;
      return "";
    })
    .filter(Boolean);
  return Array.from(new Set(ids)).sort((a, b) => a.localeCompare(b));
}

function extractErrorMessage(text: string): string {
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!isRecord(parsed)) return text;
    const error = parsed.error;
    if (typeof error === "string") return error;
    if (isRecord(error) && typeof error.message === "string") return error.message;
    if (typeof parsed.message === "string") return parsed.message;
  } catch {
    return text;
  }
  return text;
}

function extractAssistantText(text: string): string {
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!isRecord(parsed) || !Array.isArray(parsed.choices)) return "";
    const firstChoice = parsed.choices[0] as unknown;
    if (!isRecord(firstChoice)) return "";
    const message = firstChoice.message;
    if (!isRecord(message)) return "";
    return typeof message.content === "string" ? message.content : "";
  } catch {
    return "";
  }
}

function trimForDisplay(value: string): string {
  const normalized = value.replace(/\s+/g, " ").trim();
  return normalized.length > 240 ? `${normalized.slice(0, 240)}...` : normalized;
}

function readOptionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function readOptionalNumber(value: unknown): number | undefined {
  return typeof value === "number" ? value : undefined;
}

function readStringRecord(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) return undefined;
  const result: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === "string") result[key] = item;
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

function readJsonRecord(value: unknown): Record<string, JsonValue> | undefined {
  if (!isRecord(value)) return undefined;
  const result: Record<string, JsonValue> = {};
  for (const [key, item] of Object.entries(value)) {
    const jsonValue = readJsonValue(item);
    if (jsonValue !== undefined) result[key] = jsonValue;
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

function readJsonValue(value: unknown): JsonValue | undefined {
  if (value === null || typeof value === "boolean" || typeof value === "number" || typeof value === "string") {
    return value;
  }
  if (Array.isArray(value)) {
    const items: JsonValue[] = [];
    for (const item of value) {
      const jsonValue = readJsonValue(item);
      if (jsonValue !== undefined) items.push(jsonValue);
    }
    return items;
  }
  if (!isRecord(value)) return undefined;
  const result: Record<string, JsonValue> = {};
  for (const [key, item] of Object.entries(value)) {
    const jsonValue = readJsonValue(item);
    if (jsonValue !== undefined) result[key] = jsonValue;
  }
  return result;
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
