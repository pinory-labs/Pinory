import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { writeJsonAtomic } from "./json-file.ts";
import type { ModelsConfigFile, StoredPinoryConfig } from "./model-config.ts";
import { globalModelsFile, resourcesDir } from "./paths.ts";
import { pathInside } from "./security/resources.ts";
import type { JsonValue } from "./types.ts";
import { assertModelDeclarationPath, ModelConnectionSecrets } from "./model-connection-secrets.ts";
function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null && !Array.isArray(value); }

export function mergeModelsConfig(globalConfig: ModelsConfigFile, projectConfig: ModelsConfigFile): ModelsConfigFile {
  const pinory = mergeConfigValues(globalConfig.pinory, projectConfig.pinory) as StoredPinoryConfig | undefined;
  const providers = { ...globalConfig.providers };
  for (const [name, override] of Object.entries(projectConfig.providers)) {
    const base = providers[name];
    if (base && ((base.apiKey && !override.apiKey) || (base.headers && !override.headers)
      || base.models?.some(model => model.headers && !override.models?.find(item => item.id === model.id)?.headers)
      || Object.values(base.modelOverrides ?? {}).some(value => isRecord(value) && value.headers))) {
      const endpoint = (value: unknown) => typeof value === 'string' ? value.replace(/\/+$/, '') : '';
      if (override.baseUrl && endpoint(override.baseUrl) !== endpoint(base.baseUrl)
        || override.api && base.api && override.api !== base.api) {
        throw new Error('更换模型连接地址或协议时，必须提供此连接自己的凭据，不能沿用继承的密钥');
      }
      for (const model of [...(override.models ?? []), ...Object.entries(override.modelOverrides ?? {}).map(([id, value]) => ({ ...(isRecord(value) ? value : {}), id }))]) {
        const target = (model as { baseUrl?: unknown }).baseUrl;
        const original = base.models?.find(item => item.id === model.id)?.baseUrl ?? base.baseUrl;
        if (target && endpoint(target) !== endpoint(original)) throw new Error('模型地址已改变，不能向新地址发送继承的凭据');
      }
    }
    const models = override.models ?? base?.models;
    providers[name] = base ? {
      ...base,
      ...Object.fromEntries(Object.entries(override).filter(([, value]) => value !== undefined)),
      models: override.credentialSource === "global" && override.models
        ? override.models.map(model => {
          const inherited = base.models?.find(item => item.id === model.id);
          return inherited ? { ...inherited, ...model, headers: model.headers ?? inherited.headers } : model;
        })
        : models,
      compat: mergeConfigValues(base.compat, override.compat) as JsonValue | undefined,
      modelOverrides: mergeConfigValues(base.modelOverrides, override.modelOverrides) as Record<string, JsonValue> | undefined
    } : override;
  }
  for (const group of Object.values(projectConfig.pinory?.capabilityModels ?? {})) for (const model of group.models ?? []) {
    if (!model.provider || !model.baseUrl) continue;
    const base = globalConfig.providers[model.provider], own = projectConfig.providers[model.provider];
    if (base && ((base.apiKey && !own?.apiKey && !model.apiKey) || (base.headers && !own?.headers))
      && model.baseUrl.replace(/\/+$/, '') !== (providers[model.provider]?.baseUrl ?? '').replace(/\/+$/, '')) {
      throw new Error('媒体模型地址已改变，不能向新地址发送继承的凭据');
    }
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
  const packaged = pathInside(resourcesDir, filePath);
  if (!packaged) assertModelDeclarationPath(filePath);
  if (!existsSync(filePath)) return { providers: {} };
  const text = readFileSync(filePath, "utf8");
  let parsed: unknown;
  try { parsed = JSON.parse(stripJsonComments(stripBom(text))); }
  catch { throw new Error(`Invalid model configuration JSON: ${filePath}`); }
  if (!isRecord(parsed)) throw new Error("models.json 顶层必须是对象");
  if (!isRecord(parsed.providers)) throw new Error("models.json 缺少 providers 对象");
  const config = { ...parsed, providers: parsed.providers };
  const secrets = new ModelConnectionSecrets(filePath);
  if (!packaged) return secrets.read(config, clean => writeJsonAtomic(filePath, clean));
  secrets.assertPublic(config);
  return config;
}

export function writeModelsConfigFile(config: ModelsConfigFile | Record<string, unknown>, filePath = globalModelsFile): void {
  if (pathInside(resourcesDir, filePath)) throw new Error("System model configuration is read-only; write the global or project configuration instead");
  assertModelDeclarationPath(filePath);
  mkdirSync(dirname(filePath), { recursive: true });
  if (!isRecord(config.providers)) throw new Error("models.json 缺少 providers 对象");
  new ModelConnectionSecrets(filePath).write({ ...config, providers: config.providers }, clean => writeJsonAtomic(filePath, clean));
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
