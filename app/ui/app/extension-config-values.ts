function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null && !Array.isArray(value); }

export function setNestedConfigValue(config: Record<string, unknown>, path: string, value: unknown): Record<string, unknown> {
  const parts = path.split(".");
  if (parts.some(part => ["__proto__", "constructor", "prototype"].includes(part))) {
    throw new Error("Invalid configuration path");
  }
  const result = cloneConfig(config);
  let current: Record<string, unknown> = result;
  const parents: { object: Record<string, unknown>; key: string }[] = [];
  for (const part of parts.slice(0, -1)) {
    const next = current[part];
    if (!isRecord(next) && value === undefined) return result;
    const nextObject = isRecord(next) ? { ...next } : {};
    parents.push({ object: current, key: part });
    current[part] = nextObject;
    current = nextObject;
  }
  const key = parts[parts.length - 1];
  // Empty text is an explicit choice; only an absent value removes the field.
  if (value === undefined) {
    if (!Object.hasOwn(current, key)) return result;
    delete current[key];
    for (const parent of parents.reverse()) {
      if (Object.keys(current).length) break;
      delete parent.object[parent.key];
      current = parent.object;
    }
  } else {
    current[key] = value;
  }
  return result;
}

export function cloneConfig(config: Record<string, unknown>): Record<string, unknown> {
  return JSON.parse(JSON.stringify(config)) as Record<string, unknown>;
}

export function sameJsonObject(left: Record<string, unknown>, right: Record<string, unknown>): boolean {
  return sameJsonValue(left, right);
}

function sameJsonValue(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right) && left.length === right.length
      && left.every((value, index) => sameJsonValue(value, right[index]));
  }
  if (!isRecord(left) || !isRecord(right)) return false;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every(key => Object.hasOwn(right, key) && sameJsonValue(left[key], right[key]));
}

