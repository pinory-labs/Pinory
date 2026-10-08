/** Static, session-independent App protocol. No host paths or credentials cross this boundary. */
export type AppAction = {
  id: string;
  label: string;
  operation: "read" | "replace" | "patch";
  inputSchema?: unknown;
};
import type { DirectoryAccessScope, ExtensionDataScope, ExtensionInstallationScope } from "./extension-scope.ts";
import type { ExtensionConfigDeclaration, ExtensionConfigState } from "./extension-config.ts";
import type { UiExtensionManifest } from "../core/types.ts";
export type AppDeclaration = {
  id: string;
  label: string;
  icon?: "app" | "folder" | "document" | "code" | "image" | "chart";
  entry: string;
  adapterVersion: 1;
  instanceScope: "project" | "global";
  storageVersion: number;
  stateSchema?: unknown;
  initialState: unknown;
  capabilities: string[];
  actions: AppAction[];
  /** Filesystem boundary requested by this App. Defaults to unrestricted. */
  directoryAccess: DirectoryAccessScope;
  /** Named private data roots the App may use, subject to installation scope. */
  dataScopes?: ExtensionDataScope[];
};
export type AppManifest = Omit<UiExtensionManifest, "name" | "format"> & {
  id: string;
  name: string;
  description?: string;
  version?: string;
  skills: string[];
  directoryAccess: DirectoryAccessScope;
  dataScopes: ExtensionDataScope[];
  format: "app";
  apps: AppDeclaration[];
};
export type AppDefinition = AppDeclaration & ExtensionConfigDeclaration & {
  key: string;
  packageId: string;
  packageName: string;
  packageVersion?: string;
  description?: string;
  skills: string[];
  config: ExtensionConfigState;
  uiPanels: UiExtensionManifest["uiPanels"];
  installationScope: ExtensionInstallationScope;
  enabled: boolean;
  globalEnabled: boolean;
  projectEnabled: boolean;
  globalConfigured: boolean;
  projectConfigured: boolean;
  available: boolean;
  error?: string;
};
export type AppWorkspaceTab = {
  id: string;
  definition: AppDefinition;
  connection?: AppConnection;
  /** Opaque navigation payload interpreted by the App that receives it. */
  navigation?: AppNavigation;
};
export type AppNavigation = Record<string, unknown> & { revision?: number };
export type AppSnapshot = { revision: number; storageVersion: number; state: unknown; updatedAt: string };
export type AppConnection = {
  token: string;
  instanceId: string;
  definition: AppDefinition;
  snapshot: AppSnapshot;
  sourceUrl: string;
};
export type AppPatch = { op: "set" | "remove"; path: string[]; value?: unknown };
export type AppMessage = { id: string; method: "read" | "save" | "action" | "rpc" | "dirty" | "compose" | "close"; payload?: Record<string, unknown> };
