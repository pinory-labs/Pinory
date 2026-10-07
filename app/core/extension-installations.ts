import { existsSync, readdirSync, lstatSync } from "node:fs";
import { extname, join } from "node:path";
import { resourceAppsDir, resourceExtensionsDir } from "./paths.ts";
import { maximumExtensionDataScopes, type ExtensionInstallationScope } from "../shared/extension-scope.ts";
import type { ExtensionKind } from "../shared/extension-runtime.ts";

export type ExtensionInstallation = { path: string; scope: ExtensionInstallationScope };

/** Both resource kinds use the same installation layers and stable discovery order. */
export function extensionInstallations(cwd: string, agentDir: string, kind: ExtensionKind): ExtensionInstallation[] {
  const folder = kind === "app" ? "apps" : "extensions";
  const systemRoot = kind === "app" ? resourceAppsDir : resourceExtensionsDir;
  return ([[systemRoot, "system"], [join(agentDir, folder), "global"], [join(cwd, ".pi", folder), "project"]] as const).flatMap(([root, scope]) => {
    if (!existsSync(root)) return [];
    const stat = lstatSync(root);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("Invalid extension installation directory");
    return readdirSync(root, { withFileTypes: true })
      .filter(entry => !entry.name.startsWith(".") && !entry.isSymbolicLink()
        && (entry.isDirectory() || kind === "plugin" && entry.isFile() && [".ts", ".js"].includes(extname(entry.name))))
      .sort((a, b) => a.name.toLowerCase() < b.name.toLowerCase() ? -1 : a.name.toLowerCase() > b.name.toLowerCase() ? 1 : a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
      .map(entry => ({ path: join(root, entry.name), scope }));
  });
}

export function extensionDataScopeError(dataScopes: readonly string[], installationScope: ExtensionInstallationScope): string | undefined {
  const allowed = new Set<string>(maximumExtensionDataScopes(installationScope));
  const invalidScope = dataScopes.find(scope => !allowed.has(scope));
  return invalidScope ? `Extension data scope '${invalidScope}' is not available from a ${installationScope} installation` : undefined;
}
