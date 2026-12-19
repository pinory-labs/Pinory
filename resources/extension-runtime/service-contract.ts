/** Optional authenticated services. Credentials remain in Core; Apps receive service data only. */
import type { PackageKind } from './package-contract.ts';
export type ConnectedService = { id: string; name: string; kind: 'market'; issuer: string; accountName: string; url: string; botCatalog: boolean; canPublish?: boolean };
/** Initial discovery uses the local directory; a second read can wait for enterprise sources. */
export type ServiceListOptions = { awaitDelegations?: boolean; retryDelegations?: boolean; refresh?: boolean; withStatus?: boolean };
export type ServiceListing = { items: ConnectedService[]; connected: boolean };
export type ServiceListResult<T extends ServiceListOptions> = T extends { withStatus: true } ? ServiceListing : ConnectedService[];
export type ServiceRequest = { sourceId: string; scope: 'market:read' | 'market:download' | 'market:publish' | 'market:community';
  path: string; method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; body?: unknown; signal?: AbortSignal };
/** Optional product qualification. Opening a UI does not acquire a terminal. */
export type ProductAuthorization = { sourceId: string; signal?: AbortSignal } & (
  { action: 'inspect' | 'acquire'; delivery?: 'online' | 'offline' } |
  { action: 'release' | 'context' | 'activate' | 'deactivate'; delivery?: never }
);

type PackageSourceScope = 'project' | 'global' | 'system' | 'workspace';
export type PackageSource = { id: string; name: string; kind: PackageKind; scope: PackageSourceScope; version?: string; workspaceThemeKey?: string };
export type PackagePreview = {
  dependencyBytes?: number;
  source: PackageSource & { summary?: string; iconBase64?: string };
  files: { name: string; size: number }[]; totalFiles: number; totalBytes: number; excluded: string[];
  requirements?: import('./package-contract.ts').ExecutionRequirements;
  versions: { pinory?: string; hostApi?: string }; previousPublisher?: string;
};
export type PackageListing = { summary?: string; description?: string; sourceLocale?: string; licenseMode?: 'free' | 'identity' | 'licensed' };
export type PackagePublication = { sourceId: string; kind: PackageKind; extensionId: string; contents?: 'light' | 'bundled';
  scope: PackageSourceScope; workspaceThemeKey?: string; version: string; notes: string; locale?: string; signal?: AbortSignal }
  & ({ packageId: string; listing?: never; releaseLicenseMode?: PackageListing['licenseMode'] } | { packageId?: never; listing: PackageListing });
export type PackageOperation =
  | { action: 'installed' }
  | { action: 'compatibility'; requirements: unknown }
  | { action: 'measure'; kind: Exclude<PackageKind, 'theme'>; extensionId: string; scope: PackageSourceScope;
      version: string; requirements: unknown; signal?: AbortSignal; contents?: 'light' | 'bundled' }
  | { action: 'compatibilityBatch'; groups: unknown }
  | { action: 'preview'; kind: PackageKind; extensionId: string; scope: PackageSourceScope; workspaceThemeKey?: string; signal?: AbortSignal; contents?: 'light' | 'bundled' }
  | { action: 'install'; sourceId: string; packageId: string; releaseId: string; overwrite?: boolean; locale?: string; signal?: AbortSignal }
  | (PackagePublication & { action: 'preparePublish'; requirements?: unknown; maxUploadBytes?: number; review?: { id: string; status: string } })
  | { action: 'submit'; planId: string; redistributionConfirmed: boolean; signal?: AbortSignal }
  | (PackagePublication & { action: 'publish'; requirements: unknown; redistributionConfirmed: boolean });
