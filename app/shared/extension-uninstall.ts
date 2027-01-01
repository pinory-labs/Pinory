export const resourceUninstallCapability = "resource.uninstall";
export const resourceUninstallOperation = (scope: "project" | "global", deleteData: boolean) =>
  `${resourceUninstallCapability}.${scope}.${deleteData ? "delete-data" : "keep-data"}`;

export type UninstallResourceKind = "app" | "plugin" | "skill";
export type ExtensionUninstallRequest = {
  projectId: string; kind: UninstallResourceKind; name: string; targetPath?: string; packageId?: string;
};
export type ExtensionUninstallPlan = {
  kind: UninstallResourceKind;
  resourceId: string;
  name: string;
  scope: "global" | "project";
  targetPath: string;
  dataDirectories: { path: string; scope: "global" | "project"; label: string; shared: boolean }[];
};
