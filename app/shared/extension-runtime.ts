import type { ExtensionDataScope, ExtensionInstallationScope, DirectoryAccessScope } from "./extension-scope.ts";

export type ExtensionKind = "app" | "plugin";
export type ExtensionPrincipal = { kind: ExtensionKind; id: string; label?: string };
export type ExtensionServiceDeclaration = {
  entry: string;
  start: string;
  stop?: string;
  network?: "allow" | "deny";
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
  directoryAccess: DirectoryAccessScope;
  dataScopes: ExtensionDataScope[];
  runtime: ExtensionRuntimeManifest;
};

export const emptyExtensionRuntime = (): ExtensionRuntimeManifest => ({ projectServices: {}, serverApis: {} });
