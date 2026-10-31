/** Shared SDK path contract, also used by the host policy and persistence layers. */
import { dirname, isAbsolute, join, posix, relative, resolve } from "node:path";
import { lstatSync, mkdirSync, realpathSync } from "node:fs";
import { effectiveExtensionDataScopes, extensionDataScopeError, extensionDataScopeOrder, type ExtensionDataScope, type ExtensionInstallationScope } from "./extension-scopes.ts";
export type { ExtensionDataScope } from "./extension-scopes.ts";

export type ExtensionKind = "app" | "plugin" | "skill";
type DataDirectoryKey = ExtensionDataScope | "default" | "globalDefaults" | "systemDefaults";
export type ExtensionDataDirectories = Readonly<Partial<Record<DataDirectoryKey, string>>>;
export type ExtensionDataScopeSelector = ExtensionDataScope | "default" | undefined;
export type ExtensionDataOptions = {
  id: string; kind?: ExtensionKind; projectDir: string; agentDir?: string; resourcesDir?: string;
  dataScopes?: readonly ExtensionDataScope[]; installationScope?: ExtensionInstallationScope;
};

function inside(parent: string, path: string): boolean {
  const value = relative(resolve(parent), resolve(path));
  return value === "" || value !== ".." && !value.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) && !isAbsolute(value);
}

/** Assign private storage independently of general working-directory restrictions. */
export function resolveExtensionDataDirectories(options: ExtensionDataOptions): ExtensionDataDirectories {
  const error = extensionDataScopeError(options.dataScopes ?? ["project"], options.installationScope);
  if (error) throw new Error(error);
  const scopes = effectiveExtensionDataScopes(options.dataScopes, options.installationScope);
  const owners = { project: options.projectDir, global: options.agentDir ? dirname(options.agentDir) : undefined, system: options.resourcesDir };
  const result: Partial<Record<DataDirectoryKey, string>> = {};
  for (const scope of scopes) {
    const owner = owners[scope];
    if (!owner) continue;
    const path = extensionDataPath(owner, options.id, options.kind);
    result[scope] = path;
  }
  const defaultScope = scopes.find(scope => scope !== "system");
  if (defaultScope && result[defaultScope]) result.default = result[defaultScope];
  // Installation/dataScopes determine allocated storage. Reading same-identity
  // higher-layer defaults never grants permission to write those layers.
  if (result.project && !result.global && owners.global) result.globalDefaults = extensionDataPath(owners.global, options.id, options.kind);
  if ((result.project || result.global) && !result.system && owners.system) result.systemDefaults = extensionDataPath(owners.system, options.id, options.kind);
  return Object.freeze(result);
}

/** Create writable directories at the host boundary; system resources stay read-only. */
export function prepareExtensionDataDirectories(options: ExtensionDataOptions): ExtensionDataDirectories {
  const data = resolveExtensionDataDirectories(options);
  if (data.project) ensureExtensionDataDirectory(options.projectDir, options.id, options.kind);
  if (data.global) ensureExtensionDataDirectory(dirname(options.agentDir!), options.id, options.kind);
  return data;
}

/** Only mounted paths reach a worker. Use POSIX joining even when the host is Windows. */
export function mapExtensionDataDirectories(data: ExtensionDataDirectories, mounts: readonly { source: string; target: string }[]): ExtensionDataDirectories {
  const result: Partial<Record<DataDirectoryKey, string>> = {};
  for (const [scope, path] of Object.entries(data)) {
    const mount = [...mounts].sort((a, b) => b.source.length - a.source.length).find(item => inside(item.source, path));
    if (mount) result[scope as keyof typeof result] = posix.join(mount.target, relative(mount.source, path).replaceAll("\\", "/"));
  }
  return Object.freeze(result);
}

export function requireExtensionDataDirectory(data: ExtensionDataDirectories, scope: ExtensionDataScope | "default" = "default"): string {
  if (!data[scope]) throw new Error(`Extension ${scope} data directory is unavailable in this execution context`);
  return data[scope];
}

/**
 * Return the visible data layers in their read precedence order.
 *
 * An omitted selector means layered lookup (project, then global, then
 * system). An explicit layer is strict and returns only that layer. `default`
 * is the declared writable layer and is also strict. Only host-assigned paths
 * are searched; workers receive these paths after mounting and translation.
 */
export function extensionDataSearchScopes(data: ExtensionDataDirectories, selector?: ExtensionDataScopeSelector): ExtensionDataScope[] {
  if (selector === "default") {
    const scope = (Object.entries(data).find(([key, value]) => key !== "default" && value === data.default)?.[0]) as ExtensionDataScope | undefined;
    return scope ? [scope] : [];
  }
  if (selector) return extensionDataReadDirectory(data, selector) ? [selector] : [];
  return extensionDataScopeOrder.filter(scope => Boolean(extensionDataReadDirectory(data, scope)));
}
export function extensionDataReadDirectory(data: ExtensionDataDirectories, scope: ExtensionDataScope): string | undefined {
  return data[scope] ?? (scope === "global" ? data.globalDefaults : scope === "system" ? data.systemDefaults : undefined);
}

/** Find a record across visible data layers while preserving the matched layer. */
export function findExtensionDataRecord<T>(data: ExtensionDataDirectories, selector: ExtensionDataScopeSelector, read: (directory: string, scope: ExtensionDataScope) => T | null | undefined): { value: T; scope: ExtensionDataScope } | null {
  for (const scope of extensionDataSearchScopes(data, selector)) {
    const directory = extensionDataReadDirectory(data, scope);
    if (!directory) continue;
    const value = read(directory, scope);
    if (value !== null && value !== undefined) return { value, scope };
  }
  return null;
}

/** Managed processes receive the same directory map exposed as `pinory.data`. */
export function extensionDataEnvironment(id: string, kind: ExtensionKind, data: ExtensionDataDirectories): Record<string, string> {
  return { PINORY_EXTENSION_ID: id, PINORY_EXTENSION_KIND: kind, PINORY_DATA_DIRS: JSON.stringify(data) };
}

/** Parse the single data-directory environment contract used by managed processes. */
export function parseExtensionDataEnvironment(value: string | undefined): ExtensionDataDirectories {
  if (value === undefined) throw new Error("Managed extension is missing PINORY_DATA_DIRS");
  let parsed: unknown;
  try { parsed = JSON.parse(value); }
  catch { throw new Error("Managed extension has invalid PINORY_DATA_DIRS JSON"); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Managed extension has invalid PINORY_DATA_DIRS object");
  const allowed = new Set<DataDirectoryKey>(["project", "global", "system", "default", "globalDefaults", "systemDefaults"]);
  const result: Partial<Record<DataDirectoryKey, string>> = {};
  for (const [key, path] of Object.entries(parsed)) {
    if (!allowed.has(key as DataDirectoryKey) || typeof path !== "string" || !path) {
      throw new Error("Managed extension has invalid PINORY_DATA_DIRS entry");
    }
    result[key as DataDirectoryKey] = path;
  }
  return Object.freeze(result);
}

/** One directory immediately under .pi/data; kinds cannot share private data. */
export function isValidExtensionIdentity(id: string, kind: ExtensionKind): boolean {
  if (kind === "skill") {
    // Skill names are user-facing and may be written in Chinese or another
    // Unicode script. Keep filesystem separators, controls, Windows-invalid
    // characters, and markup delimiters out because the identity is also
    // used in generated prompts.
    return /^[\p{L}\p{N}][^\u0000-\u001f\u007f<>:"/\\|?*&]{0,127}$/u.test(id)
      && !/[. ]$/u.test(id)
      && id !== "." && id !== "..";
  }
  return /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(id);
}

export function extensionDataSegments(id: string, kind: ExtensionKind): string[] {
  if (!isValidExtensionIdentity(id, kind)) throw new Error(`Invalid extension identity: ${id}`);
  const parts = kind === "app" ? id.split(":") : [id];
  if (parts.some(part => !part || part === "." || part === "..")) throw new Error(`Invalid extension identity: ${id}`);
  return [`${kind}.${encodeURIComponent(parts[0]!)}`, ...parts.slice(1)];
}

export function extensionDataPath(ownerRoot: string, id: string, kind: ExtensionKind = "plugin"): string {
  return join(resolve(ownerRoot), ".pi", "data", ...extensionDataSegments(id, kind));
}

/** Create components individually so a linked parent cannot redirect writes. */
export function ensureExtensionDataDirectory(ownerRoot: string, id: string, kind: ExtensionKind = "plugin"): string {
  let current = realpathSync(ownerRoot);
  for (const segment of [".pi", "data", ...extensionDataSegments(id, kind)]) {
    current = join(current, segment);
    try { mkdirSync(current); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    const stat = lstatSync(current);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(`Extension data path must be a directory without links: ${current}`);
  }
  return current;
}
