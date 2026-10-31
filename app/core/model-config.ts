import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Api, Model } from "@earendil-works/pi-ai";
import { globalModelsFile, globalSettingsFile, resourcesDir, systemModelsFile, resourceSettingsFile } from "./paths.ts";
import { isCapabilityToolEnabledInProject, readProjectRuntimeSettings } from "./project-settings.ts";
import type { JsonValue } from "./types.ts";
import {
  capabilityProtocolKinds,
  defaultCapabilityProtocols,
  isSupportedCapabilityProtocol,
  mediaProtocolCapabilities,
  supportedCapabilityProtocolIds
} from "../shared/model-capability-protocols.ts";

import { readCapabilityModelDetails, type CapabilityModelDetails } from "../shared/media-capabilities.ts";
import { writeJsonAtomic } from "./json-file.ts";
import { readSettingsRecord } from "./extension-settings.ts";
import { fetchProviderModelCatalog as fetchAdapterModelCatalog, fetchChatModelCatalog } from "./provider-model-catalog.ts";
import { providerProfiles, providerProfile, recommendedCapabilityApi } from "../shared/provider-profiles.ts";
import { resolveChatRequestHeaders, chatProtocolDefaults } from "../shared/chat-protocol-defaults.ts";
import { resolveModelConnection } from '../shared/model-connections.ts';
import { capabilityMode, resolveCapability, type CapabilityMode, type ChatModelMetadata } from '../shared/chat-model-capabilities.ts';
import { readChatModelMetadata } from './chat-model-metadata.ts';
import { pathInside } from "./security/resources.ts";

const supportedApis = new Set([
  "openai-completions",
  "openai-responses",
  "anthropic-messages",
  "google-generative-ai"
]);

const capabilityKinds = capabilityProtocolKinds;

const defaultCapabilityInput: Record<UiModelCapabilityKind, string[]> = {
  embedding: ["text"],
  imageGeneration: ["text", "image"],
  videoGeneration: ["text", "image"],
  textToSpeech: ["text"],
  speechToText: ["audio"]
};

const defaultCapabilityOutput: Record<UiModelCapabilityKind, string[]> = {
  embedding: ["embedding"],
  imageGeneration: ["image"],
  videoGeneration: ["video"],
  textToSpeech: ["audio"],
  speechToText: ["text"]
};

const supportedThinkingCompatFormats = new Set(["", "openai", "deepseek", "openrouter", "qwen", "qwen-chat-template", "together", "zai", "chat-template", "string-thinking", "ant-ling"]);

type UiThinkingCompatFormat = "" | "openai" | "deepseek" | "openrouter" | "qwen" | "qwen-chat-template" | "together" | "zai" | "chat-template" | "string-thinking" | "ant-ling";

type UiThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

type UiThinkingLevelMap = Partial<Record<UiThinkingLevel, string | null>>;

type UiDeveloperRoleMode = "inherit" | "supported" | "unsupported";

type UiMaxTokensField = "" | "max_completion_tokens" | "max_tokens";

type UiSessionAffinityFormat = "" | "openai" | "openai-nosession" | "openrouter";

export type UiModelConfigModel = {
  id: string;
  name: string;
  api: string;
  baseUrl: string;
  reasoning: boolean;
  reasoningMode?: CapabilityMode;
  visionMode?: CapabilityMode;
  catalog?: ChatModelMetadata;
  thinkingCompat: UiThinkingCompatFormat;
  thinkingLevelMap: UiThinkingLevelMap;
  developerRoleMode: UiDeveloperRoleMode;
  maxTokensField: UiMaxTokensField;
  sessionAffinityFormat: UiSessionAffinityFormat;
  strictTools: boolean;
  input: string[];
  cost: UiModelCost;
  contextWindow: number | null;
  inputTokenLimit?: number | null;
  maxTokens: number | null;
};

export type UiModelCost = {
  input: number | null;
  output: number | null;
  cacheRead: number | null;
  cacheWrite: number | null;
};

export type UiModelConfigProvider = {
  source?: "system" | "global" | "project";
  profile?: string;
  name: string;
  displayName: string;
  baseUrl: string;
  api: string;
  apiKey: string;
  authHeader: boolean;
  supportsDeveloperRole: boolean;
  developerRoleMode?: UiDeveloperRoleMode;
  models: UiModelConfigModel[];
  modelOverrides?: Record<string, JsonValue>;
};

export type UiModelsConfig = {
  path: string;
  scope: ModelConfigScope;
  exists: boolean;
  globalPath: string;
  systemPath: string;
  projectPath?: string;
  providers: UiModelConfigProvider[];
  capabilityModels: UiModelCapabilityGroups;
  projectDisabledCapabilityTools: string[];
  defaultChatModel?: { provider: string; modelId: string } | null;
};

export type UiModelCapabilityKind = typeof capabilityKinds[number];

export type UiCapabilityModelConfig = CapabilityModelDetails & {
  id: string;
  name: string;
  provider: string;
  api: string;
  baseUrl: string;
  apiKey: string;
  authHeader: boolean;
  input: string[];
  output: string[];
  dimensions: number | null;
  timeoutMs: number | null;
};

export type UiCapabilityModelGroup = {
  defaultModel: string;
  models: UiCapabilityModelConfig[];
};

export type UiModelCapabilityGroups = Record<UiModelCapabilityKind, UiCapabilityModelGroup>;

export type TestProviderModelInput = {
  testKind?: 'generation' | 'tools';
  profile?: string;
  provider: string;
  baseUrl: string;
  apiKey: string;
  modelId: string;
  api: string;
  authHeader: boolean;
  strictTools: boolean;
  developerRoleMode: UiDeveloperRoleMode;
  maxTokensField: UiMaxTokensField;
  sessionAffinityFormat: UiSessionAffinityFormat;
};

export type TestProviderModelResult = {
  testKind?: 'generation' | 'tools';
  checkedAt?: string;
  ok: boolean;
  message: string;
  latencyMs: number;
  status?: number;
};

type ModelsConfigFile = {
  providers: Record<string, StoredProviderConfig>;
  pinory?: StoredPinoryConfig;
};

type StoredPinoryConfig = {
  providerProfiles?: Record<string, string>;
  chatModelPreferences?: Record<string, Record<string, { reasoningMode?: CapabilityMode; visionMode?: CapabilityMode; inputTokenLimit?: number | null }>>;
  capabilityModels?: Partial<Record<UiModelCapabilityKind, StoredCapabilityModelGroup>>;
};

type StoredCapabilityModelGroup = {
  defaultModel?: string;
  models?: StoredCapabilityModelConfig[];
};

type StoredCapabilityModelConfig = CapabilityModelDetails & {
  id: string;
  name?: string;
  provider?: string;
  api?: string;
  baseUrl?: string;
  apiKey?: string;
  authHeader?: boolean;
  enabled?: boolean;
  input?: string[];
  output?: string[];
  dimensions?: number;
  timeoutMs?: number;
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
  type?: string;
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
  profile?: string;
  originalName?: string;
  name: string;
  displayName?: string;
  baseUrl: string;
  api: string;
  apiKey: string;
  authHeader?: boolean;
  supportsDeveloperRole?: boolean;
  developerRoleMode?: UiDeveloperRoleMode;
  models: UiModelConfigModel[];
};

export type SaveCapabilityModelsInput = {
  capabilityModels: UiModelCapabilityGroups;
};

export type ModelConfigScope = "global" | "project";

export function projectModelsFile(projectDir: string): string {
  return join(projectDir, ".pi", "models.json");
}

/** Keep native transport fields intact when installing layered providers. */
export function readRuntimeModelProviders(projectDir?: string): { providers: Record<string, StoredProviderConfig>; scope: Record<string, 'system' | 'global' | 'project'>; systemProviders: Set<string> } {
  const systemConfig = readModelsConfigFile(systemModelsFile);
  const globalLayer = readModelsConfigFile(globalModelsFile);
  let config = mergeModelsConfig(systemConfig, globalLayer);
  const projectConfig = projectDir ? readModelsConfigFile(projectModelsFile(projectDir)) : undefined;
  if (projectConfig) config = mergeModelsConfig(config, projectConfig);
  const scope = Object.fromEntries(Object.keys(config.providers).map(name => [name, projectConfig && Object.hasOwn(projectConfig.providers, name) ? 'project'
    : Object.hasOwn(globalLayer.providers, name) ? 'global' : 'system'])) as Record<string, 'system' | 'global' | 'project'>;
  return { providers: config.providers, scope, systemProviders: new Set(Object.keys(systemConfig.providers)) };
}

export function readModelsConfig(projectDir?: string, scope: ModelConfigScope = projectDir ? "project" : "global"): UiModelsConfig {
  const systemConfig = readModelsConfigFile(systemModelsFile);
  const globalLayer = readModelsConfigFile(globalModelsFile);
  const globalConfig = mergeModelsConfig(systemConfig, globalLayer);
  const projectPath = projectDir ? projectModelsFile(projectDir) : undefined;
  const projectConfig = scope === "project" && projectPath ? readModelsConfigFile(projectPath) : undefined;
  const config = projectConfig ? mergeModelsConfig(globalConfig, projectConfig) : globalConfig;
  const targetPath = scope === "project" && projectPath ? projectPath : globalModelsFile;
  return {
    path: targetPath,
    scope,
    exists: existsSync(targetPath),
    globalPath: globalModelsFile,
    systemPath: systemModelsFile,
    ...(projectPath ? { projectPath } : {}),
    providers: Object.entries(config.providers)
      .map(([providerName, providerConfig]) => ({
        ...toUiProvider(providerName, providerConfig, config.pinory?.providerProfiles?.[providerName], config.pinory?.chatModelPreferences?.[providerName]),
        source: projectConfig && Object.hasOwn(projectConfig.providers, providerName) ? "project" as const
          : Object.hasOwn(globalLayer.providers, providerName) ? "global" as const : "system" as const
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    capabilityModels: toUiCapabilityGroups(config.pinory?.capabilityModels, config),
    defaultChatModel: readEffectiveDefaultChatModel(projectDir, scope, config),
    projectDisabledCapabilityTools: []
  };
}

export function readDefaultChatModel(projectDir?: string): { provider: string; modelId: string } | null {
  if (projectDir) {
    const projectValue = readDefaultChatModelFromSettings(join(projectDir, ".pi", "settings.json"));
    if (projectValue) return projectValue;
  }
  return readDefaultChatModelFromSettings(globalSettingsFile) ?? readDefaultChatModelFromSettings(resourceSettingsFile);
}

function readDefaultChatModelFromSettings(settingsPath: string): { provider: string; modelId: string } | null {
  const value = readSettingsRecord(settingsPath);
  return typeof value.defaultProvider === 'string' && typeof value.defaultModel === 'string'
    ? { provider: value.defaultProvider, modelId: value.defaultModel } : null;
}

function readEffectiveDefaultChatModel(projectDir: string | undefined, scope: ModelConfigScope, config: ModelsConfigFile): { provider: string; modelId: string } | null {
  const selected = scope === "project" && projectDir ? readDefaultChatModel(projectDir) : readDefaultChatModel();
  if (selected && config.providers[selected.provider]?.models?.some(model => model.id === selected.modelId && (!model.type || model.type === "chat"))) return selected;
  const fallback = scope === "project" && projectDir ? readDefaultChatModel() : null;
  return fallback && config.providers[fallback.provider]?.models?.some(model => model.id === fallback.modelId && (!model.type || model.type === "chat")) ? fallback : null;
}

export function saveDefaultChatModel(provider: string, modelId: string, projectDir?: string): void {
  const config = readModelsConfig(projectDir);
  if ((provider || modelId) && !config.providers.some(item => item.name === provider && item.models.some(model => model.id === modelId))) {
    throw new Error('默认聊天模型必须是已保存的模型');
  }
  const settingsPath = projectDir ? join(projectDir, ".pi", "settings.json") : globalSettingsFile;
  if (projectDir) mkdirSync(dirname(settingsPath), { recursive: true });
  const settings = readSettingsRecord(settingsPath);
  if (provider && modelId) { settings.defaultProvider = provider; settings.defaultModel = modelId; }
  else { delete settings.defaultProvider; delete settings.defaultModel; }
  if (projectDir) mkdirSync(dirname(settingsPath), { recursive: true });
  writeJsonAtomic(settingsPath, settings);
}

export function hasEnabledCapabilityModels(kinds: UiModelCapabilityKind[] = [...capabilityKinds], projectDir?: string): boolean {
  return enabledCapabilityKinds(kinds, projectDir).length > 0;
}

export function enabledCapabilityKinds<Kind extends UiModelCapabilityKind>(kinds: readonly Kind[], projectDir?: string): Kind[];
export function enabledCapabilityKinds(kinds?: readonly UiModelCapabilityKind[], projectDir?: string): UiModelCapabilityKind[];
export function enabledCapabilityKinds(
  kinds: readonly UiModelCapabilityKind[] = [...capabilityKinds],
  projectDir?: string
): UiModelCapabilityKind[] {
  try {
    const groups = readModelsConfig(projectDir).capabilityModels;
    const projectSettings = projectDir ? readProjectRuntimeSettings(projectDir) : undefined;
    return kinds.filter((kind) =>
      (!projectSettings || isCapabilityToolEnabledInProject(projectSettings, kind))
      && groups[kind].models.some((model) => model.id.trim().length > 0)
    );
  } catch (error) {
    console.warn(`Could not inspect capability models: ${error instanceof Error ? error.message : String(error)}`);
    return [];
  }
}

export function saveProviderConfig(input: SaveProviderInput, targetPath = globalModelsFile, projectDir?: string): UiModelsConfig {
  const providerName = normalizeProviderName(input.name);
  const api = input.api.trim();
  const baseUrl = input.baseUrl.trim();
  const apiKeyInput = input.apiKey.trim();
  const models = input.models
    .map((model) => ({
      id: model.id.trim(),
      name: model.name.trim(),
      api: model.api.trim(),
      baseUrl: model.baseUrl.trim(),
      reasoning: model.reasoning,
      reasoningMode: model.reasoningMode,
      visionMode: model.visionMode,
      thinkingCompat: model.reasoning ? normalizeThinkingCompatFormat(model.thinkingCompat) : "",
      thinkingLevelMap: model.reasoning ? normalizeThinkingLevelMap(model.thinkingLevelMap) : {},
      developerRoleMode: normalizeDeveloperRoleMode(model.developerRoleMode),
      maxTokensField: normalizeMaxTokensField(model.maxTokensField),
      sessionAffinityFormat: normalizeSessionAffinityFormat(model.sessionAffinityFormat),
      strictTools: model.strictTools === true,
      input: normalizeModelInput(model.input),
      cost: model.cost,
      contextWindow: normalizeOptionalNumber(model.contextWindow),
      inputTokenLimit: normalizeOptionalNumber(model.inputTokenLimit ?? null),
      maxTokens: normalizeOptionalNumber(model.maxTokens)
    }))
    .filter((model) => model.id);

  if (!providerName) throw new Error("provider 名称不能为空");
  if (!baseUrl) throw new Error("baseUrl 不能为空");
  if (!supportedApis.has(api)) throw new Error(`api 必须是 ${Array.from(supportedApis).join(" / ")}`);
  if (input.profile && !providerProfiles.some(profile => profile.id === input.profile)) throw new Error("未知供应商模板");

  const config = readRawModelsConfigFile(targetPath) as unknown as ModelsConfigFile;
  const originalName = input.originalName ? normalizeProviderName(input.originalName) : providerName;
  if (originalName !== providerName && Object.hasOwn(config.providers, providerName)) throw new Error("供应商 ID 已存在，请使用其它 ID");
  const existing = originalName ? config.providers[originalName] : undefined;
  const inheritedApiKey = readRuntimeModelProviders(projectDir).providers[originalName]?.apiKey;
  const apiKey = apiKeyInput || existing?.apiKey || inheritedApiKey || "";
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
    compat: mergeProviderCompat(existing?.compat, input.supportsDeveloperRole, input.developerRoleMode),
    models: [
      ...models.map((model) => {
        const previous = existingModels.get(model.id);
        if (previous?.type && previous.type !== "chat") throw new Error(`模型 ID 已用于 ${previous.type}：${model.id}`);
        return mergeStoredModel(previous, model, model.api || api);
      }),
      ...(existing?.models ?? []).filter(model => model.type && model.type !== "chat")
    ]
  };

  const profiles = { ...config.pinory?.providerProfiles };
  profiles[providerName] = input.profile ?? profiles[originalName] ?? profiles[providerName] ?? providerProfile({ baseUrl, api }).id;
  if (originalName !== providerName) delete profiles[originalName];
  const preferences = { ...config.pinory?.chatModelPreferences };
  preferences[providerName] = Object.fromEntries(models.map(model => [model.id, {
    inputTokenLimit: model.inputTokenLimit,
    ...(model.reasoningMode ? { reasoningMode: capabilityMode(model.reasoningMode) } : {}),
    ...(model.visionMode ? { visionMode: capabilityMode(model.visionMode) } : {})
  }]));
  if (originalName !== providerName) delete preferences[originalName];
  config.pinory = { ...config.pinory, providerProfiles: profiles, chatModelPreferences: preferences };
  if (originalName !== providerName) {
    for (const group of Object.values(config.pinory.capabilityModels ?? {})) {
      for (const model of group.models ?? []) if (model.provider === originalName) model.provider = providerName;
      if (group.defaultModel?.startsWith(originalName + "/")) group.defaultModel = providerName + group.defaultModel.slice(originalName.length);
    }
  }
  writeModelsConfigFile(config, targetPath);
  const settingsPath = projectDir && targetPath !== globalModelsFile ? join(projectDir, ".pi", "settings.json") : targetPath === globalModelsFile ? globalSettingsFile : resourceSettingsFile;
  const selected = readDefaultChatModelFromSettings(settingsPath);
  if (selected?.provider === originalName && (originalName !== providerName || !models.some(model => model.id === selected.modelId))) {
    if (models.some(model => model.id === selected.modelId)) saveDefaultChatModel(providerName, selected.modelId, targetPath !== globalModelsFile ? projectDir : undefined);
    else saveDefaultChatModel('', '', targetPath !== globalModelsFile ? projectDir : undefined);
  }
  return readModelsConfig(projectDir, targetPath !== globalModelsFile ? "project" : "global");
}

export function saveCapabilityModelsConfig(input: SaveCapabilityModelsInput, targetPath = globalModelsFile, projectDir?: string): UiModelsConfig {
  assertCapabilityModelProtocols(input.capabilityModels);
  const config = readRawModelsConfigFile(targetPath);
  const previous = isRecord(config.pinory) ? config.pinory : {};
  const nextGroups = fromUiCapabilityGroups(input.capabilityModels, previous.capabilityModels);
  if (projectDir && targetPath !== globalModelsFile) {
    const currentEffective = readModelsConfig(projectDir).capabilityModels;
    const globalGroups = readModelsConfig().capabilityModels;
    const localGroups = isRecord(previous.capabilityModels) ? { ...previous.capabilityModels } : {};
    for (const kind of capabilityKinds) {
      const requested = input.capabilityModels[kind];
      if (JSON.stringify(requested) === JSON.stringify(currentEffective[kind])) continue;
      if (JSON.stringify(requested) === JSON.stringify(globalGroups[kind])) delete localGroups[kind];
      else localGroups[kind] = nextGroups[kind];
    }
    config.pinory = { ...previous, capabilityConfigVersion: 2, capabilityModels: localGroups };
  } else {
    config.pinory = { ...previous, capabilityConfigVersion: 2, capabilityModels: nextGroups };
  }
  writeModelsConfigFile(config, targetPath);
  return readModelsConfig(projectDir, targetPath !== globalModelsFile ? "project" : "global");
}

export function deleteProviderConfig(name: string, targetPath = globalModelsFile, projectDir?: string): UiModelsConfig {
  if (!name.trim()) throw new Error("供应商名称不能为空");
  const config = readRawModelsConfigFile(targetPath);
  if (!Object.hasOwn(config.providers, name)) throw new Error(`供应商不存在：${name}`);
  const settingsPath = projectDir && targetPath !== globalModelsFile ? join(projectDir, ".pi", "settings.json") : targetPath === globalModelsFile ? globalSettingsFile : resourceSettingsFile;
  const defaultChatModel = readDefaultChatModelFromSettings(settingsPath);
  delete config.providers[name];
  const pinory = isRecord(config.pinory) ? config.pinory : undefined;
  if (isRecord(pinory?.providerProfiles)) delete pinory.providerProfiles[name];
  if (isRecord(pinory?.chatModelPreferences)) delete pinory.chatModelPreferences[name];
  for (const group of Object.values(isRecord(pinory?.capabilityModels) ? pinory.capabilityModels : {})) {
    if (!isRecord(group)) continue;
    if (Array.isArray(group.models)) group.models = group.models.filter(model => !isRecord(model) || model.provider !== name);
    if (typeof group.defaultModel === "string" && group.defaultModel.startsWith(`${name}/`)) group.defaultModel = "";
  }
  writeModelsConfigFile(config, targetPath);
  if (defaultChatModel?.provider === name) {
    const remaining = readModelsConfig(projectDir, targetPath !== globalModelsFile ? "project" : "global");
    if (!remaining.providers.some(provider => provider.name === name && provider.models.some(model => model.id === defaultChatModel.modelId))) {
      saveDefaultChatModel('', '', targetPath !== globalModelsFile ? projectDir : undefined);
    }
  }
  return readModelsConfig(projectDir, targetPath !== globalModelsFile ? "project" : "global");
}

export function assertCapabilityModelProtocols(groups: UiModelCapabilityGroups): void {
  for (const kind of capabilityKinds) {
    for (const model of groups[kind]?.models ?? []) {
      if (!model.id.trim()) continue;
      const api = normalizeCapabilityModelApi(kind, model.api);
      if (!isSupportedCapabilityProtocol(kind, api)) throw new Error(
        `${capabilityKindLabel(kind)}模型 ${model.name.trim() || model.id.trim()} 的协议 ${api} 没有已注册执行器；可用协议：${supportedCapabilityProtocolIds(kind).join(" / ")}`
      );
      readCapabilityModelDetails(model as unknown as Record<string, unknown>);
      for (const [name, value] of Object.entries({ timeoutMs: model.timeoutMs, dimensions: model.dimensions })) {
        if (value !== null && value !== undefined && (!Number.isSafeInteger(value) || value <= 0)) throw new Error(`${name} 必须是正整数`);
      }
      if (kind === "imageGeneration" || kind === "videoGeneration") {
        const allowed = mediaProtocolCapabilities(api).operations;
        if (model.capabilities?.operations?.some((operation) => !allowed.includes(operation as typeof allowed[number]))) throw new Error(`协议 ${api} 不支持所选输入用途`);
      }
    }
  }
}

export async function fetchProviderModelCatalog(baseUrlInput: string, apiKeyInput: string, apiInput = "openai-completions") {
  const baseUrl = baseUrlInput.trim();
  if (!baseUrl) throw new Error('baseUrl 不能为空');
  const apiKey = resolveTemplateConfigValue(apiKeyInput.trim()) ?? '', api = apiInput.trim();
  const catalog = await fetchAdapterModelCatalog(baseUrl, apiKey, api);
  return catalog ?? fetchChatModelCatalog(baseUrl, apiKey, api, buildModelListHeaders(api, apiKey));
}

export async function fetchProviderModelIds(baseUrlInput: string, apiKeyInput: string, apiInput = "openai-completions"): Promise<string[]> {
  const baseUrl = baseUrlInput.trim().replace(/\/+$/, "");
  const apiKey = resolveTemplateConfigValue(apiKeyInput.trim());
  const api = apiInput.trim();
  if (!baseUrl) throw new Error("baseUrl 不能为空");

  if (api === "google-generative-ai" || api === "google-speech") {
    return fetchGoogleModelIds(baseUrl, apiKey);
  }

  const response = await fetch(buildModelListUrl(baseUrl, api), {
    headers: buildModelListHeaders(api, apiKey)
  });
  if (!response.ok) {
    throw new Error(`拉取模型失败：HTTP ${response.status}`);
  }

  const parsed = (await response.json()) as unknown;
  return extractModelIds(parsed);
}

async function fetchGoogleModelIds(baseUrl: string, apiKey: string | undefined): Promise<string[]> {
  const headers = buildModelListHeaders("google-generative-ai", apiKey);
  const geminiBaseUrl = normalizeGeminiBaseUrl(baseUrl);
  const urls = [
    `${geminiBaseUrl}/v1beta/models`,
    `${geminiBaseUrl}/v1/models`
  ];
  const ids = new Set<string>();
  let firstFailure = "";

  for (const url of urls) {
    try {
      const response = await fetch(url, { headers });
      if (!response.ok) {
        if (!firstFailure) firstFailure = `HTTP ${response.status}`;
        continue;
      }
      for (const id of extractModelIds(await response.json() as unknown)) ids.add(id);
    } catch (error) {
      if (!firstFailure) firstFailure = error instanceof Error ? error.message : String(error);
    }
  }

  if (ids.size === 0) {
    throw new Error(`拉取模型失败：${firstFailure || "没有返回模型"}`);
  }
  return Array.from(ids).sort((a, b) => a.localeCompare(b));
}

function buildModelListUrl(baseUrl: string, api: string): string {
  if (api === "google-generative-ai") {
    const geminiBaseUrl = normalizeGeminiBaseUrl(baseUrl);
    return `${geminiBaseUrl}/v1beta/models`;
  }
  return `${baseUrl}/models`;
}

function normalizeGeminiBaseUrl(baseUrl: string): string {
  return baseUrl.replace(/\/v1beta$/i, "").replace(/\/v1$/i, "");
}

function buildModelListHeaders(api: string, apiKey: string | undefined): HeadersInit | undefined {
  if (!apiKey) return undefined;
  if (api === "google-generative-ai") return { "x-goog-api-key": apiKey };
  return { Authorization: `Bearer ${apiKey}` };
}

export async function testProviderModel(input: TestProviderModelInput): Promise<TestProviderModelResult> {
  const baseUrl = input.baseUrl.trim().replace(/\/+$/, "");
  const apiKey = resolveTemplateConfigValue(input.apiKey.trim());
  const modelId = input.modelId.trim();
  const api = input.api.trim();
  if (!baseUrl) throw new Error("baseUrl 不能为空");
  if (!modelId) throw new Error("模型 ID 不能为空");
  if (!supportedApis.has(api)) throw new Error(`api 必须是 ${Array.from(supportedApis).join(" / ")}`);

  const started = Date.now();
  const testKind = input.testKind ?? (input.strictTools ? 'tools' : 'generation');
  const resultDetails = { testKind, checkedAt: new Date().toISOString() };
  const controller = new AbortController();
  let timedOut = false;
  let status: number | undefined;
  const requestFetch = globalThis.fetch;
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, 30000);
  try {
    const { completeSimple, Type } = await import("@earendil-works/pi-ai/compat");
    const compat = buildModelTestCompat(input);
    const model = {
      id: modelId,
      name: modelId,
      api: api as Api,
      provider: input.provider.trim() || "pinory-model-test",
      baseUrl,
      reasoning: false,
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 128000,
      maxTokens: 64,
      ...(Object.keys(compat).length > 0 ? { compat } : {})
    } as Model<Api>;
    const strictTool = testKind === 'tools'
      ? {
          name: "pinory_model_test",
          description: "Return the requested test value.",
          parameters: Type.Object({ value: Type.String() }, { additionalProperties: false }),
          ...(input.strictTools ? { constrainedSampling: { type: "json_schema", strict: "prefer" } as const } : {})
        }
      : undefined;
    const message = await completeSimple(model, {
      messages: [{
        role: "user",
        content: strictTool
          ? "Call pinory_model_test with value ok. Do not answer with plain text."
          : "Reply exactly: ok",
        timestamp: Date.now()
      }],
      ...(strictTool ? { tools: [strictTool] } : {})
    }, {
      apiKey,
      headers: resolveChatRequestHeaders(resolveModelConnection({ profile: input.profile, baseUrl, api }), apiKey, input.authHeader && apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
      signal: controller.signal,
      ...(api === "google-generative-ai"
        ? { fetch: requestFetch }
        : {
            async fetch(request: RequestInfo | URL, init?: RequestInit) {
              const response = await requestFetch(request, init);
              status = response.status;
              return response;
            }
          }),
      maxTokens: testKind === 'tools' ? 64 : 8,
      maxRetries: 0,
      timeoutMs: 30000,
      onResponse(response) {
        status = response.status;
      }
    });
    const latencyMs = Date.now() - started;
    if (message.stopReason === "error" || message.stopReason === "aborted") {
      const errorMessage = message.errorMessage || (timedOut ? "测试超时（30 秒）" : "模型请求失败");
      status ??= extractHttpStatus(errorMessage);
      return {
        ...resultDetails,
        ok: false,
        status,
        latencyMs,
        message: trimForDisplay(errorMessage)
      };
    }
    const assistantText = message.content
      .filter((item): item is Extract<typeof item, { type: "text" }> => item.type === "text")
      .map((item) => item.text)
      .join(" ");
    const returnedToolCall = message.content.some((item) => item.type === "toolCall" && item.name === strictTool?.name && item.arguments.value === 'ok');
    return {
      ...resultDetails,
      ok: testKind === 'tools' ? returnedToolCall : !!assistantText.trim(),
      status,
      latencyMs,
      message: testKind === 'tools'
        ? returnedToolCall ? `${input.strictTools ? '严格工具请求' : '工具调用'}成功，模型返回了有效参数；未执行工具` : '请求已被接受，但模型没有返回符合测试要求的工具参数'
        : assistantText.trim() ? `文字生成成功：${trimForDisplay(assistantText)}` : '请求已被接受，但没有返回文字内容'
    };
  } catch (error) {
    status ??= extractProviderErrorStatus(error);
    return {
      ...resultDetails,
      ok: false,
      status,
      latencyMs: Date.now() - started,
      message: timedOut ? "测试超时（30 秒）" : error instanceof Error ? trimForDisplay(error.message) : trimForDisplay(String(error))
    };
  } finally {
    clearTimeout(timeout);
  }
}

function extractProviderErrorStatus(error: unknown): number | undefined {
  if (error instanceof Error) {
    const status = extractHttpStatus(error.message);
    if (status !== undefined) return status;
  }
  if (!isRecord(error)) return undefined;
  if (typeof error.status === "number") return error.status;
  const cause = error.cause;
  if (isRecord(cause) && typeof cause.status === "number") return cause.status;
  return cause instanceof Error ? extractHttpStatus(cause.message) : undefined;
}

function extractHttpStatus(value: string): number | undefined {
  const match = value.match(/(?:^|\D)([45]\d{2})(?:\D|$)/);
  return match ? Number(match[1]) : undefined;
}

function buildModelTestCompat(input: TestProviderModelInput): Record<string, unknown> {
  const compat: Record<string, unknown> = { ...chatProtocolDefaults({ profile: input.profile, baseUrl: input.baseUrl, api: input.api }, { id: input.modelId, reasoning: false }).compat };
  if (input.developerRoleMode === "supported") compat.supportsDeveloperRole = true;
  if (input.developerRoleMode === "unsupported") compat.supportsDeveloperRole = false;
  if (input.maxTokensField) compat.maxTokensField = input.maxTokensField;
  if (input.sessionAffinityFormat) compat.sessionAffinityFormat = input.sessionAffinityFormat;
  if (input.strictTools) compat[strictToolCompatKey(input.api)] = true;
  else compat[strictToolCompatKey(input.api)] = false;
  return compat;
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

function readModelsConfigFile(filePath = globalModelsFile): ModelsConfigFile {
  const parsed = readRawModelsConfigFile(filePath);
  const providers = parsed.providers;

  const result: ModelsConfigFile = { providers: {} };
  for (const [providerName, providerConfig] of Object.entries(providers)) {
    if (isRecord(providerConfig)) {
      result.providers[providerName] = normalizeStoredProvider(providerConfig);
    }
  }
  const pinory = normalizeStoredPinory(parsed.pinory);
  if (pinory) result.pinory = pinory;
  return result;
}

function mergeModelsConfig(globalConfig: ModelsConfigFile, projectConfig: ModelsConfigFile): ModelsConfigFile {
  const pinory = mergeConfigValues(globalConfig.pinory, projectConfig.pinory) as StoredPinoryConfig | undefined;
  const providers = { ...globalConfig.providers };
  for (const [name, override] of Object.entries(projectConfig.providers)) {
    const base = providers[name];
    providers[name] = base ? {
      ...base,
      ...override,
      models: override.models ?? base.models,
      compat: mergeConfigValues(base.compat, override.compat) as JsonValue | undefined,
      modelOverrides: mergeConfigValues(base.modelOverrides, override.modelOverrides) as Record<string, JsonValue> | undefined
    } : override;
  }
  return {
    ...globalConfig,
    ...projectConfig,
    providers,
    ...(pinory ? { pinory } : {})
  };
}

function mergeConfigValues(base: unknown, override: unknown): unknown {
  if (!isRecord(base) || !isRecord(override)) return structuredClone(override ?? base);
  const result: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(override)) {
    result[key] = isRecord(result[key]) && isRecord(value) ? mergeConfigValues(result[key], value) : structuredClone(value);
  }
  return result;
}

function readRawModelsConfigFile(filePath = globalModelsFile): Record<string, unknown> & { providers: Record<string, unknown> } {
  if (!existsSync(filePath)) return { providers: {} };
  const parsed = JSON.parse(stripJsonComments(stripBom(readFileSync(filePath, "utf8")))) as unknown;
  if (!isRecord(parsed)) throw new Error("models.json 顶层必须是对象");
  if (!isRecord(parsed.providers)) throw new Error("models.json 缺少 providers 对象");
  const config = { ...parsed, providers: parsed.providers };
  return config;
}

function writeModelsConfigFile(config: ModelsConfigFile | Record<string, unknown>, filePath = globalModelsFile): void {
  if (pathInside(resourcesDir, filePath)) throw new Error("System model configuration is read-only; write the global or project configuration instead");
  mkdirSync(dirname(filePath), { recursive: true });
  writeJsonAtomic(filePath, config);
}

function toUiProvider(providerName: string, providerConfig: StoredProviderConfig, profile?: string, preferences?: NonNullable<StoredPinoryConfig['chatModelPreferences']>[string]): UiModelConfigProvider {
  const connection = { ...providerConfig, name: providerName, profile, baseUrl: providerConfig.baseUrl ?? '' };
  let key = '';
  try { key = resolveTemplateConfigValue(providerConfig.apiKey ?? '') ?? ''; } catch { /* Command credentials are resolved by the runtime only. */ }
  return {
    profile,
    name: providerName,
    displayName: providerConfig.name ?? providerName,
    baseUrl: providerConfig.baseUrl ?? "",
    api: providerConfig.api ?? "openai-completions",
    apiKey: providerConfig.apiKey ?? "",
    authHeader: providerConfig.authHeader ?? false,
    supportsDeveloperRole: readSupportsDeveloperRole(providerConfig.compat),
    developerRoleMode: readDeveloperRoleMode(providerConfig.compat),
    ...(providerConfig.modelOverrides ? { modelOverrides: providerConfig.modelOverrides } : {}),
    models: (providerConfig.models ?? []).filter(model => !model.type || model.type === "chat").map((model) => {
      const catalog = readChatModelMetadata(resolveModelConnection(connection, model), model.id, key);
      const reasoningMode = preferences?.[model.id]?.reasoningMode ?? (model.reasoning === undefined ? 'auto' : model.reasoning ? 'supported' : 'unsupported');
      const visionMode = preferences?.[model.id]?.visionMode ?? (model.input === undefined ? 'auto' : model.input.includes('image') ? 'supported' : 'unsupported');
      const reasoning = resolveCapability(reasoningMode, catalog?.reasoning) === true;
      const vision = resolveCapability(visionMode, catalog?.vision) === true;
      return {
      id: model.id,
      name: model.name ?? "",
      api: model.api ?? "",
      baseUrl: model.baseUrl ?? "",
      reasoning, reasoningMode, visionMode, catalog,
      thinkingCompat: readThinkingCompatFormat(model.compat),
      thinkingLevelMap: readThinkingLevelMap(model.thinkingLevelMap),
      developerRoleMode: readDeveloperRoleMode(model.compat),
      maxTokensField: readMaxTokensField(model.compat),
      sessionAffinityFormat: readSessionAffinityFormat(model.compat),
      strictTools: resolveModelStrictToolSupport(model.api ?? providerConfig.api, model.compat, providerConfig.compat),
      input: vision ? ['text', 'image'] : ['text'],
      cost: readUiModelCost(model.cost),
      inputTokenLimit: preferences?.[model.id]?.inputTokenLimit ?? null,
      contextWindow: model.contextWindow ?? null,
      maxTokens: model.maxTokens ?? null
    }; })
  };
}

function emptyCapabilityGroups(): UiModelCapabilityGroups {
  return {
    embedding: emptyCapabilityGroup(),
    imageGeneration: emptyCapabilityGroup(),
    videoGeneration: emptyCapabilityGroup(),
    textToSpeech: emptyCapabilityGroup(),
    speechToText: emptyCapabilityGroup()
  };
}

function emptyCapabilityGroup(): UiCapabilityModelGroup {
  return {
    defaultModel: "",
    models: []
  };
}

function toUiCapabilityGroups(value: Partial<Record<UiModelCapabilityKind, StoredCapabilityModelGroup>> | undefined, config?: ModelsConfigFile): UiModelCapabilityGroups {
  const result = emptyCapabilityGroups();
  for (const kind of capabilityKinds) {
    const group = value?.[kind];
    if (!group) continue;
    const models = (group.models ?? [])
      .map((model) => toUiCapabilityModel(kind, model))
      .filter((model) => model.id.trim());
    const modelKeys = new Set(models.map((model) => capabilityModelKey(model)));
    for (const model of models) if (model.protocolMode === "auto" && config) {
      const provider = config.providers[model.provider];
      const previousApi = model.api;
      if (provider) model.api = recommendedCapabilityApi(kind, {
        baseUrl: provider.baseUrl ?? "", api: provider.api, profile: config.pinory?.providerProfiles?.[model.provider]
      });
      if (model.api !== previousApi) model.catalog = undefined;
      const declaration = provider && providerProfile({ baseUrl: provider.baseUrl ?? "", profile: config.pinory?.providerProfiles?.[model.provider] }).capabilities[kind]?.modelCapabilities;
      if (declaration) model.catalog = structuredClone(declaration);
    }
    result[kind] = {
      defaultModel: group.defaultModel && modelKeys.has(group.defaultModel) ? group.defaultModel : models[0] ? capabilityModelKey(models[0]) : "",
      models
    };
  }
  return result;
}

function toUiCapabilityModel(kind: UiModelCapabilityKind, model: StoredCapabilityModelConfig): UiCapabilityModelConfig {
  const api = normalizeCapabilityModelApi(kind, model.api);
  return {
    id: model.id,
    name: model.name ?? "",
    provider: model.provider ?? "",
    api,
    baseUrl: model.baseUrl ?? "",
    apiKey: model.apiKey ?? "",
    authHeader: model.authHeader ?? false,
    input: normalizeStringList(model.input, defaultCapabilityInput[kind]),
    output: normalizeStringList(model.output, defaultCapabilityOutput[kind]),
    dimensions: model.dimensions ?? null,
    timeoutMs: model.timeoutMs ?? null,
    ...readCapabilityModelDetails(model as unknown as Record<string, unknown>, kind)
  };
}

function fromUiCapabilityGroups(value: UiModelCapabilityGroups, previous?: unknown): Partial<Record<UiModelCapabilityKind, StoredCapabilityModelGroup>> {
  const result: Partial<Record<UiModelCapabilityKind, StoredCapabilityModelGroup>> = {};
  for (const kind of capabilityKinds) {
    const group = value[kind] ?? emptyCapabilityGroup();
    const previousGroup = isRecord(previous) && isRecord(previous[kind]) ? previous[kind] : {};
    const previousModels = Array.isArray(previousGroup.models) ? previousGroup.models.filter(isRecord) : [];
    const models = group.models
      .map((model) => {
        const stored = normalizeCapabilityModelForStore(kind, model);
        const existing = previousModels.find(item => item.id === model.id && (item.provider ?? "") === model.provider);
        return stored ? { ...existing, ...stored } : null;
      })
      .filter((model) => model !== null);
    const modelKeys = new Set(models.map((model) => capabilityModelKey(model)));
    result[kind] = {
      ...previousGroup,
      defaultModel: group.defaultModel && modelKeys.has(group.defaultModel) ? group.defaultModel : models[0] ? capabilityModelKey(models[0]) : undefined,
      models
    };
  }
  return result;
}

function normalizeCapabilityModelForStore(kind: UiModelCapabilityKind, model: UiCapabilityModelConfig): StoredCapabilityModelConfig | null {
  const id = model.id.trim();
  if (!id) return null;
  const provider = model.provider.trim();
  const details = readCapabilityModelDetails(model as unknown as Record<string, unknown>, kind);
  return {
    id,
    name: model.name.trim() || undefined,
    provider: provider || undefined,
    api: normalizeCapabilityModelApi(kind, model.api),
    baseUrl: model.baseUrl.trim() || undefined,
    apiKey: model.apiKey.trim() || undefined,
    authHeader: model.authHeader || undefined,

    input: normalizeStringList(model.input, defaultCapabilityInput[kind]),
    output: normalizeStringList(model.output, defaultCapabilityOutput[kind]),
    dimensions: normalizeOptionalNumber(model.dimensions) ?? undefined,
    timeoutMs: normalizeOptionalNumber(model.timeoutMs) ?? undefined,
    protocolMode: details.protocolMode,
    defaults: details.defaults,
    capabilities: details.capabilities, catalog: details.catalog, transport: details.transport, limits: details.limits
  };
}

function normalizeStoredPinory(value: unknown): StoredPinoryConfig | undefined {
  if (!isRecord(value)) return undefined;
  const capabilityModels = normalizeStoredCapabilityGroups(value.capabilityModels);
  const providerProfiles = readStringRecord(value.providerProfiles);
  const chatModelPreferences = isRecord(value.chatModelPreferences) ? value.chatModelPreferences as StoredPinoryConfig['chatModelPreferences'] : undefined;
  return capabilityModels || providerProfiles || chatModelPreferences ? { capabilityModels, providerProfiles, chatModelPreferences } : undefined;
}

function normalizeStoredCapabilityGroups(value: unknown): Partial<Record<UiModelCapabilityKind, StoredCapabilityModelGroup>> | undefined {
  if (!isRecord(value)) return undefined;
  const result: Partial<Record<UiModelCapabilityKind, StoredCapabilityModelGroup>> = {};
  for (const kind of capabilityKinds) {
    const rawGroup = value[kind];
    if (!isRecord(rawGroup)) continue;
    const models = Array.isArray(rawGroup.models)
      ? rawGroup.models
        .map((model) => (isRecord(model) ? normalizeStoredCapabilityModel(model, kind) : null))
        .filter((model) => model !== null)
      : [];
    result[kind] = {
      defaultModel: readOptionalString(rawGroup.defaultModel),
      models
    };
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

function normalizeStoredCapabilityModel(value: Record<string, unknown>, kind: UiModelCapabilityKind): StoredCapabilityModelConfig | null {
  const id = readOptionalString(value.id);
  if (!id) return null;
  return {
    id,
    name: readOptionalString(value.name),
    provider: readOptionalString(value.provider),
    api: readOptionalString(value.api),
    baseUrl: readOptionalString(value.baseUrl),
    apiKey: readOptionalString(value.apiKey),
    authHeader: typeof value.authHeader === "boolean" ? value.authHeader : undefined,
    enabled: typeof value.enabled === "boolean" ? value.enabled : undefined,
    input: Array.isArray(value.input) ? value.input.filter((item): item is string => typeof item === "string") : undefined,
    output: Array.isArray(value.output) ? value.output.filter((item): item is string => typeof item === "string") : undefined,
    dimensions: readOptionalNumber(value.dimensions),
    timeoutMs: readOptionalNumber(value.timeoutMs),
    ...readCapabilityModelDetails(value, kind)
  };
}

function capabilityModelKey(model: Pick<UiCapabilityModelConfig | StoredCapabilityModelConfig, "provider" | "id">): string {
  const provider = model.provider?.trim() || "custom";
  return `${provider}/${model.id.trim()}`;
}

function normalizeCapabilityModelApi(kind: UiModelCapabilityKind, api: string | undefined): string {
  return api?.trim() || defaultCapabilityProtocols[kind];
}

function capabilityKindLabel(kind: UiModelCapabilityKind): string {
  if (kind === "imageGeneration") return "图片生成";
  if (kind === "videoGeneration") return "视频生成";
  if (kind === "textToSpeech") return "文字转语音";
  if (kind === "speechToText") return "语音转文字";
  return "Embedding";
}

function normalizeStringList(value: string[] | undefined, fallback: string[]): string[] {
  const result = Array.from(new Set((value ?? []).map((item) => item.trim()).filter(Boolean)));
  return result.length > 0 ? result : [...fallback];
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
    type: readOptionalString(value.type),
    name: readOptionalString(value.name),
    api: readOptionalString(value.api),
    baseUrl: readOptionalString(value.baseUrl),
    reasoning: typeof value.reasoning === "boolean" ? value.reasoning : undefined,
    thinkingLevelMap: readJsonValue(value.thinkingLevelMap),
    input: Array.isArray(value.input) ? normalizeModelInput(value.input.filter((item) => typeof item === "string")) : undefined,
    cost: readJsonValue(value.cost),
    contextWindow: readOptionalNumber(value.contextWindow),
    maxTokens: readOptionalNumber(value.maxTokens),
    headers: readStringRecord(value.headers),
    compat: readJsonValue(value.compat)
  };
}

function mergeStoredModel(existing: StoredModelConfig | undefined, input: UiModelConfigModel, api: string): StoredModelConfig {
  return {
    ...existing,
    id: input.id,
    ...(input.name ? { name: input.name } : { name: undefined }),
    ...(input.api ? { api: input.api } : { api: undefined }),
    ...(input.baseUrl ? { baseUrl: input.baseUrl } : { baseUrl: undefined }),
    reasoning: input.reasoningMode === 'auto' ? undefined : input.reasoningMode ? input.reasoningMode === 'supported' : input.reasoning ? true : undefined,
    thinkingLevelMap: Object.keys(input.thinkingLevelMap).length > 0 ? input.thinkingLevelMap : undefined,
    input: input.visionMode === 'auto' ? undefined : input.visionMode ? input.visionMode === 'supported' ? ['text', 'image'] : ['text'] : input.input.length > 0 ? input.input : undefined,
    cost: mergeStoredModelCost(existing?.cost, input.cost),
    contextWindow: input.contextWindow ?? undefined,
    maxTokens: input.maxTokens ?? undefined,
    compat: mergeModelCompat(
      existing?.compat,
      input.thinkingCompat,
      input.developerRoleMode,
      input.maxTokensField,
      input.sessionAffinityFormat,
      input.strictTools,
      api
    )
  };
}

export function readUiModelCost(value: JsonValue | undefined): UiModelCost {
  if (!isRecord(value)) return emptyUiModelCost();
  return {
    input: readNonNegativeNumber(value.input),
    output: readNonNegativeNumber(value.output),
    cacheRead: readNonNegativeNumber(value.cacheRead),
    cacheWrite: readNonNegativeNumber(value.cacheWrite)
  };
}

export function normalizeModelCost(value: UiModelCost | undefined): Record<string, number> | undefined {
  if (!value || !hasModelCost(value)) return undefined;
  return {
    input: normalizeNonNegativeNumber(value.input) ?? 0,
    output: normalizeNonNegativeNumber(value.output) ?? 0,
    cacheRead: normalizeNonNegativeNumber(value.cacheRead) ?? 0,
    cacheWrite: normalizeNonNegativeNumber(value.cacheWrite) ?? 0
  };
}

function mergeStoredModelCost(existing: JsonValue | undefined, input: UiModelCost): JsonValue | undefined {
  const normalized = normalizeModelCost(input);
  if (!normalized) return undefined;
  const existingRecord = isRecord(existing) ? existing : {};
  return { ...existingRecord, ...normalized };
}

function emptyUiModelCost(): UiModelCost {
  return { input: null, output: null, cacheRead: null, cacheWrite: null };
}

function hasModelCost(value: UiModelCost): boolean {
  return [value.input, value.output, value.cacheRead, value.cacheWrite].some((item) => item !== null);
}

function readNonNegativeNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function normalizeNonNegativeNumber(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function normalizeProviderName(value: string): string {
  return value.trim().replace(/\s+/g, "-");
}

function normalizeModelInput(value: string[] | undefined): string[] {
  const allowed = new Set(["text", "image"]);
  const normalized = (value ?? ["text"]).filter((item) => allowed.has(item));
  return normalized.length > 0 ? Array.from(new Set(normalized)) : ["text"];
}

export function normalizeRuntimeModelInput(value: string[] | undefined): string[] {
  return normalizeModelInput(value);
}

export function normalizeThinkingCompatFormat(value: string): UiThinkingCompatFormat {
  return supportedThinkingCompatFormats.has(value) ? value as UiThinkingCompatFormat : "";
}

export function normalizeDeveloperRoleMode(value: string): UiDeveloperRoleMode {
  return value === "supported" || value === "unsupported" ? value : "inherit";
}

export function normalizeMaxTokensField(value: string): UiMaxTokensField {
  return value === "max_completion_tokens" || value === "max_tokens" ? value : "";
}

export function normalizeSessionAffinityFormat(value: string): UiSessionAffinityFormat {
  return value === "openai" || value === "openai-nosession" || value === "openrouter" ? value : "";
}

export function normalizeThinkingLevelMap(value: Record<string, unknown>): UiThinkingLevelMap {
  const allowed = new Set<UiThinkingLevel>(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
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

function readSessionAffinityFormat(value: JsonValue | undefined): UiSessionAffinityFormat {
  if (!isRecord(value)) return "";
  return typeof value.sessionAffinityFormat === "string" ? normalizeSessionAffinityFormat(value.sessionAffinityFormat) : "";
}

export function resolveModelStrictToolSupport(
  api: string | undefined,
  modelCompat: JsonValue | undefined,
  providerCompat: JsonValue | undefined
): boolean {
  const key = strictToolCompatKey(api);
  if (isRecord(modelCompat) && typeof modelCompat[key] === "boolean") {
    return modelCompat[key];
  }
  return isRecord(providerCompat) && providerCompat[key] === true;
}

function mergeModelCompat(
  existing: JsonValue | undefined,
  thinkingCompat: UiThinkingCompatFormat,
  developerRoleMode: UiDeveloperRoleMode,
  maxTokensField: UiMaxTokensField,
  sessionAffinityFormat: UiSessionAffinityFormat,
  strictTools: boolean,
  api: string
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
  if (sessionAffinityFormat) {
    base.sessionAffinityFormat = sessionAffinityFormat;
  } else {
    delete base.sessionAffinityFormat;
  }
  // Strict tool support uses the provider's native protocol field.
  delete base.supportsStrictMode;
  delete base.supportsStrictTools;
  if (strictTools) base[strictToolCompatKey(api)] = true;
  return Object.keys(base).length > 0 ? base as JsonValue : undefined;
}

function strictToolCompatKey(api: string | undefined): "supportsStrictMode" | "supportsStrictTools" {
  return api === "anthropic-messages" ? "supportsStrictTools" : "supportsStrictMode";
}

function readSupportsDeveloperRole(value: JsonValue | undefined): boolean {
  if (!isRecord(value)) return true;
  return typeof value.supportsDeveloperRole === "boolean" ? value.supportsDeveloperRole : true;
}

function mergeProviderCompat(existing: JsonValue | undefined, supportsDeveloperRole: boolean | undefined, mode?: UiDeveloperRoleMode): JsonValue | undefined {
  const base = isRecord(existing) ? { ...existing } : {};
  base.supportsStrictMode = false;
  base.supportsStrictTools = false;
  if (mode === "inherit") delete base.supportsDeveloperRole;
  else if (mode === "supported") base.supportsDeveloperRole = true;
  else if (mode === "unsupported" || supportsDeveloperRole === false) base.supportsDeveloperRole = false;
  else if (supportsDeveloperRole === true) delete base.supportsDeveloperRole;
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
      : isRecord(value) && Array.isArray(value.models)
        ? value.models
      : [];
  const ids = rows
    .map((row) => {
      if (typeof row === "string") return row;
      if (isRecord(row) && typeof row.id === "string") return row.id;
      if (isRecord(row) && typeof row.name === "string") return row.name.replace(/^models\//, "");
      return "";
    })
    .filter(Boolean);
  return Array.from(new Set(ids)).sort((a, b) => a.localeCompare(b));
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

function stripBom(content: string): string {
  return content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
