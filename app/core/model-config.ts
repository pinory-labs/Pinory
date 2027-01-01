import { existsSync,mkdirSync,rmSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { readAccountModels } from './platform/models.ts';
import { controlPlane } from './control-plane/index.ts';
import { dirname,join } from "node:path";
import { capabilityMode,resolveCapability,type CapabilityMode,type ChatModelMetadata } from '../shared/chat-model-capabilities.ts';
import { readCapabilityModelDetails,type CapabilityModelDetails } from "../shared/media-capabilities.ts";
import {
capabilityProtocolKinds,
defaultCapabilityProtocols,
isSupportedCapabilityProtocol,
mediaProtocolCapabilities,
supportedCapabilityProtocolIds
} from "../shared/model-capability-protocols.ts";
import { resolveModelConnection } from '../shared/model-connections.ts';
import { providerProfile,providerProfiles,recommendedCapabilityApi } from "../shared/provider-profiles.ts";
import { modelCatalogReader } from "./model-catalog-cache.ts";
import { readChatModelMetadata } from './chat-model-metadata.ts';
import { readSettingsRecord } from "./extension-settings.ts";
import { writeJsonAtomic } from "./json-file.ts";
import { migrateProjectModelAuth, modelAuthPath, modelCredentialTypes, ProjectModelCredentials } from "./model-credentials.ts";
import { isLiteralProjectModelValue } from "./model-connection-secrets.ts";
import { mergeConfigValues,mergeModelsConfig,readRawModelsConfigFile,writeModelsConfigFile } from "./model-config-storage.ts";
import { resolveTemplateConfigValue,strictToolCompatKey,supportedApis } from "./model-config-values.ts";
import { globalModelsFile,globalSettingsFile,resourceSettingsFile,systemModelsFile } from "./paths.ts";
import { isCapabilityToolEnabledInProject,readProjectRuntimeSettings } from "./project-settings.ts";
import type { JsonValue } from "./types.ts";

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
  connectionUnavailable?: boolean;
  source?: "system" | "global" | "project" | "account";
  credentialSource?: "global";
  profile?: string;
  name: string;
  displayName: string;
  baseUrl: string;
  api: string;
  apiKey: string;
  credentialConfigured?: boolean;
  credentialRevision?: string;
  authHeader: boolean;
  supportsDeveloperRole: boolean;
  developerRoleMode?: UiDeveloperRoleMode;
  models: UiModelConfigModel[];
  modelOverrides?: Record<string, JsonValue>;
};

export type UiModelsConfig = {
  path: string;
  scope: ModelConfigScope;
  scopeMode?: "personal" | "managed";
  activeScope?: ModelConfigScope;
  hasProjectModels?: boolean;
  canEditGlobalModels?: boolean;
  exists: boolean;
  globalPath: string;
  systemPath: string;
  projectPath?: string;
  providers: UiModelConfigProvider[];
  capabilityModels: UiModelCapabilityGroups;
  projectDisabledCapabilityTools: string[];
  defaultChatModel?: { provider: string; modelId: string } | null;
};

// Native discovery is a first-run convenience, not a second catalog for an
// independent project. An explicitly saved empty catalog is a real choice.
export function requiresModelDeclaration(config: Pick<UiModelsConfig, "scope" | "scopeMode" | "hasProjectModels">) {
  return config.scopeMode === "managed" || config.scope === "project" && config.hasProjectModels === true;
}

export type UiModelCapabilityKind = typeof capabilityKinds[number];

export type UiCapabilityModelConfig = CapabilityModelDetails & {
  id: string;
  name: string;
  provider: string;
  api: string;
  baseUrl: string;
  apiKey: string;
  credentialConfigured?: boolean;
  clearApiKey?: boolean;
  credentialSource?: "global";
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

export type ModelsConfigFile = {
  providers: Record<string, StoredProviderConfig>;
  pinory?: StoredPinoryConfig;
};

export type StoredPinoryConfig = {
  modelScope?: ModelConfigScope;
  projectModelsConfigured?: boolean;
  capabilityConfigVersion?: number;
  providerProfiles?: Record<string, string>;
  chatModelPreferences?: Record<string, Record<string, ChatModelPreferences>>;
  capabilityModels?: Partial<Record<UiModelCapabilityKind, StoredCapabilityModelGroup>>;
};

type ChatModelPreferences = {
  name?: string;
  reasoningMode?: CapabilityMode;
  visionMode?: CapabilityMode;
  inputTokenLimit?: number | null;
  maxTokens?: number | null;
};

type StoredCapabilityModelGroup = {
  defaultModel?: string;
  models?: StoredCapabilityModelConfig[];
};

type StoredCapabilityModelConfig = CapabilityModelDetails & {
  connectionId?: string;
  connectionUnavailable?: boolean;
  id: string;
  name?: string;
  provider?: string;
  api?: string;
  baseUrl?: string;
  apiKey?: string;
  credentialSource?: "global";
  authHeader?: boolean;
  enabled?: boolean;
  input?: string[];
  output?: string[];
  dimensions?: number;
  timeoutMs?: number;
};

type StoredProviderConfig = {
  connectionId?: string;
  authConnectionId?: string;
  connectionUnavailable?: boolean;
  requiresAuth?: boolean;
  name?: string;
  baseUrl?: string;
  apiKey?: string;
  credentialRevision?: string;
  credentialSource?: "global";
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
  capabilityModels?: UiModelCapabilityGroups;
  profile?: string;
  originalName?: string;
  name: string;
  displayName?: string;
  baseUrl: string;
  api: string;
  apiKey: string;
  clearApiKey?: boolean;
  credentialSource?: "global";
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

function localModelLayer(config: ModelsConfigFile): ModelsConfigFile {
  return { ...config, providers: Object.fromEntries(Object.entries(config.providers).filter(([name]) => !name.startsWith('account_'))) };
}

function readProjectModelState(projectDir: string) {
  const path = projectModelsFile(projectDir);
  const raw = readRawModelsConfigFile(path);
  migrateProjectModelAuth(projectDir);
  const pinory = isRecord(raw.pinory) ? raw.pinory : {};
  const settingsPath = join(projectDir, '.pi', 'settings.json');
  const settings = readSettingsRecord(settingsPath);
  const localDefault = typeof settings.defaultProvider === 'string' && !settings.defaultProvider.startsWith('account_');
  const routing = isRecord(settings.pinory) && isRecord(settings.pinory.modelRouting);
  const hasProjectModels = pinory.projectModelsConfigured === true || localDefault || routing || Object.keys(raw.providers).some(name => !name.startsWith('account_'))
    || Object.values(isRecord(pinory.capabilityModels) ? pinory.capabilityModels : {}).some(group =>
      isRecord(group) && (group.defaultModel || Array.isArray(group.models) && group.models.length));
  const managed = controlPlane().identity.managed;
  const activeScope: ModelConfigScope = managed ? 'project'
    : pinory.modelScope === 'project' || pinory.modelScope === 'global'
      ? pinory.modelScope : hasProjectModels ? 'project' : 'global';
  return { path, raw, pinory, settingsPath, settings, localDefault, routing, hasProjectModels, activeScope, managed };
}

export function activeModelScope(projectDir: string): ModelConfigScope {
  return readProjectModelState(projectDir).activeScope;
}

export function modelOwnerOptions(projectDir?: string) {
  if (projectDir) migrateProjectModelAuth(projectDir);
  return {
    authPath: modelAuthPath(projectDir), modelsPath: null,
    allowModelNetwork: false, refreshOnCreate: false
  };
}

export function modelRuntimeOptions(projectDir?: string, scope: ModelConfigScope = projectDir ? activeModelScope(projectDir) : 'global') {
  if (!projectDir || scope === "global" && !controlPlane().identity.managed) {
    readRawModelsConfigFile(globalModelsFile);
    return { ...modelOwnerOptions(), modelsPath: globalModelsFile };
  }
  const options = modelOwnerOptions(projectDir);
  if (controlPlane().identity.managed || !existsSync(modelAuthPath())) return options;
  const inherited = () => {
    const state = readProjectModelState(projectDir);
    if (state.managed) return new Set<string>();
    const local = state.hasProjectModels ? parseModelsConfig(state.raw) : projectModelBaseline(false);
    const connections = new ProjectConnections(!state.hasProjectModels);
    return new Set(Object.entries(local.providers)
      .filter(([name, item]) => item.credentialSource === "global" && !connections.provider(name, item).connectionUnavailable)
      .map(([name]) => name));
  };
  return { ...options, credentials: new ProjectModelCredentials(projectDir, inherited) };
}

export function migrateModelCredentials(projectDir?: string) {
  if (projectDir) {
    readRawModelsConfigFile(projectModelsFile(projectDir));
    migrateProjectModelAuth(projectDir, true);
  } else {
    readRawModelsConfigFile(systemModelsFile);
    readRawModelsConfigFile(globalModelsFile);
  }
}

/** A project login replaces the reference, including after the user signs out again. */
export function useProjectModelLogin(projectDir: string, name: string) {
  const { path, raw, activeScope } = readProjectModelState(projectDir);
  if (activeScope !== "project") throw new Error("模型配置范围已变化，请刷新后重新登录");
  const provider = raw.providers[name];
  if (!isRecord(provider)) return;
  delete provider.credentialSource;
  provider.connectionId ??= randomUUID();
  provider.authConnectionId = provider.connectionId;
  delete provider.apiKey;
  provider.requiresAuth = true;
  writeModelsConfigFile(raw, path);
}

export function selectModelScope(projectDir: string, scope: ModelConfigScope) {
  const { path, raw, managed } = readProjectModelState(projectDir);
  if (scope === 'global') {
    if (managed) throw new Error("账号托管模式只能保存当前项目的模型配置");
    return resetProjectModels(projectDir);
  }
  const settings = prepareProjectModelWrite(raw as unknown as ModelsConfigFile, projectDir);
  writeModelConfiguration(raw, path, settings);
}

export function resetProjectModels(projectDir: string) {
  const { path, raw, pinory, localDefault, routing, settings, managed } = readProjectModelState(projectDir);
  const credentials = modelCredentialTypes(modelAuthPath(projectDir));
  const owned = [...credentials.keys()];
  raw.providers = Object.fromEntries(Object.entries(raw.providers).filter(([name]) => name.startsWith("account_")));
  delete pinory.providerProfiles;
  delete pinory.capabilityModels;
  delete pinory.capabilityConfigVersion;
  delete pinory.projectModelsConfigured;
  if (isRecord(pinory.chatModelPreferences)) {
    pinory.chatModelPreferences = Object.fromEntries(Object.entries(pinory.chatModelPreferences).filter(([name]) => name.startsWith('account_')));
  }
  raw.pinory = { ...pinory, modelScope: managed ? 'project' : 'global' };
  const remaining = { ...settings };
  if (localDefault) { delete remaining.defaultProvider; delete remaining.defaultModel; }
  if (routing && isRecord(settings.pinory)) {
    const { modelRouting, ...other } = settings.pinory;
    remaining.pinory = other;
  }
  writeModelConfiguration(raw, path, localDefault || routing ? remaining : undefined);
  if (owned.length) return removeModelLogins(projectDir, owned);
}

async function removeModelLogins(projectDir: string, names: string[]) {
  const { ModelRuntime } = await import("@earendil-works/pi-coding-agent");
  const owner = await ModelRuntime.create({ ...modelOwnerOptions(projectDir), modelsPath: null });
  for (const name of names) await owner.logout(name);
}

/** Assign opaque identities only when a project first commits a reference. A read or preview never mutates the owner. */
function globalConnectionDefinitions(commit: boolean) {
  const raw = readRawModelsConfigFile(globalModelsFile);
  if (commit) {
    let changed = false;
    const identify = (item: unknown) => {
      if (isRecord(item) && !readOptionalString(item.connectionId)) {
        item.connectionId = randomUUID();
        changed = true;
      }
    };
    for (const [name, provider] of Object.entries(raw.providers)) if (!name.startsWith("account_")) identify(provider);
    const groups = isRecord(raw.pinory) && raw.pinory.capabilityModels;
    if (isRecord(groups)) for (const group of Object.values(groups))
      if (isRecord(group) && Array.isArray(group.models)) group.models.forEach(identify);
    if (changed) writeModelsConfigFile(raw);
  }
  return parseModelsConfig(raw);
}

function publicOverrides(value: StoredProviderConfig["modelOverrides"]) {
  return value && Object.fromEntries(Object.entries(value).map(([id, entry]) => {
    if (!isRecord(entry)) return [id, entry];
    const { headers, apiKey, ...rest } = entry;
    return [id, rest as JsonValue];
  }));
}

class ProjectConnections {
  private readonly owner: ModelsConfigFile;
  private readonly preview: boolean;
  constructor(preview: boolean) {
    this.preview = preview;
    this.owner = controlPlane().identity.managed ? { providers: {} } : localModelLayer(readModelsConfigFile(globalModelsFile));
  }

  private matches(item: { connectionId?: string }, owner?: { connectionId?: string }) {
    return Boolean(owner && (this.preview || item.connectionId && item.connectionId === owner.connectionId));
  }

  provider(name: string, item: StoredProviderConfig): StoredProviderConfig {
    const owner = this.owner.providers[name];
    const unavailable = { ...item, connectionUnavailable: true, apiKey: undefined, headers: undefined };
    if (!owner || !this.matches(item, owner) || item.baseUrl !== owner.baseUrl || item.api !== owner.api
      || !!item.authHeader !== !!owner.authHeader || item.headers || item.apiKey) return unavailable;
    const models = new Map(owner.models?.map(model => [model.id, model]));
    for (const model of item.models ?? []) {
      const original = models.get(model.id);
      if (!original || model.headers || (model.baseUrl || item.baseUrl) !== (original.baseUrl || owner.baseUrl)
        || (model.api || item.api) !== (original.api || owner.api)) return unavailable;
    }
    for (const [id, override] of Object.entries(item.modelOverrides ?? {})) {
      if (!isRecord(override)) continue;
      const base = owner.modelOverrides?.[id];
      if (override.headers || override.apiKey || ["api", "baseUrl", "authHeader"].some(key =>
        override[key] !== (isRecord(base) ? base[key] : undefined))) return unavailable;
    }
    const modelOverrides = Object.fromEntries(Object.entries(item.modelOverrides ?? {}).map(([id, override]) => {
      const original = owner.modelOverrides?.[id];
      return [id, isRecord(original) && original.headers && isRecord(override) ? { ...override, headers: original.headers } : override];
    }));
    return { ...item, apiKey: owner.apiKey, credentialRevision: owner.credentialRevision, headers: owner.headers, modelOverrides,
      models: item.models?.map(model => ({ ...model, headers: models.get(model.id)?.headers })) };
  }

  capability(kind: UiModelCapabilityKind, item: StoredCapabilityModelConfig, local: ModelsConfigFile): StoredCapabilityModelConfig {
    const owner = this.owner.pinory?.capabilityModels?.[kind]?.models?.find(model =>
      model.id === item.id && model.provider === item.provider);
    const target = (config: ModelsConfigFile, model: StoredCapabilityModelConfig) => {
      const provider = model.provider && config.providers[model.provider];
      return resolveModelConnection(provider ? { ...provider, profile: config.pinory?.providerProfiles?.[model.provider!],
        baseUrl: provider.baseUrl ?? "" } : undefined, model, kind);
    };
    const from = owner && target(this.owner, owner), to = target(local, item);
    if (!owner || !from || !this.matches(item, owner) || from.api !== to.api || from.baseUrl !== to.baseUrl
      || from.authHeader !== to.authHeader || JSON.stringify(owner.transport) !== JSON.stringify(item.transport))
      return { ...item, apiKey: undefined, connectionUnavailable: true };
    return { ...item, apiKey: owner.apiKey };
  }
}

function resolveModelLayers(selected: ModelsConfigFile, source: ModelConfigScope, modelOwnerId?: string, preview = false) {
  const system = readModelsConfigFile(systemModelsFile);
  let local = mergeModelsConfig(localModelLayer(system), localModelLayer(selected));
  if (source === "project") {
    let connections: ProjectConnections | undefined;
    for (const [name, provider] of Object.entries(local.providers)) {
      if (provider.credentialSource === "global")
        local.providers[name] = (connections ??= new ProjectConnections(preview)).provider(name, provider);
    }
    for (const kind of capabilityKinds) {
      const group = local.pinory?.capabilityModels?.[kind];
      if (!group?.models) continue;
      group.models = group.models.map(model => model.credentialSource === "global"
        ? (connections ??= new ProjectConnections(preview)).capability(kind, model, local) : model);
    }
  }
  const { providers: account, defaultModel: accountDefault } = readAccountModels(modelOwnerId);
  const config = { ...local, providers: { ...local.providers, ...account } };
  const scope: Record<string, NonNullable<UiModelConfigProvider['source']>> = Object.fromEntries(Object.keys(config.providers).map(name => [
    name, Object.hasOwn(account, name) ? 'account' : Object.hasOwn(selected.providers, name) ? source : 'system'
  ]));
  return { config, scope, systemProviders: new Set(Object.keys(system.providers)), accountDefault };
}

/** Use one effective snapshot for model registration and its user-facing settings. */
export function readEffectiveModelConfiguration(projectDir?: string, preview?: ModelConfigScope, modelOwnerId?: string) {
  const project = projectDir ? readProjectModelState(projectDir) : undefined;
  const projectPath = project?.path;
  const activeScope = project?.activeScope ?? 'global';
  const requestedScope = project ? preview ?? activeScope : 'global';
  const scope = project?.managed ? 'project' : requestedScope;
  const selected = scope === 'project' && project
    ? project.hasProjectModels ? parseModelsConfig(project.raw) : projectModelBaseline(project.managed)
    : readModelsConfigFile(globalModelsFile);
  const layers = resolveModelLayers(selected, scope, modelOwnerId, !project?.hasProjectModels);
  const accountPreferences = project ? normalizeStoredPinory(project.pinory)?.chatModelPreferences : undefined;
  const { config } = layers;
  const credentials = new Map<string, ReturnType<typeof modelCredentialTypes>>();
  for (const [name, provider] of Object.entries(config.providers)) {
    if (provider.apiKey || provider.connectionUnavailable || !provider.requiresAuth && !project?.managed) continue;
    const path = modelAuthPath(scope === "project" && provider.credentialSource !== "global" ? projectDir : undefined);
    if (!credentials.has(path)) credentials.set(path, modelCredentialTypes(path));
    const projectAuthTargetChanged = scope === "project" && provider.credentialSource !== "global"
      && provider.authConnectionId && provider.authConnectionId !== provider.connectionId;
    if (projectAuthTargetChanged || !credentials.get(path)!.has(name)) provider.connectionUnavailable = true;
  }
  const targetPath = scope === "project" && projectPath ? projectPath : globalModelsFile;
  const readCatalog = modelCatalogReader();
  const configuredProviders = Object.entries(config.providers).map(([providerName, providerConfig]) => ({
    ...toUiProvider(providerName, providerConfig, readCatalog, layers.scope[providerName] === 'account' ? undefined : config.pinory?.providerProfiles?.[providerName],
      (layers.scope[providerName] === 'account' ? accountPreferences?.[providerName] : undefined) ?? config.pinory?.chatModelPreferences?.[providerName]),
    source: layers.scope[providerName]
  }));
  const projectDefault = project && project.hasProjectModels && scope === 'project' ? defaultChatModel(project.settings) : null;
  const selectedDefault = scope === 'project'
    ? projectDefault ?? (!project?.hasProjectModels ? (!project?.managed ? readDefaultChatModelFromSettings(globalSettingsFile) : null) ?? readDefaultChatModelFromSettings(resourceSettingsFile) : null)
    : readDefaultChatModelFromSettings(globalSettingsFile);
  const chatModelPreferences = [selectedDefault, layers.accountDefault,
    readDefaultChatModelFromSettings(resourceSettingsFile)].filter(model => model !== null);
  const ui: UiModelsConfig = {
    path: targetPath,
    scope,
    scopeMode: project?.managed ? "managed" : "personal",
    activeScope,
    hasProjectModels: project?.hasProjectModels ?? false,
    canEditGlobalModels: Boolean(projectDir && !project?.managed && readProjectRuntimeSettings(projectDir).executionMode === "host-unrestricted"),
    exists: existsSync(targetPath),
    globalPath: globalModelsFile,
    systemPath: systemModelsFile,
    ...(projectPath ? { projectPath } : {}),
    providers: [...configuredProviders].sort((a, b) => a.name.localeCompare(b.name)),
    capabilityModels: toUiCapabilityGroups(config.pinory?.capabilityModels, config),
    // The editor writes a single layer. Never turn a value from another layer into a local override.
    defaultChatModel: selectedDefault,
    projectDisabledCapabilityTools: []
  };
  const defaultChatModelCandidates = selectedDefault && config.providers[selectedDefault.provider]?.connectionUnavailable
    ? [] : [...chatModelPreferences,
      ...configuredProviders.filter(provider => !provider.connectionUnavailable)
        .flatMap(provider => provider.models.map(model => ({ provider: provider.name, modelId: model.id })))];
  return { ...layers, ui, defaultChatModelCandidates };
}

function projectModelBaseline(managed: boolean, commit = false): ModelsConfigFile {
  if (managed) return { providers: {} };
  const global = localModelLayer(globalConnectionDefinitions(commit));
  const stored = modelCredentialTypes(modelAuthPath());
  const providers = Object.fromEntries(Object.entries(global.providers).map(([name, provider]) => {
    const models = provider.models?.map(model => {
      const { headers: _headers, ...publicModel } = model;
      return publicModel;
    });
    const modelOverrides = publicOverrides(provider.modelOverrides);
    const { apiKey: _apiKey, headers: _headers, ...publicProvider } = provider;
    return [name, {
      ...publicProvider,
      requiresAuth: !!(provider.requiresAuth || provider.apiKey || stored.has(name)) || undefined,
      models,
      modelOverrides,
      credentialSource: "global" as const
    }];
  }));
  const capabilityModels = global.pinory?.capabilityModels && Object.fromEntries(
    Object.entries(global.pinory.capabilityModels).map(([kind, group]) => [kind, {
      ...group,
      models: group.models?.map(model => {
        const { apiKey: _apiKey, ...publicModel } = model;
        return { ...publicModel, credentialSource: "global" as const };
      })
    }])
  ) as StoredPinoryConfig["capabilityModels"];
  const chatModelPreferences = global.pinory?.chatModelPreferences && Object.fromEntries(
    Object.entries(global.pinory.chatModelPreferences).filter(([name]) => !name.startsWith("account_"))
  );
  return {
    providers,
    pinory: {
      ...(global.pinory?.providerProfiles ? { providerProfiles: global.pinory.providerProfiles } : {}),
      ...(chatModelPreferences ? { chatModelPreferences } : {}),
      ...(capabilityModels ? { capabilityModels } : {})
    }
  };
}

function prepareProjectModelWrite(config: ModelsConfigFile, projectDir: string): Record<string, unknown> | undefined {
  const state = readProjectModelState(projectDir);
  if (state.managed && state.activeScope !== "project") throw new Error("账号托管模式只能保存当前项目的模型配置");
  let nextSettings: Record<string, unknown> | undefined;
  if (!state.hasProjectModels) {
    const baseline = projectModelBaseline(state.managed, true);
    config.providers = { ...baseline.providers, ...config.providers };
    const existingPinory = isRecord(config.pinory) ? config.pinory : {};
    const baselinePreferences = baseline.pinory?.chatModelPreferences ?? {};
    const existingPreferences = isRecord(existingPinory.chatModelPreferences)
      ? existingPinory.chatModelPreferences as StoredPinoryConfig["chatModelPreferences"] : {};
    config.pinory = {
      ...baseline.pinory,
      ...existingPinory,
      chatModelPreferences: { ...baselinePreferences, ...existingPreferences },
      modelScope: "project",
      projectModelsConfigured: true
    };
    nextSettings = { ...state.settings };
    if (!state.settings.defaultProvider) {
      const defaultModel = (!state.managed ? readDefaultChatModelFromSettings(globalSettingsFile) : null)
        ?? readDefaultChatModelFromSettings(resourceSettingsFile);
      if (defaultModel) {
        nextSettings.defaultProvider = defaultModel.provider;
        nextSettings.defaultModel = defaultModel.modelId;
      }
    }
    if (!state.managed && !state.routing) {
      const globalSettings = readSettingsRecord(globalSettingsFile);
      if (isRecord(globalSettings.pinory) && isRecord(globalSettings.pinory.modelRouting)) {
        nextSettings.pinory = {
          ...(isRecord(nextSettings.pinory) ? nextSettings.pinory : {}),
          modelRouting: globalSettings.pinory.modelRouting
        };
      }
    }
  } else {
    const existingPinory = isRecord(config.pinory) ? config.pinory : {};
    config.pinory = { ...existingPinory, modelScope: "project", projectModelsConfigured: true };
  }
  return nextSettings;
}

function writeModelConfiguration(config: ModelsConfigFile | Record<string, unknown>, targetPath: string,
  projectSettings?: Record<string, unknown>): void {
  if (!projectSettings) return writeModelsConfigFile(config, targetPath);
  const settingsPath = join(dirname(targetPath), "settings.json");
  const previous = existsSync(settingsPath) ? readSettingsRecord(settingsPath) : undefined;
  writeJsonAtomic(settingsPath, projectSettings);
  try { writeModelsConfigFile(config, targetPath); }
  catch (error) {
    if (previous) writeJsonAtomic(settingsPath, previous);
    else rmSync(settingsPath, { force: true });
    throw error;
  }
}

export function readModelsConfig(projectDir?: string, scope?: ModelConfigScope): UiModelsConfig {
  return readEffectiveModelConfiguration(projectDir, scope).ui;
}

export function catalogConnectionKey(projectDir: string, scope: ModelConfigScope, providerId: string,
  baseUrl: string, api: string, kind?: string, modelId?: string) {
  const { config, ui } = readEffectiveModelConfiguration(projectDir, scope);
  const provider = config.providers[providerId];
  const view = ui.providers.find(item => item.name === providerId);
  if (view?.source === "account") throw new Error("账号模型列表由账号系统管理");
  const capability = capabilityKinds.find(item => item === kind);
  const model = capability && config.pinory?.capabilityModels?.[capability]?.models?.find(item =>
    item.id === modelId && (item.provider ?? "") === providerId);
  if (kind && !model || provider?.connectionUnavailable || model?.connectionUnavailable) return "";
  if (model && !model.apiKey && provider?.credentialSource === "global" && model.credentialSource !== "global") return "";
  const target = resolveModelConnection(view && { ...view, apiKey: provider?.apiKey }, model, capability);
  if (target.baseUrl !== baseUrl.trim().replace(/\/+$/, "") || target.api !== api) return "";
  if (model && !model.apiKey && provider?.baseUrl && target.baseUrl !== provider.baseUrl.replace(/\/+$/, ""))
    throw new Error("This media endpoint requires its own API key");
  return resolveTemplateConfigValue(target.apiKey) ?? "";
}

function readDefaultChatModelFromSettings(settingsPath: string): { provider: string; modelId: string } | null {
  return defaultChatModel(readSettingsRecord(settingsPath));
}

function defaultChatModel(value: Record<string, unknown>) {
  return typeof value.defaultProvider === 'string' && typeof value.defaultModel === 'string'
    ? { provider: value.defaultProvider, modelId: value.defaultModel } : null;
}

export function saveDefaultChatModel(provider: string, modelId: string, projectDir?: string): void {
  const config = readModelsConfig(projectDir, projectDir ? 'project' : 'global');
  if (provider && config.providers.find(item => item.name === provider)?.connectionUnavailable)
    throw new Error("请先配置模型连接，再设为默认模型");
  if ((provider || modelId) && !config.providers.some(item => item.name === provider && item.models.some(model => model.id === modelId))) {
    throw new Error('默认聊天模型必须是已保存的模型');
  }
  const settingsPath = projectDir ? join(projectDir, ".pi", "settings.json") : globalSettingsFile;
  const raw = projectDir ? readRawModelsConfigFile(projectModelsFile(projectDir)) : undefined;
  const settings = (projectDir && raw ? prepareProjectModelWrite(raw as unknown as ModelsConfigFile, projectDir) : undefined)
    ?? readSettingsRecord(settingsPath);
  if (provider && modelId) { settings.defaultProvider = provider; settings.defaultModel = modelId; }
  else { delete settings.defaultProvider; delete settings.defaultModel; }
  if (projectDir) mkdirSync(dirname(settingsPath), { recursive: true });
  if (raw && projectDir) writeModelConfiguration(raw, projectModelsFile(projectDir), settings);
  else writeJsonAtomic(settingsPath, settings);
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
  if (providerName.startsWith('account_') || input.originalName && normalizeProviderName(input.originalName).startsWith('account_')) throw new Error('账号模型的连接由账号系统管理');
  const api = input.api.trim();
  const baseUrl = input.baseUrl.trim();
  const apiKeyInput = input.apiKey.trim();
  if (targetPath !== globalModelsFile && apiKeyInput && !isLiteralProjectModelValue(apiKeyInput))
    throw new Error("Project model credentials must be literal values");
  if (input.clearApiKey && apiKeyInput) throw new Error("Choose either to replace or to remove the API key");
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
  const projectSettings = projectDir && targetPath !== globalModelsFile
    ? prepareProjectModelWrite(config, projectDir) : undefined;
  const originalName = input.originalName ? normalizeProviderName(input.originalName) : providerName;
  if (originalName !== providerName && Object.hasOwn(config.providers, providerName)) throw new Error("供应商 ID 已存在，请使用其它 ID");
  const existing = originalName ? config.providers[originalName] : undefined;
  const parentConfig = localModelLayer(readModelsConfigFile(systemModelsFile));
  const parentProvider = parentConfig.providers[providerName];
  const localCompat = mergeProviderCompat(existing?.compat, input.supportsDeveloperRole, input.developerRoleMode, !!parentProvider);
  const effectiveCompat = mergeConfigValues(parentProvider?.compat, localCompat) as JsonValue | undefined;
  const sameEndpoint = existing && existing.baseUrl === baseUrl && existing.api === api
    && Boolean(existing.authHeader) === Boolean(input.authHeader ?? existing.authHeader);
  const sameTarget = sameEndpoint && originalName === providerName;
  const apiKey = input.clearApiKey ? undefined : sameEndpoint && (!apiKeyInput || existing.apiKey === apiKeyInput)
    ? existing.apiKey
    : apiKeyInput || (sameTarget ? existing.apiKey : undefined);
  const inherit = !input.clearApiKey && !apiKey && sameTarget && existing?.credentialSource === "global";
  if (originalName && originalName !== providerName) {
    delete config.providers[originalName];
  }

  const existingModels = new Map((existing?.models ?? []).map((model) => [model.id, sameTarget ? model : { ...model, headers: undefined }]));
  const modelOverrides = { ...(sameTarget ? existing?.modelOverrides : publicOverrides(existing?.modelOverrides)) };
  config.providers[providerName] = {
    ...existing,
    name: input.displayName?.trim() || providerName,
    baseUrl,
    api,
    apiKey,
    requiresAuth: !apiKey && (input.clearApiKey || existing?.requiresAuth || !!existing?.apiKey) || undefined,
    credentialSource: inherit ? "global" : undefined,
    connectionId: targetPath === globalModelsFile ? (sameTarget && existing.connectionId || randomUUID())
      : inherit ? existing?.connectionId : sameTarget ? existing?.connectionId : existing?.authConnectionId ? randomUUID() : undefined,
    authConnectionId: existing?.authConnectionId,
    headers: sameTarget ? existing.headers : undefined,
    authHeader: input.authHeader ?? existing?.authHeader,
    compat: localCompat,
    ...(existing?.modelOverrides || parentProvider?.modelOverrides ? { modelOverrides } : {}),
    models: [
      ...models.map((model) => {
        const previous = existingModels.get(model.id);
        if (previous?.type && previous.type !== "chat") throw new Error(`模型 ID 已用于 ${previous.type}：${model.id}`);
        const modelApi = model.api || api;
        const key = strictToolCompatKey(modelApi);
        const localOverride = modelOverrides[model.id];
        const fixed = strictToolOverride(localOverride, key) ?? strictToolOverride(parentProvider?.modelOverrides?.[model.id], key);
        if (fixed === undefined) return mergeStoredModel(previous, model, modelApi, effectiveCompat);
        if (model.strictTools !== fixed) {
          const record = isRecord(localOverride) ? localOverride : {};
          modelOverrides[model.id] = { ...record, compat: { ...(isRecord(record.compat) ? record.compat : {}), [key]: model.strictTools } };
        }
        // An explicit modelOverrides field takes precedence over the model's own declaration.
        const underlying = resolveModelStrictToolSupport(modelApi, previous?.compat, effectiveCompat);
        return mergeStoredModel(previous, { ...model, strictTools: underlying }, modelApi, effectiveCompat);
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
  if (!sameEndpoint && existing) for (const group of Object.values(config.pinory.capabilityModels ?? {}))
    for (const model of group.models ?? []) if (model.provider === originalName && !model.baseUrl) delete model.apiKey;
  if (input.capabilityModels) applyCapabilityGroups(config, input.capabilityModels);
  if (originalName !== providerName) {
    for (const group of Object.values(config.pinory.capabilityModels ?? {})) {
      for (const model of group.models ?? []) if (model.provider === originalName) model.provider = providerName;
      if (group.defaultModel?.startsWith(originalName + "/")) group.defaultModel = providerName + group.defaultModel.slice(originalName.length);
    }
  }
  // Keep the model definitions even if editing a model changes the authentication target.
  if (projectDir && targetPath !== globalModelsFile) {
    if (inherit && resolveModelLayers(localModelLayer(config), "project").config.providers[providerName]?.connectionUnavailable) {
      const provider = config.providers[providerName]!;
      delete provider.credentialSource;
      delete provider.connectionId;
      provider.requiresAuth = true;
    }
    config.pinory.modelScope = 'project';
    config.pinory.projectModelsConfigured = true;
  }
  writeModelConfiguration(config, targetPath, projectSettings);
  const settingsPath = projectDir && targetPath !== globalModelsFile ? join(projectDir, ".pi", "settings.json") : targetPath === globalModelsFile ? globalSettingsFile : resourceSettingsFile;
  const selected = readDefaultChatModelFromSettings(settingsPath);
  if (selected?.provider === originalName && (originalName !== providerName || !models.some(model => model.id === selected.modelId))) {
    if (models.some(model => model.id === selected.modelId)) saveDefaultChatModel(providerName, selected.modelId, targetPath !== globalModelsFile ? projectDir : undefined);
    else saveDefaultChatModel('', '', targetPath !== globalModelsFile ? projectDir : undefined);
  }
  return readModelsConfig(projectDir, targetPath !== globalModelsFile ? "project" : "global");
}

export function saveAccountModelPreferences(provider: string, models: (ChatModelPreferences & { id: string })[], targetPath: string, projectDir?: string): UiModelsConfig {
  const scope = targetPath === globalModelsFile ? 'global' : 'project';
  const current = readModelsConfig(projectDir, scope).providers.find(item => item.name === provider && item.source === 'account');
  if (!current || models.some(model => !current.models.some(item => item.id === model.id))) throw new Error('账号模型列表已变化，请刷新后再保存');
  const raw = readRawModelsConfigFile(targetPath);
  const pinory = isRecord(raw.pinory) ? raw.pinory : {};
  const preferences = { ...normalizeStoredPinory(pinory)?.chatModelPreferences };
  preferences[provider] = { ...preferences[provider], ...Object.fromEntries(models.map(model => [model.id, {
    ...preferences[provider]?.[model.id],
    ...(model.name !== undefined ? { name: model.name.trim().slice(0, 160) } : {}),
    ...(model.reasoningMode !== undefined ? { reasoningMode: capabilityMode(model.reasoningMode) } : {}),
    ...(model.visionMode !== undefined ? { visionMode: capabilityMode(model.visionMode) } : {}),
    ...(model.inputTokenLimit !== undefined ? { inputTokenLimit: model.inputTokenLimit } : {}),
    ...(model.maxTokens !== undefined ? { maxTokens: model.maxTokens } : {}),
  }])) };
  raw.pinory = { ...pinory, chatModelPreferences: preferences };
  writeModelsConfigFile(raw, targetPath);
  return readModelsConfig(projectDir, scope);
}

export function saveCapabilityModelsConfig(input: SaveCapabilityModelsInput, targetPath = globalModelsFile, projectDir?: string): UiModelsConfig {
  const config = readRawModelsConfigFile(targetPath) as unknown as ModelsConfigFile;
  const projectSettings = projectDir && targetPath !== globalModelsFile
    ? prepareProjectModelWrite(config, projectDir) : undefined;
  applyCapabilityGroups(config, input.capabilityModels);
  if (projectDir && targetPath !== globalModelsFile) config.pinory = {
    ...config.pinory, modelScope: 'project', projectModelsConfigured: true
  };
  if (projectDir && targetPath !== globalModelsFile) resolveModelLayers(localModelLayer(config), "project");
  else mergeModelsConfig(localModelLayer(readModelsConfigFile(systemModelsFile)), localModelLayer(config));
  writeModelConfiguration(config, targetPath, projectSettings);
  return readModelsConfig(projectDir, targetPath !== globalModelsFile ? "project" : "global");
}

function applyCapabilityGroups(config: ModelsConfigFile, groups: UiModelCapabilityGroups) {
  assertCapabilityModelProtocols(groups);
  const previous = config.pinory ?? {};
  const nextGroups = fromUiCapabilityGroups(groups, previous.capabilityModels);
  config.pinory = { ...previous, capabilityConfigVersion: 2, capabilityModels: nextGroups };
}

export function deleteProviderConfig(name: string, targetPath = globalModelsFile, projectDir?: string): UiModelsConfig {
  if (!name.trim()) throw new Error("供应商名称不能为空");
  const config = readRawModelsConfigFile(targetPath);
  const projectSettings = projectDir && targetPath !== globalModelsFile
    ? prepareProjectModelWrite(config as unknown as ModelsConfigFile, projectDir) : undefined;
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
  // Deleting the last local connection must not silently activate a global credential.
  if (projectDir && targetPath !== globalModelsFile) config.pinory = { ...pinory, modelScope: 'project', projectModelsConfigured: true };
  writeModelConfiguration(config, targetPath, projectSettings);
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

function readModelsConfigFile(filePath = globalModelsFile): ModelsConfigFile {
  return parseModelsConfig(readRawModelsConfigFile(filePath));
}

function parseModelsConfig(parsed: ReturnType<typeof readRawModelsConfigFile>): ModelsConfigFile {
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

function toUiProvider(providerName: string, providerConfig: StoredProviderConfig, readCatalog: ReturnType<typeof modelCatalogReader>, profile?: string, preferences?: NonNullable<StoredPinoryConfig['chatModelPreferences']>[string]): UiModelConfigProvider {
  const connection = { ...providerConfig, name: providerName, profile, baseUrl: providerConfig.baseUrl ?? '' };
  let key = '';
  try { key = resolveTemplateConfigValue(providerConfig.apiKey ?? '') ?? ''; } catch { /* Command credentials are resolved by the runtime only. */ }
  return {
    profile,
    name: providerName,
    ...(providerConfig.credentialSource === "global" ? { credentialSource: "global" as const } : {}),
    ...(providerConfig.connectionUnavailable ? { connectionUnavailable: true } : {}),
    displayName: providerConfig.name ?? providerName,
    baseUrl: providerConfig.baseUrl ?? "",
    api: providerConfig.api ?? "openai-completions",
    apiKey: "",
    credentialConfigured: Boolean(providerConfig.apiKey),
    credentialRevision: providerConfig.credentialRevision,
    authHeader: providerConfig.authHeader ?? false,
    supportsDeveloperRole: readSupportsDeveloperRole(providerConfig.compat),
    developerRoleMode: readDeveloperRoleMode(providerConfig.compat),
    ...(providerConfig.modelOverrides ? { modelOverrides: publicOverrides(providerConfig.modelOverrides) } : {}),
    models: (providerConfig.models ?? []).filter(model => !model.type || model.type === "chat").map((model) => {
      const catalog = readChatModelMetadata(resolveModelConnection(connection, model), model.id, key, readCatalog);
      const preference = preferences && Object.hasOwn(preferences, model.id) ? preferences[model.id] : undefined;
      const reasoningMode = preference?.reasoningMode ?? (model.reasoning === undefined ? 'auto' : model.reasoning ? 'supported' : 'unsupported');
      const visionMode = preference?.visionMode ?? (model.input === undefined ? 'auto' : model.input.includes('image') ? 'supported' : 'unsupported');
      const reasoning = resolveCapability(reasoningMode, catalog?.reasoning) === true;
      const vision = resolveCapability(visionMode, catalog?.vision) === true;
      return {
      id: model.id,
      name: preference?.name || model.name || "",
      api: model.api ?? "",
      baseUrl: model.baseUrl ?? "",
      reasoning, reasoningMode, visionMode, catalog,
      thinkingCompat: readThinkingCompatFormat(model.compat),
      thinkingLevelMap: readThinkingLevelMap(model.thinkingLevelMap),
      developerRoleMode: readDeveloperRoleMode(model.compat),
      maxTokensField: readMaxTokensField(model.compat),
      sessionAffinityFormat: readSessionAffinityFormat(model.compat),
      strictTools: strictToolOverride(providerConfig.modelOverrides?.[model.id], strictToolCompatKey(model.api ?? providerConfig.api))
        ?? resolveModelStrictToolSupport(model.api ?? providerConfig.api, model.compat, providerConfig.compat),
      input: vision ? ['text', 'image'] : ['text'],
      cost: readUiModelCost(model.cost),
      inputTokenLimit: preference?.inputTokenLimit ?? null,
      contextWindow: model.contextWindow ?? null,
      maxTokens: preference?.maxTokens ?? model.maxTokens ?? null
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
    ...(model.credentialSource === "global" ? { credentialSource: "global" as const } : {}),
    api,
    baseUrl: model.baseUrl ?? "",
    apiKey: "",
    credentialConfigured: Boolean(model.apiKey),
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
        if (!stored) return null;
        if (stored.apiKey && !isLiteralProjectModelValue(stored.apiKey))
          throw new Error("Media model credentials must be literal values");
        if (model.clearApiKey && stored.apiKey) throw new Error("Choose either to replace or to remove the API key");
        const sameTarget = existing && (existing.baseUrl || undefined) === stored.baseUrl && existing.api === stored.api
          && Boolean(existing.authHeader) === Boolean(stored.authHeader)
          && (existing.protocolMode ?? "manual") === (stored.protocolMode ?? "manual")
          && JSON.stringify(existing.transport) === JSON.stringify(stored.transport);
        const inherit = !model.clearApiKey && sameTarget && existing?.credentialSource === "global" && !stored.apiKey;
        return { ...existing, ...stored, connectionUnavailable: undefined,
          apiKey: !model.clearApiKey ? stored.apiKey || (sameTarget ? readOptionalString(existing?.apiKey) : undefined) : undefined,
          credentialSource: inherit ? "global" as const : undefined,
          connectionId: inherit || !existing?.credentialSource ? readOptionalString(existing?.connectionId) : undefined };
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
  const modelScope = value.modelScope === "global" || value.modelScope === "project" ? value.modelScope : undefined;
  const projectModelsConfigured = value.projectModelsConfigured === true ? true : undefined;
  const capabilityConfigVersion = readOptionalNumber(value.capabilityConfigVersion);
  return capabilityModels || providerProfiles || chatModelPreferences || modelScope || projectModelsConfigured || capabilityConfigVersion
    ? { capabilityModels, providerProfiles, chatModelPreferences, modelScope, projectModelsConfigured, capabilityConfigVersion }
    : undefined;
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
    connectionUnavailable: value.connectionUnavailable === true || undefined,
    connectionId: readOptionalString(value.connectionId),
    name: readOptionalString(value.name),
    provider: readOptionalString(value.provider),
    api: readOptionalString(value.api),
    baseUrl: readOptionalString(value.baseUrl),
    apiKey: readOptionalString(value.apiKey),
    credentialSource: value.credentialSource === "global" ? "global" : undefined,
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
    connectionId: readOptionalString(value.connectionId),
    authConnectionId: readOptionalString(value.authConnectionId),
    requiresAuth: value.requiresAuth === true ? true : undefined,
    name: readOptionalString(value.name),
    baseUrl: readOptionalString(value.baseUrl),
    apiKey: readOptionalString(value.apiKey),
    credentialRevision: readOptionalString(value.credentialRevision),
    credentialSource: value.credentialSource === "global" ? "global" : undefined,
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

function mergeStoredModel(existing: StoredModelConfig | undefined, input: UiModelConfigModel, api: string, providerCompat?: JsonValue): StoredModelConfig {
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
      api,
      providerCompat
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

export function strictToolOverride(override: JsonValue | undefined, key: string): boolean | undefined {
  if (!isRecord(override) || !isRecord(override.compat)) return undefined;
  const value = override.compat[key];
  return typeof value === 'boolean' ? value : undefined;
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
  api: string,
  providerCompat?: JsonValue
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
  const strictKey = strictToolCompatKey(api);
  const providerStrict = isRecord(providerCompat) && providerCompat[strictKey] === true;
  if (strictTools !== providerStrict || (isRecord(existing) && typeof existing[strictKey] === 'boolean')) {
    base[strictKey] = strictTools;
  }
  return Object.keys(base).length > 0 ? base as JsonValue : undefined;
}

function readSupportsDeveloperRole(value: JsonValue | undefined): boolean {
  if (!isRecord(value)) return true;
  return typeof value.supportsDeveloperRole === "boolean" ? value.supportsDeveloperRole : true;
}

function mergeProviderCompat(existing: JsonValue | undefined, supportsDeveloperRole: boolean | undefined, mode: UiDeveloperRoleMode | undefined, inheritsProvider: boolean): JsonValue | undefined {
  const base = isRecord(existing) ? { ...existing } : {};
  if (!inheritsProvider) {
    base.supportsStrictMode ??= false;
    base.supportsStrictTools ??= false;
  }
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
