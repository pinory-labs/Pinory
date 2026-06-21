import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { agentDir } from "./paths.ts";
import type { JsonValue, UiMcpServerConfig, UiMcpToolConfig, UiPluginActionManifest, UiPluginConfigState, UiPluginConfigUiHint, UiPluginManifest } from "./types.ts";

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
      format: fileName === "openclaw.plugin.json" ? "openclaw" : "plugin",
      manifestPath,
      skills: readStringArray(raw.skills),
      actions: readPluginActions(raw.actions),
      mcp: readMcpManifest(raw.mcp),
      configSchema: toJsonValue(raw.configSchema),
      uiHints: readUiHints(raw.uiHints)
    };
  }

  const fallbackId = basename(rootPath);
  return {
    id: fallbackId,
    format: "none",
    skills: [],
    actions: [],
    uiHints: {}
  };
}

export function readPluginConfigState(projectDir: string, pluginId: string, manifest?: UiPluginManifest): UiPluginConfigState {
  const globalSettingsPath = join(agentDir, "settings.json");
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
  return {
    globalEnabled: globalEnabled === true,
    projectEnabled: projectEnabled === true,
    loadEnabled: globalEnabled === true || projectEnabled === true,
    globalConfigured: globalEnabled !== undefined,
    projectConfigured: projectEnabled !== undefined
  };
}

export function readPluginSkillPaths(extensionPath: string): string[] {
  const rootPath = pluginRootPath(extensionPath);
  const manifest = readPluginManifest(extensionPath);
  return manifest.skills
    .map((skillPath) => join(rootPath, skillPath))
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

function readSchemaDefaults(schema: Record<string, JsonValue>): Record<string, JsonValue> {
  if (Object.prototype.hasOwnProperty.call(schema, "default")) {
    const defaultValue = schema.default as JsonValue;
    return isJsonRecord(defaultValue) ? defaultValue : {};
  }
  const properties = schema.properties;
  if (!isJsonRecord(properties)) return {};

  const result: Record<string, JsonValue> = {};
  for (const [key, childSchema] of Object.entries(properties)) {
    if (!isJsonRecord(childSchema)) continue;
    if (Object.prototype.hasOwnProperty.call(childSchema, "default")) {
      const childDefault = childSchema.default as JsonValue;
      result[key] = childDefault;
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
      advanced: typeof rawHint.advanced === "boolean" ? rawHint.advanced : undefined
    };
  }
  return result;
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

function readPluginActions(value: unknown): UiPluginActionManifest[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item): UiPluginActionManifest[] => {
    if (!isRecord(item)) return [];
    const id = readNonEmptyString(item.id);
    const entry = readNonEmptyString(item.entry);
    if (!id || !entry) return [];
    return [{
      id,
      entry,
      label: readNonEmptyString(item.label) ?? id,
      description: readNonEmptyString(item.description),
      hidden: typeof item.hidden === "boolean" ? item.hidden : undefined,
      variant: readPluginActionVariant(item.variant),
      timeoutMs: readPositiveNumber(item.timeoutMs)
    }];
  });
}

function readPluginActionVariant(value: unknown): UiPluginActionManifest["variant"] | undefined {
  if (value === "default" || value === "primary" || value === "danger") return value;
  return undefined;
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
      connectionTimeoutMs: readPositiveNumber(raw.connectionTimeoutMs),
      idleTimeoutMs: readPositiveNumber(raw.idleTimeoutMs),
      tools: readMcpTools(raw.tools)
    };
  }

  if (!url) return undefined;
  return {
    transport,
    url,
    headers: readStringRecord(raw.headers),
    connectionTimeoutMs: readPositiveNumber(raw.connectionTimeoutMs),
    idleTimeoutMs: readPositiveNumber(raw.idleTimeoutMs),
    tools: readMcpTools(raw.tools)
  };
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
    const items = value
      .map((item) => toJsonValue(item))
      .filter((item): item is JsonValue => item !== undefined);
    return items;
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
