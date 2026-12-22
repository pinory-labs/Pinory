import type { ExtensionDataScope, ExtensionInstallationScope } from "./extension-scope.ts";

export const APP_WORKER_IDLE_MS = 5 * 60_000;

export type ExtensionKind = "app" | "plugin";
export type DependencyPreparation = {
  phase: "approval" | "offline" | "online";
  elapsedMs: number;
  failure?: "approval" | "timeout" | "storage" | "download" | "install";
  missingBytes?: number;
  progress?: import("../../resources/extension-runtime/runtime-manager.mjs").PreparationProgress;
};
export type ProjectServiceStatus = {
  reconcileFailed: boolean;
  failures: Array<{ kind: ExtensionKind; extensionId: string; serviceId: string }>;
};
export type ExtensionPrincipal = { kind: ExtensionKind; id: string; label?: string };
export type ExtensionServiceDeclaration = {
  entry: string;
  start: string;
  stop?: string;
  network?: "allow" | "deny";
  mode?: "continuous" | "scheduled";
  run?: string;
};
export type ExtensionServerApiDeclaration = { entry: string; handler: string };
export type ExtensionRuntimeManifest = {
  projectServices: Record<string, ExtensionServiceDeclaration>;
  serverApis: Record<string, ExtensionServerApiDeclaration>;
};
export type ExtensionResourceDescriptor = {
  kind: ExtensionKind;
  id: string;
  path: string;
  scope: ExtensionInstallationScope;
  enabled: boolean;
  dataScopes: ExtensionDataScope[];
  runtime: ExtensionRuntimeManifest;
};

export const emptyExtensionRuntime = (): ExtensionRuntimeManifest => ({ projectServices: {}, serverApis: {} });
