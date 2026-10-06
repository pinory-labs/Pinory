/**
 * Directory access declared by an App, plugin, or Skill.
 *
 * This is deliberately separate from installation scope (system/global/project)
 * and from the runner's isolation roots. The effective boundary is always the
 * intersection of this declaration and the active isolation boundary.
 */
export type DirectoryAccessScope = "data" | "project" | "unrestricted";
export type ExtensionInstallationScope = "system" | "global" | "project";
export type ExtensionDataScope = "project" | "global" | "system";

export const defaultExtensionDataScopes: readonly ExtensionDataScope[] = ["project"];
export const extensionDataScopeOrder: readonly ExtensionDataScope[] = ["project", "global", "system"];

export const defaultDirectoryAccessScope: DirectoryAccessScope = "unrestricted";

export function isDirectoryAccessScope(value: unknown): value is DirectoryAccessScope {
  return value === "data" || value === "project" || value === "unrestricted";
}

export function isExtensionDataScope(value: unknown): value is ExtensionDataScope {
  return value === "project" || value === "global" || value === "system";
}

/**
 * Installation scope is a hard ceiling for private data. A project extension
 * can never turn a manifest declaration into global or system storage.
 */
export function maximumExtensionDataScopes(scope: ExtensionInstallationScope | undefined): ExtensionDataScope[] {
  switch (scope) {
    case "system": return ["project", "global", "system"];
    case "global": return ["project", "global"];
    case "project": return ["project"];
    default: return ["project"];
  }
}

export function effectiveExtensionDataScopes(
  declared: unknown,
  installationScope: ExtensionInstallationScope | undefined
): ExtensionDataScope[] {
  const requested = normalizeExtensionDataScopes(declared);
  const allowed = new Set(maximumExtensionDataScopes(installationScope));
  return extensionDataScopeOrder.filter(scope => requested.includes(scope) && allowed.has(scope));
}

export function normalizeExtensionDataScopes(value: unknown, fallback = defaultExtensionDataScopes): ExtensionDataScope[] {
  if (!Array.isArray(value)) return [...fallback];
  return [...new Set(value.filter(isExtensionDataScope))];
}
