import { existsSync, readdirSync, statSync } from "node:fs";
import { extname, join } from "node:path";
import { resourceExtensionsDir } from "./paths.ts";
import { pathKey } from "./path-utils.ts";
import { isExtensionAllowedByPluginSettings } from "./plugin-manifest.ts";

export type PluginScope = "system" | "global" | "project";

export type PluginResource = {
  path: string;
  scope: PluginScope;
  enabled: boolean;
};

export function discoverPluginResources(options: {
  cwd: string;
  agentDir: string;
  includeDisabled?: boolean;
  tolerateInvalid?: boolean;
}): PluginResource[] {
  const candidates = [
    ...readPluginDirectory(resourceExtensionsDir, "system"),
    ...readPluginDirectory(join(options.agentDir, "extensions"), "global"),
    ...readPluginDirectory(join(options.cwd, ".pi", "extensions"), "project")
  ];
  const seen = new Set<string>();
  const resources: PluginResource[] = [];

  for (const candidate of candidates) {
    const key = pathKey(candidate.path);
    if (seen.has(key)) continue;
    seen.add(key);
    let enabled: boolean;
    try { enabled = isExtensionAllowedByPluginSettings(options.cwd, options.agentDir, candidate.path); }
    catch (error) { if (!options.tolerateInvalid) throw error; enabled = false; }
    if (!enabled && !options.includeDisabled) continue;
    resources.push({ ...candidate, enabled });
  }

  return resources;
}

function readPluginDirectory(dir: string, scope: PluginScope): Array<Omit<PluginResource, "enabled">> {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .sort((left, right) => comparePluginEntryNames(left.name, right.name))
    .filter((entry) => isPluginEntry(dir, entry.name, entry.isDirectory(), entry.isFile()))
    .map((entry) => ({
      path: join(dir, entry.name),
      scope
    }));
}

function comparePluginEntryNames(left: string, right: string): number {
  const leftKey = left.toLowerCase();
  const rightKey = right.toLowerCase();
  if (leftKey < rightKey) return -1;
  if (leftKey > rightKey) return 1;
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function isPluginEntry(dir: string, name: string, isDirectory: boolean, isFile: boolean): boolean {
  if (name.startsWith(".")) return false;
  if (isDirectory) return true;
  if (!isFile) return false;
  const extension = extname(name).toLowerCase();
  if (extension !== ".js" && extension !== ".ts") return false;
  try {
    return statSync(join(dir, name)).isFile();
  } catch {
    return false;
  }
}
