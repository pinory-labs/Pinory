/** Migrate only functional-model settings. Preserve providers, credentials and unknown fields. */
export function migrateCapabilityModelSettings(config: Record<string, unknown>): boolean {
  const ui = record(config.pinory ?? config.piagentui);
  const groups = record(ui?.capabilityModels);
  if (!groups) return false;
  let changed = false;
  for (const group of Object.values(groups)) {
    const models = record(group)?.models;
    if (!Array.isArray(models)) continue;
    for (const value of models) {
      const model = record(value);
      if (!model) continue;
      for (const key of ["defaultImageSize", "defaultVideoSize"]) {
        if (Object.hasOwn(model, key)) { delete model[key]; changed = true; }
      }
      const fields = {
        transport: ["referenceImageFormat", "imageResponseMode", "videoCreateEndpointMode", "speechFormatMode", "transcriptionFormatMode"],
        capabilities: ["mediaOperations", "maxInputImages"],
        limits: ["maxInputBytes", "maxInputImageSide", "maxInputImagePixels"]
      };
      for (const [target, keys] of Object.entries(fields)) {
        const details = { ...record(model[target]) };
        for (const key of keys) {
          if (!Object.hasOwn(model, key)) continue;
          const raw = model[key];
          const name = key === "mediaOperations" ? "operations" : key;
          const useful = Array.isArray(raw) ? raw.length > 0 : typeof raw === "number" ? raw > 0
            : typeof raw === "string" && raw !== "auto" && raw !== "";
          if (useful && !Object.hasOwn(details, name)) details[name] = raw;
          delete model[key];
          changed = true;
        }
        if (Object.keys(details).length) model[target] = details;
      }
    }
  }
  if (changed) ui!.capabilityConfigVersion = 2;
  return changed;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
