import { flattenConfigFields as flattenPluginSchemaFields, configFieldText as pluginConfigFieldTextValue, splitModelPatterns as splitPluginModelPatterns, type ExtensionConfigField as PluginSchemaField } from "./extension-config";
import type { ExtensionConfigDeclaration } from "../../shared/extension-config";
import type { Model, ModelCapabilityGroups, ModelCapabilityKind, ResourceItem } from "./types";
import { type PluginConfigGroup, type ModelPatternOption } from './workspace-types';
import { isRecord } from './workspace-message-format';

export function pluginSchemaFields(resource: { manifest?: ExtensionConfigDeclaration }, config: Record<string, unknown>): PluginSchemaField[] {
  const schema = resource.manifest?.configSchema;
  if (!isRecord(schema) || !isRecord(schema.properties)) return [];
  return flattenPluginSchemaFields(schema.properties, resource.manifest?.uiHints ?? {}, config, "");
}

export function pluginConfigGroups(resource: ResourceItem, fields: PluginSchemaField[]): PluginConfigGroup[] {
  if (fields.some((field) => !field.path.includes("."))) return [];
  const roots = fields.map((field) => pluginFieldRoot(field.path)).filter(Boolean);
  const uniqueRoots = [...new Set(roots)];
  if (uniqueRoots.length < 2) return [];
  return uniqueRoots.map((id) => ({
    id,
    label: pluginConfigGroupLabel(resource, id)
  }));
}

export function pluginConfigGroupLabel(resource: ResourceItem, groupId: string): string {
  const hint = resource.manifest?.uiHints?.[groupId];
  if (hint?.label) return hint.label;
  return groupId;
}

export function pluginFieldRoot(path: string): string {
  return path.split(".")[0] ?? "";
}

export function createModelPatternOptions(models: Model[]): ModelPatternOption[] {
  return models
    .filter((model) => model.provider && model.modelId)
    .map((model) => ({
      value: `${model.provider}/${model.modelId}`,
      label: model.label || `${model.provider}/${model.modelId}`,
      provider: model.provider,
      providerLabel: model.providerLabel || model.provider,
      kind: "chat" as const
    }));
}

export function createCapabilityModelPatternOptions(groups: ModelCapabilityGroups): ModelPatternOption[] {
  return (Object.entries(groups) as Array<[ModelCapabilityKind, ModelCapabilityGroups[ModelCapabilityKind]]>)
    .flatMap(([kind, group]) =>
      group.models
        .filter((model) => model.id.trim())
        .map((model) => {
          const provider = model.provider.trim() || "custom";
          return {
            value: `${provider}/${model.id.trim()}`,
            label: model.name || model.id,
            provider,
            providerLabel: provider,
            kind
          };
        })
    );
}

export function pluginModelOptionsForField(field: PluginSchemaField, options: ModelPatternOption[]): ModelPatternOption[] {
  const knownValues = new Set(options.map((option) => option.value));
  const currentValues = isModelFallbackPluginField(field)
    ? splitPluginModelPatterns(pluginConfigFieldTextValue(field))
    : [pluginConfigFieldTextValue(field).trim()].filter(Boolean);
  const missingOptions = currentValues
    .filter((value) => !knownValues.has(value))
    .map((value) => ({
      value,
      label: `当前值：${value}`,
      provider: "手动",
      providerLabel: "手动",
      kind: field.modelKind
    }));
  return [...missingOptions, ...options];
}

export function isModelFallbackPluginField(field: PluginSchemaField): boolean {
  return field.path.endsWith(".model.fallbacks");
}

export function setNestedConfigValue(config: Record<string, unknown>, path: string, value: unknown): Record<string, unknown> {
  const parts = path.split(".");
  const result = cloneConfig(config);
  let current: Record<string, unknown> = result;
  for (const part of parts.slice(0, -1)) {
    const next = current[part];
    const nextObject = isRecord(next) ? { ...next } : {};
    current[part] = nextObject;
    current = nextObject;
  }
  const key = parts[parts.length - 1];
  if (value === undefined || value === "") {
    delete current[key];
  } else {
    current[key] = value;
  }
  return pruneEmptyObjects(result);
}

export function cloneConfig(config: Record<string, unknown>): Record<string, unknown> {
  return JSON.parse(JSON.stringify(config)) as Record<string, unknown>;
}

export function sameJsonObject(left: Record<string, unknown>, right: Record<string, unknown>): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function pruneEmptyObjects(value: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (isRecord(item)) {
      const pruned = pruneEmptyObjects(item);
      if (Object.keys(pruned).length > 0) result[key] = pruned;
    } else if (item !== undefined) {
      result[key] = item;
    }
  }
  return result;
}
