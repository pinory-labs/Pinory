import { currentInterfaceText } from "./interface-messages.ts";
import { flattenConfigFields as flattenPluginSchemaFields, configFieldText as pluginConfigFieldTextValue, localizedConfigHint, splitModelPatterns as splitPluginModelPatterns, type ExtensionConfigField as PluginSchemaField } from "./extension-config";
import type { ExtensionConfigDeclaration } from "../../shared/extension-config";
import type { Model, ModelCapabilityGroups, ModelCapabilityKind, ResourceItem } from "./types";
import { type PluginConfigGroup, type ModelPatternOption } from './workspace-types';
import { isRecord } from './workspace-message-format';

export function pluginSchemaFields(resource: { manifest?: ExtensionConfigDeclaration }, config: Record<string, unknown>, locale: string): PluginSchemaField[] {
  const schema = resource.manifest?.configSchema;
  if (!isRecord(schema) || !isRecord(schema.properties)) return [];
  return flattenPluginSchemaFields(schema.properties, resource.manifest?.uiHints ?? {}, config, "", locale);
}

export function pluginConfigGroups(resource: ResourceItem, fields: PluginSchemaField[], locale: string): PluginConfigGroup[] {
  if (fields.some((field) => !field.path.includes("."))) return [];
  const roots = fields.map((field) => pluginFieldRoot(field.path)).filter(Boolean);
  const uniqueRoots = [...new Set(roots)];
  if (uniqueRoots.length < 2) return [];
  return uniqueRoots.map((id) => ({
    id,
    label: localizedConfigHint(resource.manifest?.uiHints?.[id], locale).label ?? id
  }));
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
      label: currentInterfaceText()("manualModelValue", { value }),
      provider: "manual",
      providerLabel: currentInterfaceText()("manualModelProvider"),
      kind: field.modelKind
    }));
  return [...missingOptions, ...options];
}

export function isModelFallbackPluginField(field: PluginSchemaField): boolean {
  return field.path.endsWith(".model.fallbacks");
}
