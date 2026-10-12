/**
 * Directory access declared by an App, plugin, or Skill.
 *
 * This is deliberately separate from installation scope (system/global/project)
 * and from the runner's isolation roots. The effective boundary is always the
 * intersection of this declaration and the active isolation boundary.
 */
export type DirectoryAccessScope = "data" | "project" | "unrestricted";
export {
  defaultExtensionDataScopes, extensionDataScopeOrder, isExtensionDataScope,
  maximumExtensionDataScopes, effectiveExtensionDataScopes, normalizeExtensionDataScopes
} from "../../resources/extension-runtime/extension-scopes.ts";
export type { ExtensionInstallationScope, ExtensionDataScope } from "../../resources/extension-runtime/extension-scopes.ts";

export const defaultDirectoryAccessScope: DirectoryAccessScope = "unrestricted";

export function isDirectoryAccessScope(value: unknown): value is DirectoryAccessScope {
  return value === "data" || value === "project" || value === "unrestricted";
}
