/** Declaration checks only. Pi and the MCP SDK still validate actual arguments. */
export class ToolInputError extends Error {}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const types = new Set(["string", "number", "integer", "boolean", "object", "array", "null"]);
const maps = new Set(["properties", "patternProperties", "$defs", "definitions", "dependentSchemas"]);
const lists = new Set(["anyOf", "oneOf", "allOf", "prefixItems"]);
const children = new Set(["items", "additionalProperties", "additionalItems", "contains", "propertyNames",
  "not", "if", "then", "else", "unevaluatedProperties", "unevaluatedItems"]);

// Keep untrusted labels bounded. Never include example values, defaults or descriptions in errors.
function label(name: string) {
  return name.slice(0, 96).replace(/[\x00-\x1f\x7f]/g, "?");
}

function issue(schema: unknown, path: string, depth: number): string | undefined {
  if (depth > 64) return `${path}: schema nesting exceeds 64 levels`;
  if (depth && typeof schema === "boolean") return;
  if (!isRecord(schema)) return `${path}: expected a schema object`;
  const { type, properties, required, patternProperties } = schema;
  if (depth === 0 && type !== undefined && type !== "object") return `${path}.type: expected object`;
  if (type !== undefined) {
    const values = Array.isArray(type) ? type : [type];
    if (!values.length || values.some(t => !types.has(t)) || new Set(values).size !== values.length)
      return `${path}.type: invalid JSON Schema type`;
  }
  if (required !== undefined) {
    if (!Array.isArray(required) || required.some(key => typeof key !== "string") || new Set(required).size !== required.length)
      return `${path}.required: expected unique field names`;
    // A branch can require a field supplied by a parent, or by an open dictionary.
    // Only a closed object without patterns forbids every undeclared name.
    const closed = schema.additionalProperties === false && !(isRecord(patternProperties) && Object.keys(patternProperties).length);
    for (const key of required) {
      const disallowed = isRecord(properties) && Object.hasOwn(properties, key) ? properties[key] === false : closed;
      if (disallowed)
        return `${path}.required: "${label(key)}" is required but not allowed by properties`;
    }
  }
  // Walk only schema positions: "title", "required", etc. can themselves be field names.
  for (const [key, value] of Object.entries(schema)) {
    if (maps.has(key)) {
      if (!isRecord(value)) return `${path}.${key}: expected a schema map`;
      for (const [field, child] of Object.entries(value)) {
        const error = issue(child, `${path}.${key}.${label(field)}`, depth + 1);
        if (error) return error;
      }
    } else if (lists.has(key) || key === "items" && Array.isArray(value)) {
      if (!Array.isArray(value) || !value.length) return `${path}.${key}: expected a non-empty schema list`;
      for (let i = 0; i < value.length; i++) {
        const error = issue(value[i], `${path}.${key}[${i}]`, depth + 1);
        if (error) return error;
      }
    } else if (children.has(key)) {
      const error = issue(value, `${path}.${key}`, depth + 1);
      if (error) return error;
    }
  }
}

export function toolInputError(name: string, schema: unknown): ToolInputError | undefined {
  const reason = issue(schema, "inputSchema", 0);
  if (reason) return new ToolInputError(`${label(name)}: ${reason.length > 512 ? `${reason.slice(0, 205)}...${reason.slice(-304)}` : reason}`);
}

/** Static preflight never starts a server or executes code from the package. */
export function assertManifestToolInputs(manifest: Record<string, unknown>) {
  if (!isRecord(manifest.mcp) || !isRecord(manifest.mcp.servers)) return;
  for (const [id, server] of Object.entries(manifest.mcp.servers)) {
    if (!isRecord(server)) continue;
    const adapter = isRecord(server.adapter) ? server.adapter : undefined;
    const tools = adapter ? adapter.tools : server.tools;
    const source = `mcp.servers.${label(id)}.${adapter ? "adapter." : ""}tools`;
    if (!adapter && tools === undefined) continue;
    if (!Array.isArray(tools)) throw new ToolInputError(`${source}: expected a tool list`);
    for (const [index, tool] of tools.entries()) {
      if (!isRecord(tool) || typeof tool.name !== "string" || !tool.name.trim())
        throw new ToolInputError(`${source}[${index}]: missing tool name`);
      if (!adapter && tool.inputSchema === undefined) continue;
      const error = toolInputError(tool.name, tool.inputSchema);
      if (error) throw new ToolInputError(`${source}[${index}] ${error.message}`);
    }
  }
}
