import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { writeJsonAtomic } from "./json-file.ts";
import type { ModelsConfigFile, StoredPinoryConfig } from "./model-config.ts";
import { globalModelsFile, resourcesDir } from "./paths.ts";
import { pathInside } from "./security/resources.ts";
import type { JsonValue } from "./types.ts";
function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null && !Array.isArray(value); }

export function mergeModelsConfig(globalConfig: ModelsConfigFile, projectConfig: ModelsConfigFile): ModelsConfigFile {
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

export function mergeConfigValues(base: unknown, override: unknown): unknown {
  if (!isRecord(base) || !isRecord(override)) return structuredClone(override ?? base);
  const result: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(override)) {
    result[key] = isRecord(result[key]) && isRecord(value) ? mergeConfigValues(result[key], value) : structuredClone(value);
  }
  return result;
}

export function readRawModelsConfigFile(filePath = globalModelsFile): Record<string, unknown> & { providers: Record<string, unknown> } {
  if (!existsSync(filePath)) return { providers: {} };
  const parsed = JSON.parse(stripJsonComments(stripBom(readFileSync(filePath, "utf8")))) as unknown;
  if (!isRecord(parsed)) throw new Error("models.json 顶层必须是对象");
  if (!isRecord(parsed.providers)) throw new Error("models.json 缺少 providers 对象");
  const config = { ...parsed, providers: parsed.providers };
  return config;
}

export function writeModelsConfigFile(config: ModelsConfigFile | Record<string, unknown>, filePath = globalModelsFile): void {
  if (pathInside(resourcesDir, filePath)) throw new Error("System model configuration is read-only; write the global or project configuration instead");
  mkdirSync(dirname(filePath), { recursive: true });
  writeJsonAtomic(filePath, config);
}

function stripJsonComments(value: string): string {
  let result = "";
  let inString = false;
  let escaped = false;
  for (let index = 0;index < value.length;index++) {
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
