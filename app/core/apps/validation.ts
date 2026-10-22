import { createRequire } from "node:module";
import type { XSchema } from "typebox/schema";

// Manifest discovery only validates schema declarations. Load the value engine
// on its first actual use, keeping this API synchronous (Node 22.21+ require ESM).
const require = createRequire(import.meta.url);
let check: typeof import("typebox/schema").Check | undefined;

export const maxAppStateBytes = 2 * 1024 * 1024;

/** Validate before serializing: JSON.stringify silently loses undefined/NaN. */
export function checkAppValue(value: unknown, schema?: unknown): string {
  const ancestors = new Set<object>();
  const inspect = (item: unknown, depth: number): void => {
    if (depth > 64) throw new Error("App JSON nesting is too deep");
    if (item === null || typeof item === "string" || typeof item === "boolean") return;
    if (typeof item === "number" && Number.isFinite(item)) return;
    if (typeof item !== "object" || !item || ancestors.has(item)) throw new Error("App value must be finite, acyclic JSON");
    if (!Array.isArray(item) && Object.getPrototypeOf(item) !== Object.prototype && Object.getPrototypeOf(item) !== null) throw new Error("App value must be plain JSON");
    ancestors.add(item);
    if (Array.isArray(item)) {
      if (Object.keys(item).length !== item.length) throw new Error("App arrays must be dense JSON");
      for (const nested of item) inspect(nested, depth + 1);
    } else for (const [key, nested] of Object.entries(item)) {
      if (["__proto__", "prototype", "constructor"].includes(key)) throw new Error("Unsafe App JSON property");
      inspect(nested, depth + 1);
    }
    ancestors.delete(item);
  };
  inspect(value, 0);
  const text = JSON.stringify(value);
  if (Buffer.byteLength(text) > maxAppStateBytes) throw new Error("App 数据超过 2 MiB");
  if (schema !== undefined) {
    check ??= (require("typebox/schema") as typeof import("typebox/schema")).Check;
    if (!check(schema as XSchema, value)) throw new Error("App 数据不符合声明的结构");
  }
  return text;
}

/** Supported self-contained JSON Schema subset; references never resolve remotely. */
export function checkAppSchema(schema: unknown, depth = 0): void {
  if (schema === undefined || typeof schema === "boolean") return;
  if (depth > 32 || !schema || typeof schema !== "object" || Array.isArray(schema)) throw new Error("Invalid App schema");
  if (depth === 0) checkAppValue(schema);
  const types = ["null", "boolean", "object", "array", "number", "integer", "string"];
  for (const [key, value] of Object.entries(schema)) {
    if (["title", "description", "$schema"].includes(key)) { if (typeof value !== "string") throw new Error("Invalid App schema annotation"); }
    else if (key === "default" || key === "const") checkAppValue(value);
    else if (key === "type") {
      if (!(typeof value === "string" ? types.includes(value) : Array.isArray(value) && value.length > 0 && value.every(item => types.includes(item)))) throw new Error("Invalid App schema type");
    } else if (key === "properties" || key === "patternProperties") {
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid App schema properties");
      for (const [name, child] of Object.entries(value)) { if (key === "patternProperties") new RegExp(name); checkAppSchema(child, depth + 1); }
    } else if (["items", "additionalProperties", "not", "contains"].includes(key)) checkAppSchema(value, depth + 1);
    else if (["allOf", "anyOf", "oneOf", "prefixItems"].includes(key)) {
      if (!Array.isArray(value) || !value.length) throw new Error("Invalid App schema alternatives");
      for (const child of value) checkAppSchema(child, depth + 1);
    } else if (key === "required") {
      if (!Array.isArray(value) || !value.every(item => typeof item === "string")) throw new Error("Invalid App schema required");
    } else if (key === "enum") { if (!Array.isArray(value) || !value.length) throw new Error("Invalid App schema enum"); checkAppValue(value); }
    else if (key === "pattern") { if (typeof value !== "string") throw new Error("Invalid App schema pattern"); new RegExp(value); }
    else if (key === "uniqueItems") { if (typeof value !== "boolean") throw new Error("Invalid App schema uniqueItems"); }
    else if (["minLength", "maxLength", "minItems", "maxItems", "minProperties", "maxProperties", "minContains", "maxContains"].includes(key)) {
      if (!Number.isSafeInteger(value) || Number(value) < 0) throw new Error("Invalid App schema limit");
    } else if (["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf"].includes(key)) {
      if (typeof value !== "number" || !Number.isFinite(value) || (key === "multipleOf" && value <= 0)) throw new Error("Invalid App schema number");
    } else throw new Error(`Unsupported App schema keyword: ${key}`);
  }
}
