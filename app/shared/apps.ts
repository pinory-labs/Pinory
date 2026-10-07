/** Static, session-independent App protocol. No host paths or credentials cross this boundary. */
export type AppAction = {
  id: string;
  label: string;
  operation: "read" | "replace" | "patch";
  inputSchema?: unknown;
};
import type { DirectoryAccessScope, ExtensionDataScope, ExtensionInstallationScope } from "./extension-scope.ts";
import type { ExtensionConfigDeclaration, ExtensionConfigState } from "./extension-config.ts";
import type { ExtensionRuntimeManifest } from "./extension-runtime.ts";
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
export type AppManifest = ExtensionConfigDeclaration & {
  id: string;
  name: string;
  description?: string;
  version?: string;
  skills: string[];
  directoryAccess: DirectoryAccessScope;
  dataScopes: ExtensionDataScope[];
  apps: (AppDeclaration & { renderer?: "files" })[];
  runtime: ExtensionRuntimeManifest;
};
export type AppDefinition = AppDeclaration & ExtensionConfigDeclaration & {
  /** Internal UI implementation. It does not change the App connection protocol. */
  renderer?: "files";
  key: string;
  packageId: string;
  packageName: string;
  packageVersion?: string;
  description?: string;
  skills: string[];
  config: ExtensionConfigState;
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
  navigation?: { path: string; type: "file" | "folder"; revision: number };
};
export type AppSnapshot = { revision: number; storageVersion: number; state: unknown; updatedAt: string };
export type AppConnection = {
  token: string;
  instanceId: string;
  definition: AppDefinition;
  snapshot: AppSnapshot;
  sourceUrl: string;
};
export type AppPatch = { op: "set" | "remove"; path: string[]; value?: unknown };
export type AppMessage = { id: string; method: "read" | "save" | "action" | "rpc" | "dirty"; payload?: Record<string, unknown> };
