import { createHash } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { CapabilityRequest, PrincipalRef } from "./types.ts";
import { permissionOwnerFromChain } from "../../shared/permission-categories.ts";

// Resolve existing ancestors too: new files behind a symlink/junction still need a real boundary.
export function nativeCanonicalPath(path: string, base?: string): string {
  let candidate = resolve(base ?? process.cwd(), path);
  const suffix: string[] = [];
  while (!existsSync(candidate) && dirname(candidate) !== candidate) {
    suffix.unshift(candidate.slice(dirname(candidate).length + 1));
    candidate = dirname(candidate);
  }
  try { candidate = realpathSync.native(candidate); } catch { /* Nonexistent roots stay lexical. */ }
  return join(candidate, ...suffix);
}

/** Comparison key only. Never use a case-folded key as a Linux file binding. */
export function canonicalPath(path: string, base?: string): string {
  const result = nativeCanonicalPath(path, base);
  return process.platform === "win32" ? result.toLowerCase() : result;
}

export type CanonicalPathReader = typeof nativeCanonicalPath;

export function pathInside(root: string, path: string, base?: string, readPath: CanonicalPathReader = nativeCanonicalPath): boolean {
  const key = (value: string) => process.platform === "win32" ? value.toLowerCase() : value;
  const rest = relative(key(readPath(root)), key(readPath(path, base ?? root)));
  return rest === "" || (!isAbsolute(rest) && rest !== ".." && !rest.startsWith("../") && !rest.startsWith("..\\"));
}

export function securityFingerprint(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(stable(value))).digest("hex");
}

function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value)
    .filter(([, item]) => item !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, stable(item)]));
  return value;
}

/** Targets and transient transport identities never become the permission owner. */
export function permissionOwner(request: CapabilityRequest): PrincipalRef {
  return permissionOwnerFromChain(request.principal.chain) as PrincipalRef;
}

export function resourceFingerprint(request: CapabilityRequest): string {
  const resource = request.resource;
  const normalized = resource?.kind === "path" ? { ...resource, path: canonicalPath(resource.path, request.principal.projectPath) }
    : resource?.kind === "command" ? { ...resource, cwd: resource.cwd ? canonicalPath(resource.cwd) : undefined }
    : resource?.kind === "network" ? { ...resource, host: resource.host.toLowerCase() } : resource;
  return securityFingerprint({ resource: normalized, constraints: request.constraints });
}

export function principalFingerprint(request: CapabilityRequest): string {
  return securityFingerprint({ source: request.source, chain: request.principal.chain.map(ref => {
    if (["session", "task-run", "codemode", "child-process"].includes(ref.kind)) return { kind: ref.kind };
    return { kind: ref.kind, id: ref.id, version: ref.version, fingerprint: ref.fingerprint };
  }) });
}
