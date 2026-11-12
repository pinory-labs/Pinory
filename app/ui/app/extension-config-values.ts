function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null && !Array.isArray(value); }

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

