import type { ExtensionConfigHint } from "../../shared/extension-config";
import { localeCandidates } from "../../../resources/extension-runtime/localization.mjs";

export function localizedConfigHint(hint: ExtensionConfigHint | undefined, locale: string): ExtensionConfigHint {
  if (!hint) return {};
  if (!hint.locales) return hint;
  let result = hint;
  for (const tag of [...new Set([...localeCandidates(locale), "en"])].reverse()) {
    if (!Object.hasOwn(hint.locales, tag)) continue;
    const translated = hint.locales[tag];
    result = { ...result, label: translated.label ?? result.label,
      help: translated.help ?? result.help, placeholder: translated.placeholder ?? result.placeholder,
      enumLabels: { ...result.enumLabels, ...translated.enumLabels },
      itemEnumLabels: { ...result.itemEnumLabels, ...translated.itemEnumLabels } };
  }
  return result;
}
export type ExtensionConfigField = {
  path: string;
  key: string;
  label: string;
  help: string;
  placeholder: string;
  sensitive: boolean;
  advanced: boolean;
  multiline: boolean;
  type: "string" | "number" | "integer" | "boolean" | "enum" | "object" | "array" | "json";
  enumValues: string[];
  enumLabels: Record<string, string>;
  itemEnumValues: string[];
  itemEnumLabels: Record<string, string>;
  modelKind?: ExtensionConfigHint["modelKind"];
  value: unknown;
  defaultValue: unknown;
};
export function flattenConfigFields(
  properties: Record<string, unknown>,
  hints: Record<string, ExtensionConfigHint>,
  config: Record<string, unknown>,
  prefix: string,
  locale = ""
): ExtensionConfigField[] {
  const fields: ExtensionConfigField[] = [];
  for (const [key, rawSchema] of Object.entries(properties)) {
    if (!isRecord(rawSchema)) continue;
    const path = prefix ? `${prefix}.${key}` : key;
    const hint = localizedConfigHint(hints[path], locale);
    const type = schemaFieldType(rawSchema);
    const configValue = readNestedConfigValue(config, path);
    const defaultValue = rawSchema.default;
    const value = configValue === undefined ? defaultValue : configValue;
    const itemSchema = isRecord(rawSchema.items) ? rawSchema.items : {};
    if (type === "object" && isRecord(rawSchema.properties)) {
      fields.push(...flattenConfigFields(rawSchema.properties, hints, config, path, locale));
      continue;
    }
    fields.push({
      path,
      key,
      label: hint.label ?? (typeof rawSchema.title === "string" ? rawSchema.title : path),
      help: hint.help ?? (typeof rawSchema.description === "string" ? rawSchema.description : ""),
      placeholder: hint.placeholder ?? "",
      sensitive: hint.sensitive === true || /(?:api|token|secret|password|key)$/i.test(path),
      advanced: hint.advanced === true,
      multiline: hint.multiline === true,
      type,
      enumValues: Array.isArray(rawSchema.enum) ? rawSchema.enum.filter((item): item is string => typeof item === "string") : [],
      enumLabels: normalizeEnumLabels(hint),
      itemEnumValues: Array.isArray(itemSchema.enum) ? itemSchema.enum.filter((item): item is string => typeof item === "string") : [],
      itemEnumLabels: normalizeItemEnumLabels(hint),
      modelKind: modelKindFromHint(hint.modelKind),
      value,
      defaultValue
    });
  }
  return fields;
}

export function schemaFieldType(schema: Record<string, unknown>): ExtensionConfigField["type"] {
  if (Array.isArray(schema.enum)) return "enum";
  const rawType = Array.isArray(schema.type) ? schema.type.find((item) => typeof item === "string" && item !== "null") : schema.type;
  if (rawType === "boolean") return "boolean";
  if (rawType === "number") return "number";
  if (rawType === "integer") return "integer";
  if (rawType === "object") return "object";
  if (rawType === "array") return "array";
  if (rawType === "string") return "string";
  return "json";
}

export function readNestedConfigValue(config: Record<string, unknown>, path: string): unknown {
  let current: unknown = config;
  for (const part of path.split(".")) {
    if (!isRecord(current)) return undefined;
    current = current[part];
  }
  return current;
}

export function normalizeEnumLabels(hint: ExtensionConfigHint): Record<string, string> {
  return hint.enumLabels && isRecord(hint.enumLabels)
    ? Object.fromEntries(Object.entries(hint.enumLabels).filter((entry): entry is [string, string] => typeof entry[1] === "string"))
    : {};
}

export function normalizeItemEnumLabels(hint: ExtensionConfigHint): Record<string, string> {
  return hint.itemEnumLabels && isRecord(hint.itemEnumLabels)
    ? Object.fromEntries(Object.entries(hint.itemEnumLabels).filter((entry): entry is [string, string] => typeof entry[1] === "string"))
    : {};
}

export function configFieldText(field: ExtensionConfigField): string {
  if (field.value === undefined || field.value === null) return "";
  if (field.type === "array" || field.type === "object" || field.type === "json") {
    return typeof field.value === "string" ? field.value : JSON.stringify(field.value, null, 2);
  }
  return String(field.value);
}

export function readConfigFieldInput(field: ExtensionConfigField, input: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement): unknown {
  if (field.type === "boolean") {
    return input instanceof HTMLInputElement ? input.checked : input.value === "true";
  }
  if (field.type === "number" || field.type === "integer") {
    if (!input.value.trim()) return undefined;
    const parsed = Number(input.value);
    if (!Number.isFinite(parsed)) return undefined;
    return field.type === "integer" ? Math.floor(parsed) : parsed;
  }
  if (field.type === "array" || field.type === "object" || field.type === "json") {
    if (!input.value.trim()) return undefined;
    try {
      return JSON.parse(input.value) as unknown;
    } catch {
      return input.value;
    }
  }
  return input.value;
}

export function splitModelPatterns(value: string): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const item of value.split(/[\n,，、;；]+/)) {
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

export function modelKindFromHint(value: unknown): ExtensionConfigHint["modelKind"] | undefined {
  return value === "chat"
    || value === "embedding"
    || value === "imageGeneration"
    || value === "videoGeneration"
    || value === "textToSpeech"
    || value === "speechToText"
    ? value
    : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> { return !!value && typeof value === "object" && !Array.isArray(value); }

/** Apply a configuration panel's proposed values to the same draft used by the regular form. */
export function mergeConfigPanelPatch(base: Record<string, unknown>, patch: unknown): Record<string, unknown> {
  if (!isRecord(patch) || JSON.stringify(patch).length > 65_536) throw new Error("Invalid configuration panel patch");
  const merge = (current: Record<string, unknown>, changes: Record<string, unknown>, depth: number): Record<string, unknown> => {
    if (depth > 32) throw new Error("Configuration panel patch is too deep");
    const result = { ...current };
    for (const [key, value] of Object.entries(changes)) {
      if (["__proto__", "prototype", "constructor"].includes(key)) throw new Error("Invalid configuration key");
      result[key] = isRecord(value) ? merge(isRecord(current[key]) ? current[key] : {}, value, depth + 1) : structuredClone(value);
    }
    return result;
  };
  return merge(base, patch, 0);
}
