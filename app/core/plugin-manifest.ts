import { assertAppMcpConfig } from "../shared/mcp-policy.ts";
import { existsSync, mkdirSync, statSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import { agentDir } from "./paths.ts";
import { isSameOrInsideDirectory } from "./path-utils.ts";
import type {
  JsonValue,
  UiMcpServerConfig,
  UiMcpToolConfig,
  UiPluginChannel,
  UiExtensionConfigState,
  UiPluginLifecycle,
  UiExtensionManifest,
  UiPluginPanel,
  UiExtensionProjectService,
  UiPluginSecretProvider,
  UiPluginSecrets,
  UiResolvedPluginSecrets,
  UiExtensionServerApi
} from "./types.ts";
import { readSecretAction, readSecretRef } from "./secret-ref.ts";
import { configDefaults as readPluginConfigDefaults, diffConfig as diffJsonConfig, mergeConfig as deepMergeJson, readConfigHints as readUiHints, readConfigPanel as readPluginConfigPanel, readExtensionConfigState, setExtensionEntry, extensionEntry, readSettingsRecord } from "./extension-settings.ts";
import { normalizeExtensionDataScopes } from "../shared/extension-scope.ts";
import { readJsonFile, writeJsonAtomic } from "./json-file.ts";
import { installedRequirements } from './platform/execution.ts';

export { readSettingsRecord } from "./extension-settings.ts";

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

const manifestFileNames = ["plugin.json"];

export function extensionPluginName(extensionPath: string): string {
  const manifest = readPluginManifest(extensionPath);
  if (manifest.id) return manifest.id;
  const name = basename(extensionPath);
  const extension = extname(name);
  return extension ? basename(name, extension) : name;
}

export function parseExtensionManifest(raw: SettingsRecord, rootPath: string, kind: "plugin" | "app", options: { placeholder?: boolean } = {}): UiExtensionManifest {
  if (raw.runtime !== undefined) throw new Error("Use top-level runtimeEntries, projectServices and serverApis");
  if (raw.dataScopes !== undefined && (!Array.isArray(raw.dataScopes) || raw.dataScopes.some(scope => !["project", "global", "system"].includes(String(scope))))) throw new Error("Invalid extension dataScopes");
  if (raw.lifecycle !== undefined && !["static", "lazy", "project"].includes(String(raw.lifecycle))) throw new Error("Invalid extension lifecycle");
  const id = readNonEmptyString(raw.id) ?? basename(rootPath);
  const manifestPath = join(rootPath, kind === "app" ? "app.json" : "plugin.json");
  const serverApis = readServerApis(raw.serverApis, kind);
  const manifest: UiExtensionManifest = {
      executionRequirements: options.placeholder ? undefined : installedRequirements(rootPath),
      id,
      name: readNonEmptyString(raw.name),
      description: readNonEmptyString(raw.description),
      version: readNonEmptyString(raw.version),
      lifecycle: readPluginLifecycle(raw.lifecycle),
      format: kind,
      manifestPath,
      skills: readStringArray(raw.skills),
      dataScopes: normalizeExtensionDataScopes(raw.dataScopes),
      // Pi packages without an explicit list use the native package entry.
      // Keeping this default in the shared manifest parser makes plugins and
      // Apps enter the same resource-loader path; only the manifest file name
      // and UI declarations distinguish them.
      runtimeEntries: readStringArray(raw.runtimeEntries).length > 0
        ? readStringArray(raw.runtimeEntries)
        : existsSync(join(rootPath, "index.ts"))
          ? ["./index.ts"]
          : existsSync(join(rootPath, "index.js")) ? ["./index.js"] : [],
      projectServices: readProjectServices(raw.projectServices, serverApis),
      serverApis,
      configPanel: readPluginConfigPanel(raw.configPanel),
      uiPanels: readPluginPanels(raw.uiPanels),
      secrets: readPluginSecrets(raw.secrets),
      secretProvider: readPluginSecretProvider(raw.secretProvider),
      mcp: readMcpManifest(raw.mcp, kind),
      channels: readPluginChannels(raw.channels),
      contracts: readStringListRecord(raw.contracts),
      toolMetadata: readPluginToolMetadata(raw.toolMetadata),
      activation: readPluginActivation(raw.activation),
      capabilitySets: readPluginCapabilitySets(raw.capabilitySets),
      configSchema: toJsonValue(raw.configSchema),
      uiHints: readUiHints(raw.uiHints)
    };
  for (const server of Object.values(manifest.mcp?.servers ?? {})) if (server.adapter && manifest.serverApis[server.adapter.api]?.transport !== "http") {
    throw new Error("MCP adapter must reference a declared HTTP serverApi");
  }
  return manifest;
}

import { installedIdentity } from "./installation-identity.ts";

export function readPluginManifest(extensionPath: string): UiExtensionManifest {
  const rootPath = pluginRootPath(extensionPath);
  for (const fileName of manifestFileNames) {
    const manifestPath = join(rootPath, fileName);
    if (!existsSync(manifestPath)) continue;
    const raw = readJsonObject(manifestPath);
    if (raw.apps !== undefined) throw new Error("Applications belong in apps directories with app.json, not plugin.json");
    const manifest = parseExtensionManifest(raw, rootPath, "plugin");
    manifest.id = installedIdentity(rootPath, "plugin", manifest.id);
    return manifest;
  }

  const directEntry = existsSync(extensionPath) && statSync(extensionPath).isFile();
  const fallbackId = directEntry ? basename(extensionPath, extname(extensionPath)) : basename(rootPath);
  return {
    id: fallbackId,
    lifecycle: "lazy",
    format: "none",
    skills: [],
    dataScopes: ["project"],
    runtimeEntries: directEntry ? [`./${basename(extensionPath)}`] : [],
    projectServices: {},
    serverApis: {},
    uiPanels: [],
    secrets: undefined,
    secretProvider: undefined,
    channels: {},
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

export function readPluginConfigState(projectDir: string, pluginId: string, manifest?: UiExtensionManifest, agentDirPath = agentDir): UiExtensionConfigState {
  return readExtensionConfigState(projectDir, agentDirPath, "plugins", pluginId, manifest?.configSchema);
}

export function setPluginEnabled(settings: SettingsRecord, pluginId: string, enabled: boolean): void {
  setExtensionEntry(settings, "plugins", pluginId, { enabled });
}

export function setPluginConfig(settings: SettingsRecord, pluginId: string, config: Record<string, JsonValue>): void {
  setExtensionEntry(settings, "plugins", pluginId, { config });
}

export function isExtensionAllowedByPluginSettings(cwd: string, agentDirPath: string, extensionPath: string): boolean {
  const pluginId = extensionPluginName(extensionPath);
  const state = readPluginEnableState(cwd, agentDirPath, pluginId);
  return state.loadEnabled;
}

export function readPluginEnableState(cwd: string, agentDirPath: string, pluginId: string, documents?: import("./extension-settings.ts").ExtensionSettingsDocuments): PluginEnableState {
  const globalEnabled = readPluginEnabled(documents?.global ?? readSettingsRecord(join(agentDirPath, "settings.json")), pluginId);
  const projectEnabled = readPluginEnabled(documents?.project ?? readSettingsRecord(join(cwd, ".pi", "settings.json")), pluginId);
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
  setPluginConfig(settings, pluginId, normalizePluginConfigPatch(patch));
  mkdirSync(baseDir, { recursive: true });
  writeJsonAtomic(settingsPath, settings);
}

export function normalizePluginConfigPatch(patch: PluginConfigPatch): Record<string, JsonValue> {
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
  return extensionEntry(settings, "plugins", pluginId);
}

function pluginRootPath(extensionPath: string): string {
  if (!existsSync(extensionPath)) return extensionPath;
  return statSync(extensionPath).isDirectory() ? extensionPath : dirname(extensionPath);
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

function readPluginToolMetadata(value: unknown): UiExtensionManifest["toolMetadata"] {
  if (!isRecord(value)) return {};
  const result: UiExtensionManifest["toolMetadata"] = {};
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

function readPluginActivation(value: unknown): UiExtensionManifest["activation"] {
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

function readPluginCapabilitySets(value: unknown): UiExtensionManifest["capabilitySets"] {
  if (!Array.isArray(value)) return [];
  const sets: UiExtensionManifest["capabilitySets"] = [];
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

function readJsonObject(filePath: string): SettingsRecord {
  const parsed = readJsonFile(filePath);
  if (!isRecord(parsed)) throw new Error(`Invalid plugin manifest: ${filePath}`);
  return parsed;
}

function readMcpManifest(value: unknown, kind: "app" | "plugin"): { servers: Record<string, UiMcpServerConfig> } | undefined {
  if (kind === "app" && value !== undefined && (!isRecord(value) || !isRecord(value.servers))) throw new Error("Invalid App MCP servers");
  if (!isRecord(value) || !isRecord(value.servers)) return undefined;
  const servers: Record<string, UiMcpServerConfig> = {};
  for (const [name, rawServer] of Object.entries(value.servers)) {
    const serverName = normalizeMcpServerName(name);
    if (kind === "app" && (!serverName || serverName !== name || !isRecord(rawServer))) throw new Error(`Invalid App MCP server: ${name}`);
    if (!serverName || !isRecord(rawServer)) continue;
    const server = readMcpServerConfig(rawServer, kind);
    if (kind === "app" && !server) throw new Error(`Invalid App MCP server: ${name}`);
    if (server) servers[serverName] = server;
  }
  return Object.keys(servers).length > 0 ? { servers } : undefined;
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

function readProjectServices(value: unknown, apis: Record<string, UiExtensionServerApi>): Record<string, UiExtensionProjectService> {
  if (!isRecord(value)) return {};
  const result: Record<string, UiExtensionProjectService> = {};
  for (const [serviceId, rawService] of Object.entries(value)) {
    const normalizedServiceId = normalizeServiceId(serviceId);
    if (!normalizedServiceId || !isRecord(rawService)) continue;
    const api = readNonEmptyString(rawService.api);
    if (rawService.api !== undefined && !api) throw new Error("Project service API must be a nonempty identifier");
    if (api && (rawService.entry !== undefined || apis[api]?.transport !== "http")) throw new Error("Project service must reference a declared HTTP serverApi");
    if (api) for (const name of ["start", "run", "stop"] as const) {
      const path = rawService[name];
      if (path !== undefined && (typeof path !== "string" || !/^\/(?!\/)[a-zA-Z0-9/_-]*$/.test(path))) throw new Error("Invalid project service HTTP path: " + name);
    }
    if (api && rawService.mode !== "scheduled" && !readNonEmptyString(rawService.stop)) throw new Error("Continuous HTTP services require a stop path");
    const entry = api ? apis[api]!.entry : readNonEmptyString(rawService.entry);
    const start = readNonEmptyString(rawService.start);
    if (rawService.mode !== undefined && !["continuous", "scheduled"].includes(String(rawService.mode))) throw new Error("Invalid project service mode");
    if (rawService.mode === "scheduled" && !readNonEmptyString(rawService.run)) throw new Error("Scheduled services require a run handler");
    if (api && !start) throw new Error("HTTP services require a start path");
    if (!entry || !start) continue;
    result[normalizedServiceId] = {
      entry,
      ...(api ? { api } : {}),
      start,
      stop: readNonEmptyString(rawService.stop),
      ...(rawService.mode ? { mode: rawService.mode as "continuous" | "scheduled" } : {}),
      ...(rawService.mode === "scheduled" ? { run: readNonEmptyString(rawService.run) } : {}),
      ...(rawService.network === "allow" || rawService.network === "deny" ? { network: rawService.network } : {})
    };
  }
  return result;
}

function readServerApis(value: unknown, kind: "app" | "plugin"): Record<string, UiExtensionServerApi> {
  if (!isRecord(value)) return {};
  const result: Record<string, UiExtensionServerApi> = {};
  for (const [apiId, rawApi] of Object.entries(value)) {
    const normalizedApiId = normalizeServiceId(apiId);
    if (!normalizedApiId || !isRecord(rawApi)) continue;
    if (rawApi.process !== undefined) {
      const item = rawApi.process;
      const entry = isRecord(item) ? readNonEmptyString(item.entry) : undefined;
      const command = isRecord(item) ? readNonEmptyString(item.command) : undefined;
      const environment = isRecord(item) ? readRuntimeEnvironment(item.environment) : undefined;
      if (!isRecord(item) || !entry || !isPackageRelativeEntry(entry)
        || item.command !== undefined && !command
        || /\{(?:platform|arch|exe)\}/.test(entry) && (command !== undefined || environment !== undefined)
        || rawApi.entry || rawApi.handler || rawApi.websocket !== undefined || rawApi.transport !== "http"
        || Object.keys(item).some(key => !["entry", "command", "args", "env", "environment", "readyTimeoutMs"].includes(key))
        || item.args !== undefined && (!Array.isArray(item.args) || item.args.some(arg => typeof arg !== "string"))
        || item.env !== undefined && (!isRecord(item.env) || Object.values(item.env).some(value => typeof value !== "string"))
        || item.readyTimeoutMs !== undefined && (!Number.isSafeInteger(item.readyTimeoutMs) || Number(item.readyTimeoutMs) < 100 || Number(item.readyTimeoutMs) > 300000)) throw new Error("Invalid HTTP process backend: " + apiId);
      result[normalizedApiId] = { entry: kind === "app" ? "app.json" : "plugin.json", handler: "", transport: "http",
        process: { entry, ...(command ? { command } : {}), args: readStringArray(item.args), env: readStringRecord(item.env),
          environment, readyTimeoutMs: item.readyTimeoutMs as number | undefined } };
      continue;
    }
    const entry = readNonEmptyString(rawApi.entry);
    const handler = readNonEmptyString(rawApi.handler);
    if (!entry || !handler) continue;
    if (rawApi.websocket !== undefined && (rawApi.transport !== "http" || !readNonEmptyString(rawApi.websocket))) throw new Error("WebSocket export requires an HTTP serverApi");
    result[normalizedApiId] = { entry, handler, transport: rawApi.transport === "http" ? "http" : "json",
      ...(rawApi.websocket ? { websocket: String(rawApi.websocket) } : {}) };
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

function readMcpServerConfig(raw: SettingsRecord, kind: "app" | "plugin"): UiMcpServerConfig | undefined {
  const command = readNonEmptyString(raw.command);
  const url = readNonEmptyString(raw.url);
  const transport = readMcpTransport(raw.transport, command, url);
  if (kind === "app" && (!transport || raw.transport !== transport)) throw new Error("App MCP requires an explicit supported transport");
  if (!transport) return undefined;
  const protocolVersion = readNonEmptyString(raw.protocolVersion);
  if (kind === "app") assertAppMcpConfig({ transport, protocolVersion });
  if (raw.adapter !== undefined) {
    const adapter = raw.adapter;
    if (transport !== "streamable-http" || protocolVersion !== "2026-07-28" || raw.entry || raw.command || raw.url || !isRecord(adapter)
      || !readNonEmptyString(adapter.api) || !Array.isArray(adapter.tools) || adapter.tools.length > 128
      || Object.keys(adapter).some(key => !["api", "tools"].includes(key))) throw new Error("Invalid MCP business adapter");
    const names = new Set<string>();
    const tools = adapter.tools.map((tool: unknown) => {
      if (!isRecord(tool) || !readNonEmptyString(tool.name) || names.has(String(tool.name)) || !isRecord(tool.inputSchema)
        || typeof tool.path !== "string" || !/^\/(?!\/)/.test(tool.path) || /[?#\\\r\n]/.test(tool.path) || tool.path.split("/").includes("..")) throw new Error("Invalid MCP adapter tool");
      names.add(String(tool.name));
      return { ...readMcpTools([tool])![0]!, path: tool.path };
    });
    return { transport, protocolVersion, adapter: { api: String(adapter.api), tools }, tools, toolLoading: readMcpToolLoading(raw.toolLoading),
      connectionTimeoutMs: readMcpTimeoutMs(raw.connectionTimeoutMs), requestTimeoutMs: readMcpTimeoutMs(raw.requestTimeoutMs) };
  }
  if (raw.entry !== undefined) {
    if (transport !== "streamable-http" || protocolVersion !== "2026-07-28" || !readNonEmptyString(raw.entry) || !readNonEmptyString(raw.handler) || raw.url || raw.command) throw new Error("Package MCP handler requires 2026-07-28 Streamable HTTP, entry and handler");
    if (raw.requiresProjectHost !== undefined && typeof raw.requiresProjectHost !== "boolean") throw new Error("Invalid MCP requiresProjectHost");
    return { transport, protocolVersion: protocolVersion as UiMcpServerConfig["protocolVersion"], entry: String(raw.entry), handler: String(raw.handler),
      ...(raw.requiresProjectHost === true ? { requiresProjectHost: true } : {}),
      connectionTimeoutMs: readMcpTimeoutMs(raw.connectionTimeoutMs), requestTimeoutMs: readMcpTimeoutMs(raw.requestTimeoutMs),
      toolTimeouts: readMcpTimeoutRecord(raw.toolTimeouts), tools: readMcpTools(raw.tools), toolLoading: readMcpToolLoading(raw.toolLoading) };
  }
  if (protocolVersion && !["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25", "2026-07-28"].includes(protocolVersion)) {
    throw new Error(`Unsupported MCP protocolVersion: ${protocolVersion}`);
  }

  if (transport === "stdio") {
    if (!command) return undefined;
    return {
      transport,
      protocolVersion: protocolVersion as UiMcpServerConfig["protocolVersion"],
      command,
      environment: readRuntimeEnvironment(raw.environment),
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
    protocolVersion: protocolVersion as UiMcpServerConfig["protocolVersion"],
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

export function readRuntimeEnvironment(raw: unknown): UiMcpServerConfig["environment"] {
  if (raw === undefined) return undefined;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("environment must be an object");
  const value = raw as Record<string, unknown>;
  if (Object.keys(value).some(key => !["language", "version", "executable", "dependencies", "distribution", "probeArgs", "target", "subprocesses"].includes(key))) throw new Error("Unknown environment declaration field");
  if (typeof value.language !== "string" || !/^[a-z][a-z0-9-]{0,31}$/.test(value.language)) throw new Error("Invalid environment.language identifier");
  if (value.version !== undefined && (typeof value.version !== "string" || !/^(?:>=|\^|~|=)?\d+(?:\.\d+){0,2}$/.test(value.version))) throw new Error("Invalid environment.version");
  if (value.executable !== undefined && (typeof value.executable !== "string" || !value.executable.trim())) throw new Error("Invalid environment.executable");
  if (value.probeArgs !== undefined && (!Array.isArray(value.probeArgs) || value.probeArgs.length > 16 || value.probeArgs.some(item => typeof item !== "string"))) throw new Error("Invalid environment.probeArgs");
  if (value.target !== undefined && (value.language !== "rust" || typeof value.target !== "string" || !/^[a-zA-Z0-9_.-]{1,100}$/.test(value.target))) throw new Error("environment.target currently requires a Rust target triple");
  if (value.distribution !== undefined) {
    const distribution = value.distribution;
    if (!isRecord(distribution) || !/^\d+\.\d+\.\d+$/.test(String(distribution.version)) || !isRecord(distribution.platforms)
      || Object.keys(distribution).some(key => !["version", "platforms"].includes(key))) throw new Error("Invalid environment.distribution");
    for (const [platform, item] of Object.entries(distribution.platforms)) {
      if (!/^(win32|linux|darwin)-(x64|arm64)$/.test(platform) || !isRecord(item) || typeof item.url !== "string" || !/^https:\/\//.test(item.url) || !/^[a-f0-9]{64}$/.test(String(item.sha256))
        || typeof item.executable !== "string" || !item.executable || Object.keys(item).some(key => !["url", "sha256", "executable", "root"].includes(key))) throw new Error("Invalid environment distribution asset");
      for (const path of [item.executable, item.root].filter(path => path !== undefined)) if (typeof path !== "string" || !path || /^(?:[a-z]:|[\\/])/i.test(path) || path.split(/[\\/]/).includes("..")) throw new Error("Distribution path escaped its archive");
    }
  }
  let dependencies: { lockFiles: Record<string, string> } | undefined;
  if (value.dependencies !== undefined) {
    if (!["node", "python"].includes(value.language)) throw new Error("environment.dependencies currently supports Node/Python only");
    const dependency = value.dependencies as Record<string, unknown>;
    if (!dependency || typeof dependency !== "object" || Array.isArray(dependency) || Object.keys(dependency).some(key => key !== "lockFiles")
      || !isRecord(dependency.lockFiles) || Object.keys(dependency.lockFiles).length === 0) throw new Error("environment.dependencies.lockFiles must declare package-relative lock files");
    const lockFiles: Record<string, string> = {};
    for (const [platform, path] of Object.entries(dependency.lockFiles)) {
      if (platform !== "default" && !/^(win32|linux|darwin)-(x64|arm64)$/.test(platform)) throw new Error("Invalid environment dependency platform: " + platform);
      if (typeof path !== "string" || !path || /^(?:[a-z]:|[\\/])/i.test(path) || path.split(/[\\/]/).includes(".."))
        throw new Error("environment.dependencies.lockFiles paths must stay inside the package");
      lockFiles[platform] = path;
    }
    dependencies = { lockFiles };
  }
  let subprocesses: Record<string, NonNullable<UiMcpServerConfig["environment"]>> | undefined;
  if (value.subprocesses !== undefined) {
    if (!isRecord(value.subprocesses) || Object.keys(value.subprocesses).length > 8)
      throw new Error("environment.subprocesses must be a small object keyed by language");
    subprocesses = {};
    for (const [name, rawChild] of Object.entries(value.subprocesses)) {
      if (!/^[a-z][a-z0-9-]{0,31}$/.test(name)) throw new Error("Invalid environment subprocess name: " + name);
      const child = readRuntimeEnvironment(rawChild);
      if (!child || child.language !== name || child.subprocesses)
        throw new Error(`environment.subprocesses.${name} must declare one matching runtime without nested subprocesses`);
      subprocesses[name] = child;
    }
  }
  return { language: value.language, version: value.version as string | undefined, executable: value.executable as string | undefined, dependencies,
    distribution: value.distribution as import("../../resources/extension-runtime/runtime-manager.mjs").RuntimeDistribution | undefined,
    probeArgs: value.probeArgs as string[] | undefined, target: value.target as string | undefined, subprocesses };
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
        inputSchema: toJsonValue(item.inputSchema) ?? { type: "object", properties: {} },
        _meta: isRecord(item._meta) ? item._meta : undefined, outputSchema: isRecord(item.outputSchema) ? item.outputSchema : undefined, annotations: isRecord(item.annotations) ? item.annotations : undefined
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


function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
}

function readNonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

function isPackageRelativeEntry(value: string): boolean {
  if (!value || value.startsWith("/") || value.includes("\\") || /^[A-Za-z]:/.test(value)) return false;
  const segments = value.replace(/^\.\//, "").split("/");
  return segments.length > 0 && segments.every(segment => segment.length > 0 && segment !== "." && segment !== "..");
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

function isRecord(value: unknown): value is SettingsRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
