type JsonObject = Record<string, unknown>;

export const mcpSensitiveMask = "[REDACTED]";
export const mcpSecretReferencePrefix = "piagentui-secret://";

const sensitiveKeyPattern = /(?:authorization|api[-_]?key|access[-_]?token|refresh[-_]?token|password|passwd|secret|cookie|credential|private[-_]?key)/i;

export function collectSensitiveValues(value: unknown, schema: unknown): string[] {
  const values = new Set<string>();
  collect(value, schema, values);
  return [...values];
}

export function redactMcpValue(value: unknown, schema?: unknown, sensitiveValues: string[] = []): unknown {
  if (isSensitiveSchema(schema)) return mcpSensitiveMask;
  if (typeof value === "string") return redactMcpText(value, sensitiveValues);
  if (Array.isArray(value)) {
    const itemSchema = isObject(schema) ? schema.items : undefined;
    return value.map((item) => redactMcpValue(item, itemSchema, sensitiveValues));
  }
  if (!isObject(value)) return value;

  const properties = isObject(schema) && isObject(schema.properties) ? schema.properties : {};
  const result: JsonObject = {};
  for (const [key, item] of Object.entries(value)) {
    const propertySchema = properties[key];
    result[key] = sensitiveKeyPattern.test(key)
      ? mcpSensitiveMask
      : redactMcpValue(item, propertySchema, sensitiveValues);
  }
  return result;
}

export function redactMcpText(value: string, sensitiveValues: string[] = []): string {
  let result = value
    .replace(/piagentui-secret:\/\/[A-Za-z0-9-]+/g, mcpSensitiveMask)
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, `Bearer ${mcpSensitiveMask}`)
    .replace(/((?:["']?(?:authorization|api[-_]?key|access[-_]?token|refresh[-_]?token|password|passwd|secret|cookie|credential|private[-_]?key)["']?)\s*[=:]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi, `$1${mcpSensitiveMask}`);
  for (const secret of sensitiveValues) {
    if (secret.length < 3) continue;
    result = result.split(secret).join(mcpSensitiveMask);
  }
  return result;
}

export function externalizeMcpSensitiveValues(
  value: unknown,
  schema: unknown,
  store: (value: unknown) => string
): unknown {
  if (isSensitiveSchema(schema)) {
    if (typeof value === "string" && value.startsWith(mcpSecretReferencePrefix)) return value;
    return store(value);
  }
  if (Array.isArray(value)) {
    const itemSchema = isObject(schema) ? schema.items : undefined;
    return value.map((item) => externalizeMcpSensitiveValues(item, itemSchema, store));
  }
  if (!isObject(value)) return value;
  const properties = isObject(schema) && isObject(schema.properties) ? schema.properties : {};
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [
    key,
    externalizeMcpSensitiveValues(item, properties[key], store)
  ]));
}

export function hydrateMcpSensitiveValues(value: unknown, secrets: ReadonlyMap<string, unknown>): unknown {
  if (typeof value === "string" && value.startsWith(mcpSecretReferencePrefix)) {
    if (!secrets.has(value)) throw new Error("Sensitive MCP value is no longer available; provide it again");
    return secrets.get(value);
  }
  if (Array.isArray(value)) return value.map((item) => hydrateMcpSensitiveValues(item, secrets));
  if (!isObject(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, hydrateMcpSensitiveValues(item, secrets)]));
}

function collect(value: unknown, schema: unknown, values: Set<string>): void {
  if (isSensitiveSchema(schema)) {
    collectScalarStrings(value, values);
    return;
  }
  if (Array.isArray(value)) {
    const itemSchema = isObject(schema) ? schema.items : undefined;
    for (const item of value) collect(item, itemSchema, values);
    return;
  }
  if (!isObject(value)) return;
  const properties = isObject(schema) && isObject(schema.properties) ? schema.properties : {};
  for (const [key, item] of Object.entries(value)) {
    if (sensitiveKeyPattern.test(key)) collectScalarStrings(item, values);
    else collect(item, properties[key], values);
  }
}

function collectScalarStrings(value: unknown, values: Set<string>): void {
  if (typeof value === "string" && value.length > 0) {
    values.add(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectScalarStrings(item, values);
    return;
  }
  if (!isObject(value)) return;
  for (const item of Object.values(value)) collectScalarStrings(item, values);
}

function isSensitiveSchema(value: unknown): boolean {
  return isObject(value) && value["x-piagentui-sensitive"] === true;
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
