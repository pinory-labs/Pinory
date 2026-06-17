import { existsSync, readFileSync } from "node:fs";
import { basename, extname, join } from "node:path";

export type SettingsRecord = Record<string, unknown>;
export type PluginEnableState = {
  globalEnabled: boolean;
  projectEnabled: boolean;
  loadEnabled: boolean;
};

const bundledPluginsRequireExplicitEnable = new Set(["mempalace", "pi-tasks"]);

export function extensionPluginName(extensionPath: string): string {
  const name = basename(extensionPath);
  const extension = extname(name);
  return extension ? basename(name, extension) : name;
}

export function setPluginEnabled(settings: SettingsRecord, pluginName: string, enabled: boolean): void {
  const plugins = isRecord(settings.plugins) ? settings.plugins : {};
  const plugin = isRecord(plugins[pluginName]) ? plugins[pluginName] : {};
  plugin.enabled = enabled;
  plugins[pluginName] = plugin;
  settings.plugins = plugins;
}

export function isExtensionAllowedByPluginSettings(cwd: string, agentDir: string, extensionPath: string): boolean {
  const pluginName = extensionPluginName(extensionPath);
  const state = readPluginEnableState(cwd, agentDir, pluginName);
  if (state.globalConfigured || state.projectConfigured) return state.loadEnabled;
  return !bundledPluginsRequireExplicitEnable.has(pluginName);
}

export function readPluginEnableState(cwd: string, agentDir: string, pluginName: string): PluginEnableState & {
  globalConfigured: boolean;
  projectConfigured: boolean;
} {
  const globalEnabled = readPluginEnabled(readSettingsRecord(join(agentDir, "settings.json")), pluginName);
  const projectEnabled = readPluginEnabled(readSettingsRecord(join(cwd, ".pi", "settings.json")), pluginName);
  return {
    globalEnabled: globalEnabled === true,
    projectEnabled: projectEnabled === true,
    loadEnabled: globalEnabled === true || projectEnabled === true,
    globalConfigured: globalEnabled !== undefined,
    projectConfigured: projectEnabled !== undefined
  };
}

function readPluginEnabled(settings: SettingsRecord, pluginName: string): boolean | undefined {
  if (!isRecord(settings.plugins)) return undefined;
  const plugin = settings.plugins[pluginName];
  if (!isRecord(plugin)) return undefined;
  return typeof plugin.enabled === "boolean" ? plugin.enabled : undefined;
}

function readSettingsRecord(filePath: string): SettingsRecord {
  if (!existsSync(filePath)) return {};
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function isRecord(value: unknown): value is SettingsRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
