import type { JsonValue } from "../types.ts";
import type { ExtensionResource } from "../extension-discovery.ts";
import { extensionConfigState } from "../extension-discovery.ts";
import { mergeConfig } from "../extension-settings.ts";
import { agentDir } from "../paths.ts";

const maxStateBytes = 256 * 1024;
const secretName = /(?:api[_-]?key|access[_-]?token|refresh[_-]?token|auth(?:orization)?|client[_-]?secret|password|passwd|credential|cookie|private[_-]?key)/i;
const secretParameter = /^(?:key|token|secret|signature|sig|auth|credential)$/i;
const absolutePath = /^(?:[a-z]:[\\/]|\\\\|\/(?!\/))/i;
const url = /^[a-z][a-z\d+.-]*:\/\//i;
const routeSegment = /^[\p{L}\p{M}\p{N}._~-]+$/u;

type RecordValue = Record<string, unknown>;
type ConfigSchema = RecordValue & { properties?: Record<string, unknown>; items?: unknown };
type ExcludedSetting = { path: string; required: boolean };
export type BotExtensionConfigState = {
  system: Record<string, JsonValue>;
  global: Record<string, JsonValue>;
  project: Record<string, JsonValue>;
  globalEffective: Record<string, JsonValue>;
  effective: Record<string, JsonValue>;
  /** Virtual paths are stable inside the task and reveal no author host path. */
  globalSettingsPath: string;
  projectSettingsPath: string;
};

function record(value: unknown): value is RecordValue {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmpty(value: unknown): boolean {
  if (value == null || value === false || value === "") return false;
  if (typeof value === "string") return Boolean(value.trim());
  if (Array.isArray(value)) return value.some(nonEmpty);
  if (record(value)) return Object.values(value).some(nonEmpty);
  return true;
}

function sensitiveSchema(schema: unknown): schema is ConfigSchema {
  return record(schema) && (schema.writeOnly === true || schema.sensitive === true ||
    schema["x-sensitive"] === true || schema.format === "password");
}

function containsUrlSecret(value: string): boolean {
  let parsed: URL;
  try { parsed = new URL(value); } catch { return true; }
  if (parsed.username || parsed.password) return true;
  const names = [
    ...[...parsed.searchParams.keys()],
    ...[...new URLSearchParams(parsed.hash.replace(/^#/, "")).keys()],
  ];
  return names.some(name => secretName.test(name) || secretParameter.test(name));
}

/**
 * Some extension settings contain URL paths (for example, webhook routes).
 * Manifests must declare those values explicitly; an unlabelled absolute
 * path continues to be treated as a host filesystem path and is excluded.
 */
function declaredRoutePath(value: unknown, schema: unknown): boolean {
  if (!record(schema) || schema.format !== "pinory-route-path" || typeof value !== "string" ||
      !value.startsWith("/") || value.startsWith("//") || value.length > 1024) return false;
  return value.slice(1).split("/").every((segment, index, segments) =>
    segment === "" ? index === segments.length - 1 : segment !== "." && segment !== ".." && routeSegment.test(segment));
}

function sensitiveHintPaths(resource: ExtensionResource): Set<string> {
  return new Set(Object.entries(resource.manifest.uiHints ?? {})
    .filter(([, hint]) => hint.sensitive === true)
    .map(([path]) => path));
}

function safeConfigLayer(
  value: unknown,
  schema: unknown,
  hints: ReadonlySet<string>,
  prefix = "",
  excluded: ExcludedSetting[] = [],
  depth = 0,
  required = false,
): RecordValue | JsonValue {
  if (depth > 24) throw new Error("Bot 扩展配置嵌套过深");
  if (Array.isArray(value)) {
    const itemSchema = record(schema) ? schema.items : undefined;
    return value.map((item, index) => safeConfigLayer(item, itemSchema, hints, `${prefix}[${index}]`, excluded, depth + 1, required)) as JsonValue;
  }
  if (record(value)) {
    const properties = record(schema) && record(schema.properties) ? schema.properties : {};
    const requiredKeys = record(schema) && Array.isArray(schema.required) ? schema.required : [];
    const result: RecordValue = {};
    for (const [key, item] of Object.entries(value)) {
      if (["__proto__", "constructor", "prototype"].includes(key)) continue;
      const path = prefix ? `${prefix}.${key}` : key;
      const childSchema = properties[key];
      const childRequired = requiredKeys.includes(key);
      const booleanSetting = record(childSchema) && childSchema.type === "boolean";
      if (secretName.test(key) && !booleanSetting || hints.has(path) || sensitiveSchema(childSchema)) {
        if (nonEmpty(item)) excluded.push({ path, required: childRequired });
        continue;
      }
      result[key] = safeConfigLayer(item, childSchema, hints, path, excluded, depth + 1, childRequired);
    }
    return result;
  }
  if (typeof value === "string" && url.test(value) && containsUrlSecret(value)) {
    if (value.trim()) excluded.push({ path: prefix || "(含凭据的网址)", required });
    return "";
  }
  const declaredRoute = declaredRoutePath(value, schema);
  if (typeof value === "string" && !url.test(value) && absolutePath.test(value) && !declaredRoute) {
    if (value.trim()) excluded.push({ path: prefix || "(路径值)", required });
    return "";
  }
  if (record(schema) && schema.format === "pinory-route-path" && !declaredRoute) {
    if (nonEmpty(value)) excluded.push({ path: prefix || "(无效路由路径)", required });
    return "";
  }
  if (value === null || ["string", "number", "boolean"].includes(typeof value)) return value as JsonValue;
  throw new Error("Bot 扩展配置必须是 JSON 数据");
}

/**
 * Capture the same system → global → project extension settings used by an
 * Agent, while excluding credential and host-path values from the detached
 * Bot. Extensions receive only this immutable, bounded snapshot.
 */
export function snapshotBotExtensionConfig(projectDir: string, resource: ExtensionResource, globalAgentDir = agentDir,
  documents?: Parameters<typeof extensionConfigState>[3]): {
  state: BotExtensionConfigState;
  excluded: string[];
  requiredExcluded: string[];
} {
  const state = extensionConfigState(projectDir, globalAgentDir, resource, documents);
  const hints = sensitiveHintPaths(resource);
  const schema = resource.manifest.configSchema;
  const excluded: ExcludedSetting[] = [];
  const system = safeConfigLayer(state.system, schema, hints, "", excluded) as Record<string, JsonValue>;
  const global = safeConfigLayer(state.global, schema, hints, "", excluded) as Record<string, JsonValue>;
  const project = safeConfigLayer(state.project, schema, hints, "", excluded) as Record<string, JsonValue>;
  const globalEffective = mergeConfig(system, global);
  const effective = mergeConfig(globalEffective, project);
  const snapshot: BotExtensionConfigState = {
    system, global, project, globalEffective, effective,
    globalSettingsPath: "/workspace/config/global/settings.json",
    projectSettingsPath: "/workspace/config/project/settings.json",
  };
  if (Buffer.byteLength(JSON.stringify(snapshot)) > maxStateBytes)
    throw new Error("Bot 扩展配置超过 256 KB");
  const paths = (values: ExcludedSetting[]) => [...new Set(values.map(setting => setting.path))].sort();
  const available = (path: string) => {
    const segments = path.replace(/\[(\d+)\]/g, ".$1").split(".");
    let current: unknown = effective;
    for (const part of segments) current = record(current) ? current[part] : Array.isArray(current) ? current[Number(part)] : undefined;
    return current !== undefined && current !== null && current !== "";
  };
  return { state: snapshot, excluded: paths(excluded), requiredExcluded: paths(excluded.filter(setting => setting.required && !available(setting.path))) };
}
