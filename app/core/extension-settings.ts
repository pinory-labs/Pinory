import { readJsonFile } from "./json-file.ts";
import { join } from "node:path";
import type { JsonValue } from "./types.ts";
import type { ExtensionConfigHint, ExtensionConfigPanel, ExtensionConfigState } from "../shared/extension-config.ts";

export type SettingsRecord = Record<string, unknown>;
export type ExtensionNamespace = "apps" | "plugins";
export type ExtensionSettingsDocuments = { global: SettingsRecord; project: SettingsRecord };
export const isSettingsRecord = (value: unknown): value is SettingsRecord => value !== null && typeof value === "object" && !Array.isArray(value);
const safeKey = (key: string) => !["__proto__", "constructor", "prototype"].includes(key);

export function readSettingsRecord(path: string): SettingsRecord {
  const value = readJsonFile(path);
  if (value === undefined) return {};
  if (!isSettingsRecord(value)) throw new Error(`Settings must contain a JSON object: ${path}`);
  return value;
}

/** A fresh, lazy view for one discovery or assembly. Other calls see saved edits. */
export function extensionSettingsDocuments(projectDir: string, agentDir: string): ExtensionSettingsDocuments {
  let global: SettingsRecord | undefined, project: SettingsRecord | undefined;
  return {
    get global() { return global ??= readSettingsRecord(join(agentDir, "settings.json")); },
    get project() { return project ??= readSettingsRecord(join(projectDir, ".pi", "settings.json")); },
  };
}
export function extensionEntry(settings: SettingsRecord, namespace: ExtensionNamespace, id: string): SettingsRecord {
  if (!safeKey(id)) throw new Error("Invalid extension identifier");
  const collection = settings[namespace];
  const entries = isSettingsRecord(collection) ? collection.entries : undefined;
  return isSettingsRecord(entries) && Object.hasOwn(entries, id) && isSettingsRecord(entries[id]) ? entries[id] : {};
}
export function setExtensionEntry(settings: SettingsRecord, namespace: ExtensionNamespace, id: string, patch: SettingsRecord): void {
  const entry = { ...extensionEntry(settings, namespace, id), ...patch };
  if (isSettingsRecord(entry.config) && !Object.keys(entry.config).length) delete entry.config;
  const collection = isSettingsRecord(settings[namespace]) ? settings[namespace] : {};
  const entries = isSettingsRecord(collection.entries) ? collection.entries : {};
  settings[namespace] = { ...collection, entries: { ...entries, [id]: entry } };
}
export function configDefaults(schema: unknown): Record<string, JsonValue> {
  if (!isSettingsRecord(schema) || !isSettingsRecord(schema.properties)) return {};
  const result: Record<string, JsonValue> = {};
  for (const [key, child] of Object.entries(schema.properties)) {
    if (!safeKey(key) || !isSettingsRecord(child)) continue;
    if (Object.hasOwn(child, "default")) result[key] = structuredClone(child.default) as JsonValue;
    else { const nested = configDefaults(child); if (Object.keys(nested).length) result[key] = nested; }
  }
  return result;
}
export function mergeConfig(left: Record<string, JsonValue>, right: Record<string, JsonValue>): Record<string, JsonValue> {
  const result = structuredClone(left);
  for (const [key, value] of Object.entries(right)) {
    if (!safeKey(key)) continue;
    result[key] = isSettingsRecord(result[key]) && isSettingsRecord(value)
      ? mergeConfig(result[key] as Record<string, JsonValue>, value as Record<string, JsonValue>) : structuredClone(value);
  }
  return result;
}
export function diffConfig(base: Record<string, JsonValue>, target: Record<string, JsonValue>): Record<string, JsonValue> {
  const result: Record<string, JsonValue> = {};
  for (const [key, value] of Object.entries(target)) {
    if (!safeKey(key)) throw new Error("Invalid configuration key");
    if (isSettingsRecord(base[key]) && isSettingsRecord(value)) {
      const nested = diffConfig(base[key] as Record<string, JsonValue>, value as Record<string, JsonValue>);
      if (Object.keys(nested).length) result[key] = nested;
    } else if (JSON.stringify(base[key]) !== JSON.stringify(value)) result[key] = structuredClone(value);
  }
  return result;
}
/** Retired keys in a closed schema must not poison the next settings save.
 * Preserve the stored document; only expose the currently declared settings. */
export function declaredConfig(value: Record<string, JsonValue>, schema: unknown): Record<string, JsonValue> {
  if (!isSettingsRecord(schema)) return value;
  const properties = isSettingsRecord(schema.properties) ? schema.properties : {};
  return Object.fromEntries(Object.entries(value).filter(([key]) => safeKey(key)
    && (schema.additionalProperties !== false || Object.hasOwn(properties, key))).map(([key, item]) =>
    [key, isSettingsRecord(item) ? declaredConfig(item as Record<string, JsonValue>, properties[key]) : item]));
}
export function readExtensionConfigState(projectDir: string, agentDir: string, namespace: ExtensionNamespace, id: string, schema?: unknown,
  documents?: ExtensionSettingsDocuments): ExtensionConfigState<JsonValue> {
  const globalSettingsPath = join(agentDir, "settings.json"), projectSettingsPath = join(projectDir, ".pi", "settings.json");
  const config = (path: string, document?: Record<string, unknown>) => {
    const value = extensionEntry(document ?? readSettingsRecord(path), namespace, id).config;
    return isSettingsRecord(value) ? declaredConfig(value as Record<string, JsonValue>, schema) : {};
  };
  const system = configDefaults(schema), global = config(globalSettingsPath, documents?.global), project = config(projectSettingsPath, documents?.project);
  const globalEffective = mergeConfig(system, global);
  return { system, global, project, globalEffective, effective: mergeConfig(globalEffective, project), globalSettingsPath, projectSettingsPath };
}
export function readExtensionBackgroundState(projectDir: string, agentDir: string, namespace: ExtensionNamespace, id: string,
  documents?: { global: SettingsRecord; project: SettingsRecord }) {
  const global = extensionEntry(documents?.global ?? readSettingsRecord(join(agentDir, "settings.json")), namespace, id);
  const project = extensionEntry(documents?.project ?? readSettingsRecord(join(projectDir, ".pi/settings.json")), namespace, id);
  const globalBackgroundEnabled = global.backgroundEnabled === true;
  return { globalBackgroundEnabled,
    projectBackgroundEnabled: typeof project.backgroundEnabled === "boolean" ? project.backgroundEnabled : globalBackgroundEnabled,
    projectBackgroundConfigured: typeof project.backgroundEnabled === "boolean" };
}
export function readConfigHints(value: unknown): Record<string, ExtensionConfigHint> {
  if (!isSettingsRecord(value)) return {};
  const result: Record<string, ExtensionConfigHint> = {};
  const strings = (v: unknown) => isSettingsRecord(v) ? Object.fromEntries(Object.entries(v)
    .filter((entry): entry is [string, string] => safeKey(entry[0]) && typeof entry[1] === "string")) : undefined;
  const displayText = (hint: Record<string, unknown>) => ({
    label: typeof hint.label === "string" ? hint.label : undefined,
    help: typeof hint.help === "string" ? hint.help : undefined,
    placeholder: typeof hint.placeholder === "string" ? hint.placeholder : undefined,
    enumLabels: strings(hint.enumLabels), itemEnumLabels: strings(hint.itemEnumLabels),
  });
  for (const [key, hint] of Object.entries(value)) {
    if (!safeKey(key) || !isSettingsRecord(hint)) continue;
    const modelKind = typeof hint.modelKind === "string" && ["chat", "embedding", "imageGeneration", "videoGeneration", "textToSpeech", "speechToText"].includes(hint.modelKind) ? hint.modelKind as ExtensionConfigHint["modelKind"] : undefined;
    const locales = isSettingsRecord(hint.locales) ? Object.fromEntries(Object.entries(hint.locales).flatMap(([tag, labels]) => {
      if (!safeKey(tag) || !isSettingsRecord(labels)) return [];
      try {
        const [canonical] = Intl.getCanonicalLocales(tag);
        return canonical ? [[canonical, displayText(labels)] as const] : [];
      } catch { return []; }
    })) : undefined;
    result[key] = { ...displayText(hint), ...(locales && Object.keys(locales).length ? { locales } : {}),
      sensitive: hint.sensitive === true, advanced: hint.advanced === true, multiline: hint.multiline === true, modelKind };
  }
  return result;
}
export function readConfigPanel(value: unknown): ExtensionConfigPanel | undefined {
  if (!isSettingsRecord(value) || typeof value.entry !== "string" || !value.entry.trim()) return undefined;
  return { entry: value.entry.trim(), rpcEntry: typeof value.rpcEntry === "string" ? value.rpcEntry : undefined,
    ...(Array.isArray(value.networkMethods) ? { networkMethods: value.networkMethods.filter((v): v is string => typeof v === "string" && !!v.trim()) } : {}),
    height: typeof value.height === "number" && value.height > 0 ? value.height : undefined,
    timeoutMs: typeof value.timeoutMs === "number" && value.timeoutMs > 0 ? value.timeoutMs : undefined };
}
