import { lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { resourceAppsDir, resourceExtensionsDir } from "./paths.ts";
import { isSameOrInsideDirectory, pathKey } from "./path-utils.ts";
import { extensionInstallations } from "./extension-installations.ts";
import { discoverExtensionResources, type ExtensionResource } from "./extension-discovery.ts";
import type { ExtensionKind } from "../shared/extension-runtime.ts";

type Index = { topology: string; files: string[]; revision: string; resources: Map<string, ExtensionResource> };
const indexes = new Map<string, Index>();
function signature(file: string): string {
  try { const link = lstatSync(file), s = link.isSymbolicLink() ? statSync(file) : link;
    return `${s.dev}:${s.ino}:${s.size}:${s.mtimeMs}:${s.ctimeMs}:${s.mode}:${link.isSymbolicLink() ? realpathSync(file) : ""}`; }
  catch (error) { if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return "missing"; throw error; }
}

function installationFiles(cwd: string, agentDir: string, kind: ExtensionKind): string[] {
  const files = new Set<string>();
  for (const item of extensionInstallations(cwd, agentDir, kind)) {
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
  }
  return [...files];
}

/** Cache parsed discovery, never permission decisions. Stat revisions also detect
 * external edits synchronously, including disabled installations shadowing a lower layer. */
export function indexedExtensionResources(cwd: string, agentDir: string, kind: ExtensionKind): Map<string, ExtensionResource> {
  const key = JSON.stringify([pathKey(cwd), pathKey(agentDir), kind]);
  const folder = kind === "app" ? "apps" : "extensions";
  const roots = [kind === "app" ? resourceAppsDir : resourceExtensionsDir, join(agentDir, folder), join(cwd, ".pi", folder)];
  const topology = roots.map(signature).join("|");
  const old = indexes.get(key);
  const revisionFor = (files: string[]) => [topology, ...files.map(signature), signature(join(agentDir, "settings.json")), signature(join(cwd, ".pi", "settings.json"))].join("|");
  if (old?.topology === topology && old.revision === revisionFor(old.files)) return old.resources;
  const files = installationFiles(cwd, agentDir, kind);
  const resources = new Map(discoverExtensionResources({ cwd, agentDir, kind, includeDisabled: true, tolerateInvalid: true }).map(item => [item.manifest.id, item]));
  indexes.delete(key); indexes.set(key, { topology, files, revision: revisionFor(files), resources });
  while (indexes.size > 64) indexes.delete(indexes.keys().next().value!);
  return resources;
}
