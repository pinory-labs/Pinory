export const storageCategories = ["files", "agents", "extensionData", "programs", "bot", "other", "unrecognized"] as const;
export type StorageCategory = typeof storageCategories[number];
export type StoragePackageKind = "app" | "plugin" | "skill" | "theme";
export type StoragePackageIdentity = { kind: StoragePackageKind; id: string };
export type StoragePackage = StoragePackageIdentity & {
  name: string; programBytes: number; dataBytes: number; dependencyBytes: number; volumeBytes: number;
  sharedProgram?: boolean;
};
export type StorageClearPart = "data" | "dependencies";
export type StorageBreakdown = {
  bytes: Record<StorageCategory, number>;
  packages: StoragePackage[];
  unknown: { count: number; examples: string[] };
  volumeUnavailable?: boolean;
  measuredAt: number;
  partial: boolean;
};
export type ProjectStorageReport = {
  canClear?: boolean;
  breakdown?: StorageBreakdown;
  usedBytes?: number;
  limitBytes?: number;
  nativeUnavailable?: boolean;
  updating: boolean;
  failed: boolean;
  refreshAfter: number;
};
