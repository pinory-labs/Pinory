import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import { agentDir } from "./paths.ts";
import { isSameOrInsideDirectory } from "./path-utils.ts";
import type {
  JsonValue,
  UiMcpServerConfig,
  UiMcpToolConfig,
  UiPluginChannel,
  UiPluginCapabilities,
  UiPluginConfigPanel,
  UiPluginConfigState,
  UiPluginConfigUiHint,
  UiPluginLifecycle,
  UiPluginManifest,
  UiPluginPanel,
  UiPluginProjectService,
  UiPluginSecretProvider,
  UiPluginSecrets,
  UiResolvedPluginSecrets,
  UiPluginServerApi
} from "./types.ts";
import { readSecretAction, readSecretRef } from "./secret-ref.ts";

export type SettingsRecord = Record<string, unknown>;

export type PluginEnableState = {
  globalEnabled: boolean;
  projectEnabled: boolean;
  loadEnabled: boolean;
  globalConfigured: boolean;
  projectConfigured: boolean;
};

export type PluginConfigPatch = {
  path: string;
  targetScope: "global" | "project";
  config: Record<string, JsonValue>;
};

const manifestFileNames = ["plugin.json", "openclaw.plugin.json"];

export function extensionPluginName(extensionPath: string): string {
  const manifest = readPluginManifest(extensionPath);
  if (manifest.id) return manifest.id;
  const name = basename(extensionPath);
  const extension = extname(name);
  return extension ? basename(name, extension) : name;
}

export function readPluginManifest(extensionPath: string): UiPluginManifest {
  const rootPath = pluginRootPath(extensionPath);
  for (const fileName of manifestFileNames) {
    const manifestPath = join(rootPath, fileName);
    if (!existsSync(manifestPath)) continue;
    const raw = readJsonObject(manifestPath);
    const fallbackId = basename(rootPath);
    const id = readNonEmptyString(raw.id) ?? fallbackId;
    return {
      id,
      name: readNonEmptyString(raw.name),
      description: readNonEmptyString(raw.description),
      version: readNonEmptyString(raw.version),
      lifecycle: readPluginLifecycle(raw.lifecycle),
      format: fileName === "openclaw.plugin.json" ? "openclaw" : "plugin",
      manifestPath,
      skills: readStringArray(raw.skills),
      runtimeEntries: readPluginRuntimeEntries(rootPath, fileName, raw),
      projectServices: readProjectServices(raw.projectServices),
      serverApis: readServerApis(raw.serverApis),
      configPanel: readPluginConfigPanel(raw.configPanel),
      uiPanels: readPluginPanels(raw.uiPanels),
      secrets: readPluginSecrets(raw.secrets),
      secretProvider: readPluginSecretProvider(raw.secretProvider),
      mcp: readMcpManifest(raw.mcp),
      channels: readPluginChannels(raw.channels),
      capabilities: readPluginCapabilities(raw.capabilities),
      contracts: readPluginContracts(raw.contracts, raw.capabilities),
      toolMetadata: readPluginToolMetadata(raw.toolMetadata),
      activation: readPluginActivation(raw.activation),
      capabilitySets: readPluginCapabilitySets(raw.capabilitySets),
      configSchema: toJsonValue(raw.configSchema),
      uiHints: readUiHints(raw.uiHints)
    };
  }

  const fallbackId = basename(rootPath);
  return {
    id: fallbackId,
    lifecycle: "lazy",
    format: "none",
    skills: [],
    runtimeEntries: [],
    projectServices: {},
    serverApis: {},
    uiPanels: [],
    secrets: undefined,
    secretProvider: undefined,
    channels: {},
    capabilities: undefined,
    contracts: undefined,
    toolMetadata: {},
    activation: undefined,
    capabilitySets: [],
    uiHints: {}
  };
}

function readPluginSecrets(value: unknown): UiPluginSecrets | undefined {
  if (!isRecord(value) || !Array.isArray(value.permissions)) return undefined;
  const permissions: UiPluginSecrets["permissions"] = [];
  const byRef = new Map<string, UiPluginSecrets["permissions"][number]>();
  for (const item of value.permissions) {
    if (!isRecord(item)) continue;
    const secretRef = readSecretRef(item.secretRef);
    const secretRefConfig = secretRef ? undefined : readSecretRefConfigPath(item.secretRefConfig);
    const secretRefProvider = secretRef || secretRefConfig ? undefined : readSecretRefProvider(item.secretRefProvider);
    if (!secretRef && !secretRefConfig && !secretRefProvider) continue;
    const actions = readStringArray(item.actions).map(readSecretAction).filter((action): action is string => action !== undefined);
    const dedupedActions = [...new Set(actions)];
    if (dedupedActions.length === 0) continue;
    const key = secretRef
      ? `ref:${secretRef.source}:${secretRef.provider}:${secretRef.id}`
      : secretRefConfig
        ? `config:${secretRefConfig}`
        : `provider:${secretRefProvider}`;
    const existing = byRef.get(key);
    if (existing) {
      existing.actions = [...new Set([...existing.actions, ...dedupedActions])];
      continue;
    }
    const permission = secretRef
      ? { secretRef, actions: dedupedActions }
      : secretRefConfig
        ? { secretRefConfig, actions: dedupedActions }
        : { secretRefProvider, actions: dedupedActions };
    byRef.set(key, permission);
    permissions.push(permission);
  }
  return permissions.length > 0 ? { permissions } : undefined;
}

export function resolvePluginSecrets(
  declaration: UiPluginSecrets | undefined,
  config: Record<string, JsonValue>
): UiResolvedPluginSecrets | undefined {
  if (!declaration) return undefined;
  const permissions: UiResolvedPluginSecrets["permissions"] = [];
  const byRef = new Map<string, UiResolvedPluginSecrets["permissions"][number]>();
  for (const permission of declaration.permissions) {
    const secretRef = permission.secretRef
      ?? (permission.secretRefConfig ? readSecretRef(readConfigPathValue(config, permission.secretRefConfig)) : undefined);
    if (!secretRef && !permission.secretRefProvider) continue;
    if (!secretRef) {
      const key = `provider:${permission.secretRefProvider}`;
      const existing = byRef.get(key);
      if (existing) {
        existing.actions = [...new Set([...existing.actions, ...permission.actions])];
        continue;
      }
      const resolved = { provider: permission.secretRefProvider, actions: [...permission.actions] };
      byRef.set(key, resolved);
      permissions.push(resolved);
      continue;
    }
    const key = `${secretRef.source}:${secretRef.provider}:${secretRef.id}`;
    const existing = byRef.get(key);
    if (existing) {
      existing.actions = [...new Set([...existing.actions, ...permission.actions])];
      continue;
    }
    const resolved = { secretRef, actions: [...permission.actions] };
    byRef.set(key, resolved);
    permissions.push(resolved);
  }
  return permissions.length > 0 ? { permissions } : undefined;
}

function readSecretRefConfigPath(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const path = value.trim();
  if (!path || path.length > 256 || !/^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+){0,15}$/.test(path)) return undefined;
  if (path.split(".").some((segment) => segment === "__proto__" || segment === "prototype" || segment === "constructor")) return undefined;
  return path;
}

function readSecretRefProvider(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const provider = value.trim().toLowerCase();
  return provider === "*" || /^[a-z0-9][a-z0-9-]{0,63}$/.test(provider) ? provider : undefined;
}

function readConfigPathValue(config: Record<string, JsonValue>, path: string): unknown {
  let current: unknown = config;
  for (const segment of path.split(".")) {
    if (!isRecord(current) || !Object.prototype.hasOwnProperty.call(current, segment)) return undefined;
    current = current[segment];
  }
  return current;
}

function readPluginSecretProvider(value: unknown): UiPluginSecretProvider | undefined {
  if (!isRecord(value)) return undefined;
  const provider = typeof value.provider === "string" ? value.provider.trim().toLowerCase() : "";
  const entry = readNonEmptyString(value.entry);
  const factory = readNonEmptyString(value.factory);
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/i.test(provider) || !entry || !factory) return undefined;
  return { provider, entry, factory };
}

export function readPluginConfigState(
  projectDir: string,
  pluginId: string,
  manifest?: UiPluginManifest,
  agentDirPath = agentDir
): UiPluginConfigState {
  const globalSettingsPath = join(agentDirPath, "settings.json");
  const projectSettingsPath = join(projectDir, ".pi", "settings.json");
  const systemConfig = readPluginConfigDefaults(manifest?.configSchema);
  const globalConfig = readPluginConfig(readSettingsRecord(globalSettingsPath), pluginId);
  const projectConfig = readPluginConfig(readSettingsRecord(projectSettingsPath), pluginId);
  const globalEffective = deepMergeJson(systemConfig, globalConfig);
  return {
    system: systemConfig,
    global: globalConfig,
    project: projectConfig,
    globalEffective,
    effective: deepMergeJson(globalEffective, projectConfig),
    globalSettingsPath,
    projectSettingsPath
  };
}

export function setPluginEnabled(settings: SettingsRecord, pluginId: string, enabled: boolean): void {
  const entry = ensurePluginEntry(settings, pluginId);
  entry.enabled = enabled;
}

export function setPluginConfig(settings: SettingsRecord, pluginId: string, config: Record<string, JsonValue>): void {
  const entry = ensurePluginEntry(settings, pluginId);
  if (Object.keys(config).length === 0) {
    delete entry.config;
    return;
  }
  entry.config = config;
}

export function isExtensionAllowedByPluginSettings(cwd: string, agentDirPath: string, extensionPath: string): boolean {
  const pluginId = extensionPluginName(extensionPath);
  const state = readPluginEnableState(cwd, agentDirPath, pluginId);
  return state.loadEnabled;
}

export function readPluginEnableState(cwd: string, agentDirPath: string, pluginId: string): PluginEnableState {
  const globalEnabled = readPluginEnabled(readSettingsRecord(join(agentDirPath, "settings.json")), pluginId);
  const projectEnabled = readPluginEnabled(readSettingsRecord(join(cwd, ".pi", "settings.json")), pluginId);
  const loadEnabled = projectEnabled !== undefined ? projectEnabled : globalEnabled === true;
  return {
    globalEnabled: globalEnabled === true,
    projectEnabled: projectEnabled === true,
    loadEnabled,
    globalConfigured: globalEnabled !== undefined,
    projectConfigured: projectEnabled !== undefined
  };
}

export function readPluginSkillPaths(extensionPath: string): string[] {
  const rootPath = pluginRootPath(extensionPath);
  const manifest = readPluginManifest(extensionPath);
  return manifest.skills
    .map((skillPath) => resolve(rootPath, skillPath))
    .filter((skillPath) => isSameOrInsideDirectory(rootPath, skillPath))
    .filter((skillPath) => existsSync(skillPath));
}

export function writePluginConfigPatch(projectDir: string, patch: PluginConfigPatch): void {
  const pluginId = extensionPluginName(patch.path);
  const baseDir = patch.targetScope === "project" ? join(projectDir, ".pi") : agentDir;
  const settingsPath = join(baseDir, "settings.json");
  const settings = readSettingsRecord(settingsPath);
  setPluginConfig(settings, pluginId, normalizePluginConfigPatch(projectDir, patch));
  mkdirSync(baseDir, { recursive: true });
  writeFileSync(settingsPath, `${JSON.stringify(settings, null, 2)}\n`, "utf8");
}

export function normalizePluginConfigPatch(projectDir: string, patch: PluginConfigPatch): Record<string, JsonValue> {
  const pluginId = extensionPluginName(patch.path);
  const manifest = readPluginManifest(patch.path);
  const systemConfig = readPluginConfigDefaults(manifest.configSchema);
  if (patch.targetScope === "global") {
    return diffJsonConfig(systemConfig, patch.config);
  }
  const globalConfig = readPluginConfig(readSettingsRecord(join(agentDir, "settings.json")), pluginId);
  return diffJsonConfig(deepMergeJson(systemConfig, globalConfig), patch.config);
}

export function pluginEntryFromSettings(settings: SettingsRecord, pluginId: string): SettingsRecord {
  const plugins = settings.plugins;
  if (!isRecord(plugins)) return {};
  const entries = plugins.entries;
  if (!isRecord(entries)) return {};
  const entry = entries[pluginId];
  return isRecord(entry) ? entry : {};
}

export function readSettingsRecord(filePath: string): SettingsRecord {
  if (!existsSync(filePath)) return {};
  try {
    const parsed = JSON.parse(stripBom(readFileSync(filePath, "utf8"))) as unknown;
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function pluginRootPath(extensionPath: string): string {
  if (!existsSync(extensionPath)) return extensionPath;
  return statSync(extensionPath).isDirectory() ? extensionPath : dirname(extensionPath);
}

function ensurePluginEntry(settings: SettingsRecord, pluginId: string): SettingsRecord {
  const plugins = isRecord(settings.plugins) ? settings.plugins : {};
  const entries = isRecord(plugins.entries) ? plugins.entries : {};
  const entry = isRecord(entries[pluginId]) ? entries[pluginId] : {};
  entries[pluginId] = entry;
  plugins.entries = entries;
  settings.plugins = plugins;
  return entry;
}

function readPluginEnabled(settings: SettingsRecord, pluginId: string): boolean | undefined {
  const entry = pluginEntryFromSettings(settings, pluginId);
  return typeof entry.enabled === "boolean" ? entry.enabled : undefined;
}

function readPluginConfig(settings: SettingsRecord, pluginId: string): Record<string, JsonValue> {
  const entry = pluginEntryFromSettings(settings, pluginId);
  if (!isRecord(entry.config)) return {};
  return sanitizeJsonObject(entry.config);
}

function readPluginConfigDefaults(schema: JsonValue | undefined): Record<string, JsonValue> {
  if (schema === undefined || !isJsonRecord(schema)) return {};
  return readSchemaDefaults(schema);
}

function readPluginCapabilities(value: unknown): UiPluginCapabilities | undefined {
  if (!isRecord(value)) return undefined;
  const rawContracts = isRecord(value.contracts) ? value.contracts : value;
  const contracts: Record<string, string[]> = {};
  for (const [key, rawValue] of Object.entries(rawContracts)) {
    const values = readStringArray(rawValue);
    if (values.length > 0) contracts[key] = values;
  }
  return Object.keys(contracts).length > 0 ? { contracts } : undefined;
}

function readPluginContracts(value: unknown, legacyCapabilities: unknown): Record<string, string[]> | undefined {
  const direct = readStringListRecord(value);
  if (direct) return direct;
  if (!isRecord(legacyCapabilities)) return undefined;
  return readStringListRecord(isRecord(legacyCapabilities.contracts) ? legacyCapabilities.contracts : legacyCapabilities);
}

function readPluginToolMetadata(value: unknown): UiPluginManifest["toolMetadata"] {
  if (!isRecord(value)) return {};
  const result: UiPluginManifest["toolMetadata"] = {};
  for (const [toolName, rawMetadata] of Object.entries(value)) {
    const name = readNonEmptyString(toolName);
    if (!name || !isRecord(rawMetadata)) continue;
    result[name] = {
      optional: typeof rawMetadata.optional === "boolean" ? rawMetadata.optional : undefined,
      aliases: readStringArray(rawMetadata.aliases),
      authProviders: readStringArray(rawMetadata.authProviders)
    };
  }
  return result;
}

function readPluginActivation(value: unknown): UiPluginManifest["activation"] {
  if (!isRecord(value)) return undefined;
  const onCapabilities = readStringArray(value.onCapabilities)
    .filter((item): item is "provider" | "channel" | "tool" | "hook" => item === "provider" || item === "channel" || item === "tool" || item === "hook");
  const activation = {
    onStartup: typeof value.onStartup === "boolean" ? value.onStartup : undefined,
    onProviders: readStringArray(value.onProviders),
    onAgentHarnesses: readStringArray(value.onAgentHarnesses),
    onCommands: readStringArray(value.onCommands),
    onChannels: readStringArray(value.onChannels),
    onRoutes: readStringArray(value.onRoutes),
    onConfigPaths: readStringArray(value.onConfigPaths),
    onCapabilities
  };
  return Object.values(activation).some((item) => item !== undefined && (!Array.isArray(item) || item.length > 0)) ? activation : undefined;
}

function readPluginCapabilitySets(value: unknown): UiPluginManifest["capabilitySets"] {
  if (!Array.isArray(value)) return [];
  const sets: UiPluginManifest["capabilitySets"] = [];
  const seen = new Set<string>();
  for (const rawSet of value) {
    if (!isRecord(rawSet)) continue;
    const id = typeof rawSet.id === "string" ? normalizeServiceId(rawSet.id) : undefined;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    sets.push({
      id,
      label: readNonEmptyString(rawSet.label),
      description: readNonEmptyString(rawSet.description),
      skills: readStringArray(rawSet.skills),
      mcpServers: readStringArray(rawSet.mcpServers),
      tools: readStringArray(rawSet.tools)
    });
  }
  return sets;
}

function readStringListRecord(value: unknown): Record<string, string[]> | undefined {
  if (!isRecord(value)) return undefined;
  const result: Record<string, string[]> = {};
  for (const [key, rawValue] of Object.entries(value)) {
    const values = readStringArray(rawValue);
    if (key.trim() && values.length > 0) result[key.trim()] = values;
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

function readSchemaDefaults(schema: Record<string, JsonValue>): Record<string, JsonValue> {
  if (Object.prototype.hasOwnProperty.call(schema, "default")) {
    const defaultValue = schema.default;
    return isJsonRecord(defaultValue) ? defaultValue : {};
  }
  const properties = schema.properties;
  if (!isJsonRecord(properties)) return {};

  const result: Record<string, JsonValue> = {};
  for (const [key, childSchema] of Object.entries(properties)) {
    if (!isJsonRecord(childSchema)) continue;
    if (Object.prototype.hasOwnProperty.call(childSchema, "default")) {
      result[key] = childSchema.default;
      continue;
    }
    const nestedDefaults = readSchemaDefaults(childSchema);
    if (Object.keys(nestedDefaults).length > 0) {
      result[key] = nestedDefaults;
    }
  }
  return result;
}

function readJsonObject(filePath: string): SettingsRecord {
  try {
    const parsed = JSON.parse(stripBom(readFileSync(filePath, "utf8"))) as unknown;
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function stripBom(content: string): string {
  return content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
}

function readUiHints(value: unknown): Record<string, UiPluginConfigUiHint> {
  if (!isRecord(value)) return {};
  const result: Record<string, UiPluginConfigUiHint> = {};
  for (const [key, rawHint] of Object.entries(value)) {
    if (!isRecord(rawHint)) continue;
    result[key] = {
      label: readNonEmptyString(rawHint.label),
      help: readNonEmptyString(rawHint.help),
      placeholder: readNonEmptyString(rawHint.placeholder),
      sensitive: typeof rawHint.sensitive === "boolean" ? rawHint.sensitive : undefined,
      advanced: typeof rawHint.advanced === "boolean" ? rawHint.advanced : undefined,
      multiline: typeof rawHint.multiline === "boolean" ? rawHint.multiline : undefined,
      enumLabels: readStringRecord(rawHint.enumLabels),
      itemEnumLabels: readStringRecord(rawHint.itemEnumLabels),
      modelKind: readPluginHintModelKind(rawHint.modelKind)
    };
  }
  return result;
}

function readPluginHintModelKind(value: unknown): UiPluginConfigUiHint["modelKind"] {
  return value === "chat"
    || value === "embedding"
    || value === "imageGeneration"
    || value === "videoGeneration"
    || value === "textToSpeech"
    || value === "speechToText"
    ? value
    : undefined;
}

function readMcpManifest(value: unknown): { servers: Record<string, UiMcpServerConfig> } | undefined {
  if (!isRecord(value) || !isRecord(value.servers)) return undefined;
  const servers: Record<string, UiMcpServerConfig> = {};
  for (const [name, rawServer] of Object.entries(value.servers)) {
    const serverName = normalizeMcpServerName(name);
    if (!serverName || !isRecord(rawServer)) continue;
    const server = readMcpServerConfig(rawServer);
    if (server) servers[serverName] = server;
  }
  return Object.keys(servers).length > 0 ? { servers } : undefined;
}

function readPluginConfigPanel(value: unknown): UiPluginConfigPanel | undefined {
  if (!isRecord(value)) return undefined;
  const entry = readNonEmptyString(value.entry);
  if (!entry) return undefined;
  return {
    entry,
    rpcEntry: readNonEmptyString(value.rpcEntry),
    height: readPositiveNumber(value.height),
    timeoutMs: readPositiveNumber(value.timeoutMs)
  };
}

function readPluginRuntimeEntries(rootPath: string, manifestFileName: string, raw: SettingsRecord): string[] {
  const declaredEntries = readStringArray(raw.runtimeEntries);
  if (declaredEntries.length > 0 || manifestFileName !== "openclaw.plugin.json") return declaredEntries;
  const packagePath = join(rootPath, "package.json");
  if (!existsSync(packagePath)) return [];
  const packageJson = readJsonObject(packagePath);
  const openClaw = isRecord(packageJson.openclaw) ? packageJson.openclaw : undefined;
  return readStringArray(openClaw?.extensions);
}

function readPluginPanels(value: unknown): UiPluginPanel[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const panels: UiPluginPanel[] = [];
  for (const item of value) {
    if (!isRecord(item) || item.placement !== "right") continue;
    const id = typeof item.id === "string" ? normalizeServiceId(item.id) : undefined;
    const label = readNonEmptyString(item.label);
    const entry = readNonEmptyString(item.entry);
    if (!id || !label || !entry || seen.has(id)) continue;
    seen.add(id);
    panels.push({
      placement: "right",
      id,
      label,
      entry,
      icon: readNonEmptyString(item.icon),
      order: readPanelOrder(item.order)
    });
  }
  return panels.sort((left, right) => left.order - right.order || left.label.localeCompare(right.label) || left.id.localeCompare(right.id));
}

function readPanelOrder(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : 0;
}

function readPluginLifecycle(value: unknown): UiPluginLifecycle {
  if (value === "static" || value === "lazy" || value === "project") return value;
  return "lazy";
}

function readProjectServices(value: unknown): Record<string, UiPluginProjectService> {
  if (!isRecord(value)) return {};
  const result: Record<string, UiPluginProjectService> = {};
  for (const [serviceId, rawService] of Object.entries(value)) {
    const normalizedServiceId = normalizeServiceId(serviceId);
    if (!normalizedServiceId || !isRecord(rawService)) continue;
    const entry = readNonEmptyString(rawService.entry);
    const start = readNonEmptyString(rawService.start);
    if (!entry || !start) continue;
    result[normalizedServiceId] = {
      entry,
      start,
      stop: readNonEmptyString(rawService.stop)
    };
  }
  return result;
}

function readServerApis(value: unknown): Record<string, UiPluginServerApi> {
  if (!isRecord(value)) return {};
  const result: Record<string, UiPluginServerApi> = {};
  for (const [apiId, rawApi] of Object.entries(value)) {
    const normalizedApiId = normalizeServiceId(apiId);
    if (!normalizedApiId || !isRecord(rawApi)) continue;
    const entry = readNonEmptyString(rawApi.entry);
    const handler = readNonEmptyString(rawApi.handler);
    if (!entry || !handler) continue;
    result[normalizedApiId] = { entry, handler };
  }
  return result;
}

function readPluginChannels(value: unknown): Record<string, UiPluginChannel> {
  if (!isRecord(value)) return {};
  const result: Record<string, UiPluginChannel> = {};
  for (const [channelId, rawChannel] of Object.entries(value)) {
    const normalizedChannelId = normalizeServiceId(channelId);
    if (!normalizedChannelId || !isRecord(rawChannel)) continue;
    result[normalizedChannelId] = {
      label: readNonEmptyString(rawChannel.label),
      description: readNonEmptyString(rawChannel.description)
    };
  }
  return result;
}

function normalizeServiceId(value: string): string | undefined {
  const normalized = value.trim().replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
  return normalized.length > 0 ? normalized : undefined;
}

function readMcpServerConfig(raw: SettingsRecord): UiMcpServerConfig | undefined {
  const command = readNonEmptyString(raw.command);
  const url = readNonEmptyString(raw.url);
  const transport = readMcpTransport(raw.transport, command, url);
  if (!transport) return undefined;

  if (transport === "stdio") {
    if (!command) return undefined;
    return {
      transport,
      command,
      args: readStringArray(raw.args),
      env: readStringRecord(raw.env),
      cwd: readNonEmptyString(raw.cwd) ?? readNonEmptyString(raw.workingDirectory),
      connectionTimeoutMs: readMcpTimeoutMs(raw.connectionTimeoutMs),
      requestTimeoutMs: readMcpTimeoutMs(raw.requestTimeoutMs),
      toolTimeouts: readMcpTimeoutRecord(raw.toolTimeouts),
      idleTimeoutMs: readMcpTimeoutMs(raw.idleTimeoutMs),
      restartMaxAttempts: readMcpRestartAttempts(raw.restartMaxAttempts),
      restartBackoffMs: readMcpTimeoutMs(raw.restartBackoffMs),
      tools: readMcpTools(raw.tools),
      toolLoading: readMcpToolLoading(raw.toolLoading)
    };
  }

  if (!url) return undefined;
  return {
    transport,
    url,
    headers: readStringRecord(raw.headers),
    connectionTimeoutMs: readMcpTimeoutMs(raw.connectionTimeoutMs),
    requestTimeoutMs: readMcpTimeoutMs(raw.requestTimeoutMs),
    toolTimeouts: readMcpTimeoutRecord(raw.toolTimeouts),
    idleTimeoutMs: readMcpTimeoutMs(raw.idleTimeoutMs),
    restartMaxAttempts: readMcpRestartAttempts(raw.restartMaxAttempts),
    restartBackoffMs: readMcpTimeoutMs(raw.restartBackoffMs),
    tools: readMcpTools(raw.tools),
    toolLoading: readMcpToolLoading(raw.toolLoading)
  };
}

function readMcpToolLoading(value: unknown): UiMcpServerConfig["toolLoading"] {
  return value === "deferred" ? "deferred" : value === "eager" ? "eager" : undefined;
}

function readMcpTools(value: unknown): UiMcpToolConfig[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const tools = value.flatMap((item): UiMcpToolConfig[] => {
    if (!isRecord(item)) return [];
    const name = readNonEmptyString(item.name);
    if (!name) return [];
    return [
      {
        name,
        title: readNonEmptyString(item.title),
        description: readNonEmptyString(item.description),
        inputSchema: toJsonValue(item.inputSchema) ?? { type: "object", properties: {} }
      }
    ];
  });
  return tools.length > 0 ? tools : undefined;
}

function readMcpTransport(value: unknown, command: string | undefined, url: string | undefined): UiMcpServerConfig["transport"] | undefined {
  if (value === "streamable-http") return "streamable-http";
  if (value === "sse") return "sse";
  if (value === "stdio") return "stdio";
  if (command) return "stdio";
  if (url) return "sse";
  return undefined;
}

function normalizeMcpServerName(name: string): string | undefined {
  const normalized = name.trim().replace(/[^a-zA-Z0-9_-]+/g, "_").replace(/^_+|_+$/g, "");
  return normalized.length > 0 ? normalized : undefined;
}

function readStringRecord(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) return undefined;
  const result: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === "string") result[key] = item;
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

function readMcpTimeoutRecord(value: unknown): Record<string, number> | undefined {
  if (!isRecord(value)) return undefined;
  const result: Record<string, number> = {};
  for (const [key, item] of Object.entries(value)) {
    const numberValue = readMcpTimeoutMs(item);
    if (key.trim() && numberValue !== undefined) result[key.trim()] = numberValue;
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

function readMcpTimeoutMs(value: unknown): number | undefined {
  const maxMcpTimeoutMs = 24 * 60 * 60_000;
  return typeof value === "number" && Number.isFinite(value) && value > 0 && value <= maxMcpTimeoutMs
    ? value
    : undefined;
}

function readMcpRestartAttempts(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 10 ? value : undefined;
}

function readPositiveNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
}

function readNonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

function toJsonValue(value: unknown): JsonValue | undefined {
  if (value === undefined) return undefined;
  if (value === null || typeof value === "boolean" || typeof value === "number" || typeof value === "string") return value;
  if (Array.isArray(value)) {
    return value
      .map((item) => toJsonValue(item))
      .filter((item): item is JsonValue => item !== undefined);
  }
  if (!isRecord(value)) return undefined;
  return sanitizeJsonObject(value);
}

function sanitizeJsonObject(value: Record<string, unknown>): Record<string, JsonValue> {
  const result: Record<string, JsonValue> = {};
  for (const [key, rawValue] of Object.entries(value)) {
    const jsonValue = toJsonValue(rawValue);
    if (jsonValue !== undefined) {
      result[key] = jsonValue;
    }
  }
  return result;
}

function diffJsonConfig(base: Record<string, JsonValue>, target: Record<string, JsonValue>): Record<string, JsonValue> {
  const result: Record<string, JsonValue> = {};
  for (const [key, value] of Object.entries(target)) {
    const baseValue = base[key];
    if (isJsonRecord(baseValue) && isJsonRecord(value)) {
      const nested = diffJsonConfig(baseValue, value);
      if (Object.keys(nested).length > 0) {
        result[key] = nested;
      }
      continue;
    }
    if (!sameJsonValue(baseValue, value)) {
      result[key] = value;
    }
  }
  return result;
}

function sameJsonValue(left: JsonValue | undefined, right: JsonValue | undefined): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function deepMergeJson(left: Record<string, JsonValue>, right: Record<string, JsonValue>): Record<string, JsonValue> {
  const result: Record<string, JsonValue> = { ...left };
  for (const [key, value] of Object.entries(right)) {
    const oldValue = result[key];
    result[key] = isJsonRecord(oldValue) && isJsonRecord(value) ? deepMergeJson(oldValue, value) : value;
  }
  return result;
}

function isJsonRecord(value: JsonValue): value is Record<string, JsonValue> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isRecord(value: unknown): value is SettingsRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
