import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { resourceAppsDir, resourceExtensionsDir } from "./paths.ts";
import { isSameOrInsideDirectory, pathKey } from "./path-utils.ts";
import { extensionInstallations, type ExtensionInstallation } from "./extension-installations.ts";
import type { ExtensionResource } from "./extension-discovery.ts";
import { readAppResource, type AppResource } from "./apps/resource.ts";
import { readPluginResource, pluginResourceState } from "./plugin-discovery.ts";
import { extensionEntry, extensionSettingsDocuments } from "./extension-settings.ts";
import type { ExtensionKind } from "../shared/extension-runtime.ts";

export type IndexedResource = (AppResource & { kind: "app"; enabled: boolean }) | (ExtensionResource & { kind: "plugin" });
type PackageRecord = { installation: ExtensionInstallation; files: string[]; revision: string; identityRevision: string; resource?: IndexedResource };
type Index = { topology: string; packages: PackageRecord[]; settingsRevision: string; resources: Map<string, IndexedResource> };
const indexes = new Map<string, Index>();
function signature(file: string): string {
  try { const link = lstatSync(file), s = link.isSymbolicLink() ? statSync(file) : link;
    return `${s.dev}:${s.ino}:${s.size}:${s.mtimeMs}:${s.ctimeMs}:${s.mode}:${link.isSymbolicLink() ? realpathSync(file) : ""}`; }
  catch (error) { if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return "missing"; throw error; }
}

function installationFiles(item: ExtensionInstallation, kind: ExtensionKind): string[] {
  const files = new Set<string>();
  files.add(join(item.path, 'pinory-package.json'));
  files.add(join(item.path, ".pinory-origin.json"));
  const manifest = join(item.path, kind === "app" ? "app.json" : "plugin.json");
  for (const file of [item.path, manifest, join(item.path, "index.ts"), join(item.path, "index.js")]) files.add(file);
  // Asset existence and symlink checks are part of manifest validity. Watch declared
  // assets even for an invalid package so repairing a nested file takes effect.
  let nodes = 0;
  const add = (value: string) => {
    let file = resolve(item.path, value);
    while (file !== item.path && isSameOrInsideDirectory(item.path, file)) { files.add(file); file = dirname(file); }
  };
  const visit = (value: unknown): void => {
    if (++nodes > 4096 || !value || typeof value !== "object") return;
    for (const [key, field] of Object.entries(value)) {
      if (["entry", "rpcEntry"].includes(key) && typeof field === "string") add(field);
      if (["skills", "runtimeEntries"].includes(key) && Array.isArray(field)) for (const path of field) if (typeof path === "string") add(path);
      if (key === "iconAsset" && typeof field === "string" && "entry" in value && typeof value.entry === "string") add(join(dirname(value.entry), field));
      if (field && typeof field === "object") visit(field);
    }
  };
  try { if (lstatSync(manifest).size <= 2 * 1024 * 1024) visit(JSON.parse(readFileSync(manifest, "utf8").replace(/^\uFEFF/, ""))); }
  catch { /* The discovery error stays authoritative; changes still invalidate. */ }
  return [...files];
}

/** Cache parsed discovery, never permission decisions. Stat revisions also detect
 * external edits synchronously, including disabled installations shadowing a lower layer. */
export function indexedExtensionResources<K extends ExtensionKind>(cwd: string, agentDir: string, kind: K): Map<string, Extract<IndexedResource, { kind: K }>>;
export function indexedExtensionResources(cwd: string, agentDir: string, kind: ExtensionKind): Map<string, IndexedResource> {
  return resolveIndex(cwd, agentDir, kind).resources;
}

/** Reuse parsed package metadata while preserving discovery's filtering and
 * invalid-plugin behavior. Filesystem signatures are still checked per call. */
export function discoverIndexedExtensionResources(options: {
  cwd: string;
  agentDir: string;
  kind?: ExtensionKind;
  includeDisabled?: boolean;
  tolerateInvalid?: boolean;
}): ExtensionResource[] {
  const kinds: ExtensionKind[] = options.kind ? [options.kind] : ["plugin", "app"];
  const resources = kinds.flatMap(kind => [...indexedExtensionResources(options.cwd, options.agentDir, kind).values()]);
  if (!options.tolerateInvalid) {
    const invalidPlugin = resources.find(resource => resource.kind === "plugin" && resource.error && !resource.compatibilityError);
    if (invalidPlugin?.error) throw new Error(invalidPlugin.error);
  }
  return resources.filter(resource => options.includeDisabled || resource.enabled);
}

function resolveIndex(cwd: string, agentDir: string, kind: ExtensionKind, targetId?: string): Index {
  const revisions = new Map<string, string>();
  const revisionFor = (files: string[]) => files.map(file => {
    let value = revisions.get(file);
    if (value === undefined) { value = signature(file); revisions.set(file, value); }
    return value;
  }).join("|");
  const key = JSON.stringify([pathKey(cwd), pathKey(agentDir), kind]);
  const folder = kind === "app" ? "apps" : "extensions";
  const roots = [kind === "app" ? resourceAppsDir : resourceExtensionsDir, join(agentDir, folder), join(cwd, ".pi", folder)];
  const topology = revisionFor(roots);
  const old = indexes.get(key);
  const previous = new Map(old?.packages.map(item => [pathKey(item.installation.path), item]));
  // Enumerate installation roots only when entries change. Package edits do
  // not invalidate unrelated parsed manifests, even across startup stages.
  const candidates = old?.topology === topology ? old.packages.map(item => item.installation) : extensionInstallations(cwd, agentDir, kind);
  let changed = old?.topology !== topology;
  const packages = candidates.map(installation => {
    const cached = previous.get(pathKey(installation.path));
    // IDs may differ from folder names and external manifest edits can create
    // a new override. Check identity metadata, but do not walk unrelated assets.
    const identityRevision = revisionFor([installation.path, join(installation.path, kind === "app" ? "app.json" : "plugin.json")]);
    if (cached && cached.identityRevision === identityRevision
      && (targetId !== undefined && cached.resource?.manifest.id !== targetId || cached.revision === revisionFor(cached.files))) return cached;
    changed = true;
    const files = installationFiles(installation, kind);
    const revision = revisionFor(files);
    let resource: IndexedResource | undefined;
    if (kind === "app") {
      const app = readAppResource(installation.path, installation.scope);
      if (app) {
        const iconRevision = app.manifest.apps.some(view => view.iconAsset)
          ? createHash("sha256").update(revision).digest("hex").slice(0, 24) : undefined;
        resource = { ...app, kind: "app", enabled: false, iconRevision };
      }
    } else resource = { ...readPluginResource(installation, true), kind: "plugin" };
    return { installation, files, revision, identityRevision, resource } satisfies PackageRecord;
  });
  const settingsRevision = revisionFor([join(agentDir, "settings.json"), join(cwd, ".pi", "settings.json")]);
  if (old && !changed && old.settingsRevision === settingsRevision) return old;
  const documents = extensionSettingsDocuments(cwd, agentDir);
  const resources = new Map<string, IndexedResource>();
  for (const { resource } of packages) {
    if (!resource) continue;
    const id = resource.manifest.id;
    if (resource.kind === "plugin") resources.set(id, { ...pluginResourceState(resource, documents, { tolerateInvalid: true }), kind: "plugin" });
    else {
      const global = extensionEntry(documents.global, "apps", id);
      const project = extensionEntry(documents.project, "apps", id);
      const enabled = !resource.error && (typeof project.enabled === "boolean" ? project.enabled : global.enabled !== false);
      resources.set(id, { ...resource, enabled });
    }
  }
  const index = { topology, packages, settingsRevision, resources };
  indexes.delete(key); indexes.set(key, index);
  while (indexes.size > 64) indexes.delete(indexes.keys().next().value!);
  return index;
}

/** Known-ID runtime operations share one live installation index. Listing all
 * extensions belongs to catalog UIs, not to every data or Worker request. */
export function findExtensionResource<K extends ExtensionKind>(options: { cwd: string; agentDir: string; kind: K; id: string; includeDisabled?: boolean }): Extract<IndexedResource, { kind: K }> | undefined;
export function findExtensionResource(options: { cwd: string; agentDir: string; kind: ExtensionKind; id: string; includeDisabled?: boolean }): IndexedResource | undefined {
  const resource = resolveIndex(options.cwd, options.agentDir, options.kind, options.id).resources.get(options.id);
  return resource && (options.includeDisabled || resource.enabled) ? resource : undefined;
}

/** Reuse the index's declared-file revision for rare persisted approval decisions. */
export function findExtensionBinding(options: { cwd: string; agentDir: string; kind: ExtensionKind; id: string }) {
  const resource = findExtensionResource(options);
  if (!resource) return undefined;
  const index = indexes.get(JSON.stringify([pathKey(options.cwd), pathKey(options.agentDir), options.kind]));
  const record = index?.packages.find(item => pathKey(item.installation.path) === pathKey(resource.path));
  return record ? { resource, revision: record.revision } : undefined;
}
