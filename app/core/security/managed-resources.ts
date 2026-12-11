import { resolve } from "node:path";
import { runtimeDir } from "../paths.ts";
import { pathInside } from "./resources.ts";
import type { ExecutionRequest } from "../execution-policy.ts";
import type { CapabilityRequest } from "./types.ts";

// Host-only provenance. Worker/RPC JSON callers cannot manufacture this symbol.
const managedRuntimeProvenance = Symbol("managed-runtime-installation");
const catalogRuntimeProvenance = Symbol("managed-runtime-catalog-installation");

/**
 * A runtime installation is a host-maintained operation. Its target is outside
 * the project's business roots, but it is still bounded to Pinory's managed
 * runtime directory and can only be issued by the host installation path.
 *
 * Keep this check deliberately narrow: a worker or an extension cannot turn a
 * normal file write into a runtime installation by choosing the operation name.
 * The host is the only caller that uses source "system" for this operation.
 */
export function markManagedRuntimeInstallation<T extends object>(request: T): T {
  return { ...request, [managedRuntimeProvenance]: true };
}

/** Separate authority for the exact destination derived by Pinory's built-in runtime catalog. */
export function markManagedRuntimeCatalogInstallation<T extends object>(request: T): T {
  return { ...markManagedRuntimeInstallation(request), [catalogRuntimeProvenance]: true };
}

export function isManagedRuntimeInstallation(request: Partial<Pick<ExecutionRequest, "source" | "capability" | "operation" | "resource" | "resourceKind">>
  | Pick<CapabilityRequest, "source" | "capability" | "operation" | "resource">): boolean {
  if ((request as Record<symbol, unknown>)[managedRuntimeProvenance] !== true) return false;
  if (request.source !== "system" || !request.capability || !["file-write", "fs.write"].includes(request.capability) || request.operation !== "runtime.install") return false;
  const resource: unknown = request.resource;
  const path = typeof resource === "string"
    ? resource
    : resource && typeof resource === "object" && (resource as { kind?: unknown }).kind === "path"
      ? (resource as { path?: unknown }).path : undefined;
  if (!path) return false;
  return typeof path === "string" && pathInside(resolve(runtimeDir), resolve(path));
}

export function isManagedRuntimeCatalogInstallation(request: Partial<Pick<ExecutionRequest, "source" | "capability" | "operation" | "resource" | "resourceKind">>
  | Pick<CapabilityRequest, "source" | "capability" | "operation" | "resource">): boolean {
  return (request as Record<symbol, unknown>)[catalogRuntimeProvenance] === true && isManagedRuntimeInstallation(request);
}
