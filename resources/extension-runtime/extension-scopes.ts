/** Installation limits and private data defaults shared by the host and SDK. */
export type ExtensionInstallationScope = "system" | "global" | "project";
export type ExtensionDataScope = "project" | "global" | "system";
export const defaultExtensionDataScopes: readonly ExtensionDataScope[] = ["project"];
export const extensionDataScopeOrder: readonly ExtensionDataScope[] = ["project", "global", "system"];

export function isExtensionDataScope(value: unknown): value is ExtensionDataScope {
  return value === "project" || value === "global" || value === "system";
}
export function maximumExtensionDataScopes(scope: ExtensionInstallationScope | undefined): ExtensionDataScope[] {
  switch (scope) {
    case "system": return ["project", "global", "system"];
    case "global": return ["project", "global"];
    default: return ["project"];
  }
}
export function extensionDataScopeError(dataScopes: readonly string[], installationScope: ExtensionInstallationScope = "project"): string | undefined {
  const allowed = new Set<string>(maximumExtensionDataScopes(installationScope));
  const invalidScope = dataScopes.find(scope => !allowed.has(scope));
  return invalidScope ? `Extension data scope '${invalidScope}' is not available from a ${installationScope} installation` : undefined;
}
export function normalizeExtensionDataScopes(value: unknown, fallback = defaultExtensionDataScopes): ExtensionDataScope[] {
  if (!Array.isArray(value)) return [...fallback];
  return [...new Set(value.filter(isExtensionDataScope))];
}
export function effectiveExtensionDataScopes(declared: unknown, installationScope: ExtensionInstallationScope | undefined): ExtensionDataScope[] {
  const requested = normalizeExtensionDataScopes(declared);
  const allowed = new Set(maximumExtensionDataScopes(installationScope));
  return extensionDataScopeOrder.filter(scope => requested.includes(scope) && allowed.has(scope));
}
