import { statSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Check, type XSchema } from "typebox/schema";
import { discoverPluginResources, type PluginResource } from "./plugin-discovery.ts";
import { readPluginConfigState, readPluginManifest } from "./plugin-manifest.ts";
import { resolvePluginRuntimeEntry } from "./plugin-ui-panels.ts";
import type { JsonValue, UiPluginManifest } from "./types.ts";

export type UiRuntimeControlDescriptor = {
  id: string;
  surface: "session" | "tool" | "run" | "settings";
  label: string;
  description?: string;
  placement?: string;
  schema?: JsonValue;
  requiredScopes?: string[];
};

export type UiRuntimeHttpRoute = {
  path: string;
  auth: "gateway" | "plugin";
  match: "exact" | "prefix";
  handler: (...args: unknown[]) => unknown;
};

export type UiRuntimeSessionAction = {
  id: string;
  description?: string;
  schema?: JsonValue;
  requiredScopes?: string[];
  handler: (context: {
    pluginId: string;
    actionId: string;
    sessionKey?: string;
    payload?: JsonValue;
    client?: { scopes: string[] };
  }) => unknown;
};

export type UiRuntimeDiagnostic = {
  level: "warning" | "error";
  source: string;
  message: string;
};

export type PluginUiRuntime = {
  resource: PluginResource;
  manifest: UiPluginManifest;
  rootPath: string;
  descriptors: UiRuntimeControlDescriptor[];
  httpRoutes: UiRuntimeHttpRoute[];
  hostedMediaResolvers: Array<(mediaUrl: string) => string | null | undefined | Promise<string | null | undefined>>;
  sessionActions: UiRuntimeSessionAction[];
  diagnostics: UiRuntimeDiagnostic[];
};

type LoadedRuntime = {
  entryPaths: string[];
  promise: Promise<PluginUiRuntime>;
};

const runtimeCache = new Map<string, LoadedRuntime>();
const runtimeGenerations = new Map<string, number>();
const controlSurfaces = new Set<UiRuntimeControlDescriptor["surface"]>(["session", "tool", "run", "settings"]);

export async function loadPluginUiRuntime(options: {
  projectDir: string;
  agentDir: string;
  pluginId: string;
}): Promise<PluginUiRuntime | undefined> {
  const match = findEnabledPluginRuntime(options);
  if (!match || match.manifest.runtimeEntries.length === 0) return undefined;
  const entries = match.manifest.runtimeEntries.map((entry) => resolvePluginRuntimeEntry(match.resource.path, entry));
  const entryPaths = entries.map((entry) => entry.entryPath);
  const key = `${options.projectDir}\0${options.agentDir}\0${options.pluginId}`;
  const cached = runtimeCache.get(key);
  if (cached && sameEntryPaths(cached.entryPaths, entryPaths)) return cached.promise;

  const generation = runtimeGenerations.get(key) ?? 0;
  const runtime = createRuntime(match.resource, match.manifest, entries[0]!.rootPath);
  const promise = (async () => {
    for (const entry of entries) {
      const moduleValue = await importRuntimeEntry(entry.entryPath, generation);
      await registerRuntimeEntry(runtime, {
        projectDir: options.projectDir,
        agentDir: options.agentDir,
        manifest: match.manifest,
        entryPath: entry.entryPath,
        moduleValue
      });
    }
    return runtime;
  })().catch((error: unknown) => {
    runtimeCache.delete(key);
    throw error;
  });
  runtimeCache.set(key, { entryPaths, promise });
  return promise;
}

export function invalidatePluginUiRuntime(pluginPath: string): void {
  for (const [key, loaded] of runtimeCache) {
    if (!loaded.entryPaths.some((entryPath) => sameOrInside(pluginPath, entryPath))) continue;
    runtimeCache.delete(key);
    runtimeGenerations.set(key, (runtimeGenerations.get(key) ?? 0) + 1);
  }
}

function findEnabledPluginRuntime(options: {
  projectDir: string;
  agentDir: string;
  pluginId: string;
}): { resource: PluginResource; manifest: UiPluginManifest } | undefined {
  const matches = discoverPluginResources({ cwd: options.projectDir, agentDir: options.agentDir })
    .flatMap((resource) => {
      const manifest = readPluginManifest(resource.path);
      return manifest.id === options.pluginId ? [{ resource, manifest }] : [];
    });
  if (matches.length > 1) throw new Error(`Plugin runtime is ambiguous: ${options.pluginId}`);
  return matches[0];
}

async function importRuntimeEntry(entryPath: string, generation: number): Promise<Record<string, unknown>> {
  const url = new URL(pathToFileURL(entryPath).href);
  url.searchParams.set("piagentui", `${statSync(entryPath).mtimeMs}-${generation}`);
  return await import(url.href) as Record<string, unknown>;
}

function createRuntime(resource: PluginResource, manifest: UiPluginManifest, rootPath: string): PluginUiRuntime {
  return {
    resource,
    manifest,
    rootPath,
    descriptors: [],
    httpRoutes: [],
    hostedMediaResolvers: [],
    sessionActions: [],
    diagnostics: []
  };
}

async function registerRuntimeEntry(runtime: PluginUiRuntime, options: {
  projectDir: string;
  agentDir: string;
  manifest: UiPluginManifest;
  entryPath: string;
  moduleValue: Record<string, unknown>;
}): Promise<void> {
  const defaultExport = options.moduleValue.default;
  const register = typeof defaultExport === "function"
    ? defaultExport
    : isRuntimePluginObject(defaultExport)
      ? defaultExport.register
      : typeof options.moduleValue.register === "function"
        ? options.moduleValue.register
        : options.moduleValue.activate;
  if (typeof register !== "function") {
    addDiagnostic(runtime, "warning", options.entryPath, "UI runtime entry has no register function");
    return;
  }

  const pluginConfig = readPluginConfigState(options.projectDir, options.manifest.id, options.manifest, options.agentDir).effective;
  const registerControlUiDescriptor = (value: unknown) => registerControlDescriptor(runtime, options.entryPath, value);
  const registerHttpRoute = (value: unknown) => registerRuntimeHttpRoute(runtime, options.entryPath, value);
  const registerHostedMediaResolver = (value: unknown) => {
    if (typeof value !== "function") {
      addDiagnostic(runtime, "error", options.entryPath, "Hosted media resolver registration requires a function");
      return;
    }
    runtime.hostedMediaResolvers.push(value as PluginUiRuntime["hostedMediaResolvers"][number]);
  };
  const registerSessionAction = (value: unknown) => registerRuntimeSessionAction(runtime, options.entryPath, value);
  const noop = () => undefined;
  const apiTarget: Record<string, unknown> = {
    id: options.manifest.id,
    name: options.manifest.name ?? options.manifest.id,
    version: options.manifest.version,
    description: options.manifest.description,
    source: options.entryPath,
    rootDir: runtime.rootPath,
    registrationMode: "full",
    config: { plugins: { entries: { [options.manifest.id]: { enabled: true, config: pluginConfig } } } },
    pluginConfig,
    runtime: Object.freeze({}),
    logger: Object.freeze({ info: noop, warn: noop, error: noop, debug: noop }),
    resolvePath: (value: string) => resolve(runtime.rootPath, value),
    registerControlUiDescriptor,
    registerHttpRoute,
    registerHostedMediaResolver,
    registerSessionAction
  };

  apiTarget.session = {
    state: { registerSessionExtension: noop },
    workflow: {
      enqueueNextTurnInjection: async (injection: unknown) => ({
        enqueued: false,
        id: "",
        sessionKey: isRecord(injection) && typeof injection.sessionKey === "string" ? injection.sessionKey : ""
      }),
      registerSessionSchedulerJob: noop,
      sendSessionAttachment: async () => ({ ok: false, error: "not available in UI runtime" }),
      scheduleSessionTurn: async () => undefined,
      unscheduleSessionTurnsByTag: async () => ({ removed: 0, failed: 0 })
    },
    controls: { registerControlUiDescriptor, registerSessionAction }
  };
  apiTarget.agent = {
    events: {
      registerAgentEventSubscription: noop,
      emitAgentEvent: () => ({ emitted: false, reason: "not available in UI runtime" })
    }
  };
  apiTarget.runContext = { setRunContext: () => false, getRunContext: noop, clearRunContext: noop };
  apiTarget.lifecycle = { registerRuntimeLifecycle: noop };

  const api = new Proxy(apiTarget, {
    get(target, property, receiver) {
      if (Reflect.has(target, property)) return Reflect.get(target, property, receiver);
      if (typeof property === "string" && (property.startsWith("register") || property === "on")) return noop;
      return undefined;
    }
  });
  await (register as (api: unknown) => unknown)(api);
}

function registerControlDescriptor(runtime: PluginUiRuntime, source: string, value: unknown): void {
  if (!isRecord(value)) {
    addDiagnostic(runtime, "error", source, "Control UI descriptor must be an object");
    return;
  }
  const id = readNonEmptyString(value.id);
  const legacyName = readNonEmptyString(value.name);
  const label = readNonEmptyString(value.label) ?? legacyName;
  const surface = controlSurfaces.has(value.surface as UiRuntimeControlDescriptor["surface"])
    ? value.surface as UiRuntimeControlDescriptor["surface"]
    : value.surface === undefined
      ? "session"
      : undefined;
  if (!id || !label || !surface) {
    addDiagnostic(runtime, "error", source, "Control UI descriptor requires id, surface, and label");
    return;
  }
  if (runtime.descriptors.some((item) => item.id === id)) {
    addDiagnostic(runtime, "error", source, `Control UI descriptor already registered: ${id}`);
    return;
  }
  const schema = toJsonValue(value.schema);
  const requiredScopes = readStringArray(value.requiredScopes);
  runtime.descriptors.push({
    id,
    surface,
    label,
    ...(readNonEmptyString(value.description) ? { description: readNonEmptyString(value.description) } : {}),
    ...(readNonEmptyString(value.placement) ? { placement: readNonEmptyString(value.placement) } : {}),
    ...(schema !== undefined ? { schema } : {}),
    ...(requiredScopes.length > 0 ? { requiredScopes } : {})
  });
}

export function isPluginUiActionPayloadValid(schema: JsonValue | undefined, payload: JsonValue | undefined): boolean {
  if (schema === undefined) return true;
  if (!isJsonSchema(schema)) return false;
  try {
    return Check(schema as unknown as XSchema, payload);
  } catch {
    return false;
  }
}

function registerRuntimeHttpRoute(runtime: PluginUiRuntime, source: string, value: unknown): void {
  if (!isRecord(value) || typeof value.handler !== "function") {
    addDiagnostic(runtime, "error", source, "HTTP route registration requires path and handler");
    return;
  }
  const path = normalizeRuntimeRoutePath(value.path);
  const auth = value.auth === "gateway" || value.auth === "plugin" ? value.auth : undefined;
  const match = value.match === "prefix" ? "prefix" : "exact";
  if (!path || !auth) {
    addDiagnostic(runtime, "error", source, "HTTP route registration requires a valid path and auth mode");
    return;
  }
  if (runtime.httpRoutes.some((item) => item.path === path && item.match === match)) {
    addDiagnostic(runtime, "error", source, `HTTP route already registered: ${path} (${match})`);
    return;
  }
  runtime.httpRoutes.push({ path, auth, match, handler: value.handler as UiRuntimeHttpRoute["handler"] });
}

function registerRuntimeSessionAction(runtime: PluginUiRuntime, source: string, value: unknown): void {
  if (!isRecord(value) || typeof value.handler !== "function") {
    addDiagnostic(runtime, "error", source, "Session action registration requires id and handler");
    return;
  }
  const id = readNonEmptyString(value.id);
  if (!id) {
    addDiagnostic(runtime, "error", source, "Session action registration requires id and handler");
    return;
  }
  if (runtime.sessionActions.some((item) => item.id === id)) {
    addDiagnostic(runtime, "error", source, `Session action already registered: ${id}`);
    return;
  }
  const schema = toJsonValue(value.schema);
  if (value.schema !== undefined && !isJsonSchema(schema)) {
    addDiagnostic(runtime, "error", source, `Session action schema must be a JSON schema object or boolean: ${id}`);
    return;
  }
  const requiredScopes = readStringArray(value.requiredScopes);
  runtime.sessionActions.push({
    id,
    ...(readNonEmptyString(value.description) ? { description: readNonEmptyString(value.description) } : {}),
    ...(schema !== undefined ? { schema } : {}),
    ...(requiredScopes.length > 0 ? { requiredScopes } : {}),
    handler: value.handler as UiRuntimeSessionAction["handler"]
  });
}

function normalizeRuntimeRoutePath(value: unknown): string | undefined {
  const path = readNonEmptyString(value);
  if (!path || !path.startsWith("/") || path.includes("\\") || path.includes("\0") || /[?#]/.test(path)) return undefined;
  if (path.split("/").some((part) => part === "." || part === "..")) return undefined;
  return path.length > 1 ? path.replace(/\/+$/, "") : path;
}

function addDiagnostic(runtime: PluginUiRuntime, level: UiRuntimeDiagnostic["level"], source: string, message: string): void {
  runtime.diagnostics.push({ level, source, message });
}

function sameEntryPaths(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((entryPath, index) => entryPath === right[index]);
}

function sameOrInside(parentPath: string, targetPath: string): boolean {
  const parent = parentPath.replace(/[\\/]+$/, "").toLowerCase();
  const target = targetPath.toLowerCase();
  return target === parent || target.startsWith(`${parent}\\`) || target.startsWith(`${parent}/`);
}

function isRuntimePluginObject(value: unknown): value is { register: (api: unknown) => unknown } {
  return isRecord(value) && typeof value.register === "function";
}

function readNonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const normalized = readNonEmptyString(item);
    return normalized ? [normalized] : [];
  });
}

function toJsonValue(value: unknown): JsonValue | undefined {
  if (value === undefined) return undefined;
  if (value === null || typeof value === "boolean" || typeof value === "string") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (Array.isArray(value)) {
    return value.map((item) => toJsonValue(item)).filter((item): item is JsonValue => item !== undefined);
  }
  if (!isRecord(value)) return undefined;
  const result: Record<string, JsonValue> = {};
  for (const [key, item] of Object.entries(value)) {
    const jsonValue = toJsonValue(item);
    if (jsonValue !== undefined) result[key] = jsonValue;
  }
  return result;
}

function isJsonSchema(value: JsonValue | undefined): value is boolean | Record<string, JsonValue> {
  return typeof value === "boolean" || isRecord(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
