import { readFile, mkdir, writeFile, rename, rm } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { randomUUID } from "node:crypto";
import { extensionDataReadDirectory, extensionDataSearchScopes, requireExtensionDataDirectory, type ExtensionDataDirectories, type ExtensionDataScope } from "./extension-data.ts";

type JsonObject = Record<string, unknown>;
const object = (value: unknown): value is JsonObject => value !== null && typeof value === "object" && !Array.isArray(value);
function validate(value: unknown): void {
  if (Array.isArray(value)) { value.forEach(validate); return; }
  if (object(value)) for (const [key, child] of Object.entries(value)) {
    if (["__proto__", "constructor", "prototype"].includes(key)) throw new Error("Unsafe settings key");
    validate(child);
  }
}
function recordFile(root: string, name: string) {
  if (!name || isAbsolute(name) || /[:\u0000]/.test(name) || name.split(/[\\/]/).some(part => !part || part === "." || part === "..")) throw new Error("Invalid extension settings file");
  return join(root, name);
}
async function read(file: string): Promise<JsonObject> {
  let text: string;
  try { text = await readFile(file, "utf8"); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return {}; throw error; }
  const value = JSON.parse(text.replace(/^\uFEFF/, ""));
  if (!object(value)) throw new Error("Extension settings must contain a JSON object");
  validate(value);
  return value;
}
/** Values inherit field by field. An account/credentials object can be named in
 * atomicPaths so fields from two different accounts can never be mixed. */
export async function readLayeredExtensionSettings(data: ExtensionDataDirectories, name: string,
  options: { scope?: ExtensionDataScope | "default"; atomicPaths?: readonly string[] } = {}) {
  const value: JsonObject = {}, sources: Record<string, ExtensionDataScope> = {};
  const merge = (target: JsonObject, patch: JsonObject, scope: ExtensionDataScope, prefix = "") => {
    for (const [key, item] of Object.entries(patch)) {
      if (["__proto__", "constructor", "prototype"].includes(key)) throw new Error("Unsafe settings key");
      const path = prefix ? `${prefix}.${key}` : key;
      if (object(item) && !options.atomicPaths?.includes(path)) {
        if (!object(target[key])) { target[key] = {}; delete sources[path]; }
        merge(target[key] as JsonObject, item, scope, path);
      } else {
        // Validate atomic subtrees too; parsing JSON does not make special keys safe.
        for (const old of Object.keys(sources)) if (old === path || old.startsWith(`${path}.`)) delete sources[old];
        target[key] = structuredClone(item); sources[path] = scope;
      }
    }
  };
  for (const scope of [...extensionDataSearchScopes(data, options.scope)].reverse()) {
    const directory = extensionDataReadDirectory(data, scope); if (directory) merge(value, await read(recordFile(directory, name)), scope);
  }
  return { value, sources };
}
/** Save only the chosen writable layer. Omitted keys inherit again; a null value
 * is an explicit value. Higher-layer records are never silently edited. */
export async function writeLayeredExtensionSettings(data: ExtensionDataDirectories, name: string, value: JsonObject,
  scope: "project" | "global" | "default" = "default") {
  if (!object(value)) throw new Error("Extension settings must contain a JSON object");
  validate(value);
  const directory = requireExtensionDataDirectory(data, scope), file = recordFile(directory, name);
  await mkdir(dirname(file), { recursive: true }); const stage = `${file}.${randomUUID()}.tmp`;
  try { await writeFile(stage, JSON.stringify(value, null, 2) + "\n", { flag: "wx" }); await rename(stage, file); }
  finally { await rm(stage, { force: true }); }
}
