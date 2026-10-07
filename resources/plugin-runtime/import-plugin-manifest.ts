import type { JsonValue } from "./pinory-host.ts";

const manifestFields = [
  "description", "version", "lifecycle", "directoryAccess", "dataScopes", "projectServices", "serverApis",
  "skills", "configPanel", "uiPanels", "configSchema", "uiHints", "secrets", "secretProvider", "mcp",
  "channels", "contracts", "toolMetadata", "activation", "capabilitySets",
] as const;

/** Normalize an imported upstream manifest once, before the package enters discovery. */
export function importedPluginManifest(raw: Record<string, unknown>, fallbackId: string, runtimeEntries: string[]): Record<string, JsonValue> {
  const id = typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : fallbackId;
  const name = typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : id;
  const result: Record<string, JsonValue> = { id, name, runtimeEntries };
  for (const field of manifestFields) {
    if (raw[field] !== undefined) result[field] = JSON.parse(JSON.stringify(raw[field])) as JsonValue;
  }
  return result;
}
