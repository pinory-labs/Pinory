import { join } from "node:path";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { parseExtensionManifest } from "../plugin-manifest.ts";
import { appSegment, readAppManifest } from "./manifest.ts";
import { extensionDataScopeError } from "../extension-installations.ts";
import type { AppManifest } from "../../shared/apps.ts";
import type { ExtensionInstallationScope } from "../../shared/extension-scope.ts";

export type AppResource = { path: string; scope: ExtensionInstallationScope; manifest: AppManifest; error?: string };

export function readAppResource(path: string, scope: ExtensionInstallationScope): AppResource | undefined {
  if (!existsSync(path)) return undefined;
  try {
    const manifest = readAppManifest(path);
    return { path, scope, manifest, error: extensionDataScopeError(manifest.dataScopes, scope) };
  } catch (caught) {
    // A broken higher-priority package still shadows a lower-priority copy.
    let raw: Record<string, unknown> = {};
    try { const file = join(path, "app.json"); if (lstatSync(file).size < 2 * 1024 * 1024) raw = JSON.parse(readFileSync(file, "utf8")); } catch { /* Report the invalid package. */ }
    let id: string;
    try { id = appSegment(raw.id ?? path.split(/[\\/]/).at(-1)); } catch { return undefined; }
    const views: AppManifest["apps"] = [];
    for (const item of Array.isArray(raw.apps) && raw.apps.length ? raw.apps.slice(0, 32) : [{ id: "app", label: id }]) {
      try { views.push({ id: appSegment(item.id), label: typeof item.label === "string" ? item.label : id, entry: "", server: "", resourceUri: "",
        instanceScope: "project", dataScopes: ["project"] }); } catch { /* Skip unroutable view IDs. */ }
    }
    return { path, scope, error: caught instanceof Error ? caught.message : String(caught),
      manifest: { ...parseExtensionManifest({ id }, path, "app"), format: "app", name: typeof raw.name === "string" ? raw.name : id, apps: views } };
  }
}

