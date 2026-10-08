import { createHash } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { CapabilityRequest, GrantScope } from "./types.ts";

// Resolve existing ancestors too: new files behind a symlink/junction still need a real boundary.
export function canonicalPath(path: string, base?: string): string {
  let candidate = resolve(base ?? process.cwd(), path);
  const suffix: string[] = [];
  while (!existsSync(candidate) && dirname(candidate) !== candidate) {
    suffix.unshift(candidate.slice(dirname(candidate).length + 1));
    candidate = dirname(candidate);
  }
  try { candidate = realpathSync.native(candidate); } catch { /* Nonexistent roots stay lexical. */ }
  const result = join(candidate, ...suffix);
  return process.platform === "win32" ? result.toLowerCase() : result;
}

export function pathInside(root: string, path: string, base?: string): boolean {
  const rest = relative(canonicalPath(root), canonicalPath(path, base ?? root));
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

/** Project task approval covers the operation, rather than one task's identity. */
export function grantResource(request: CapabilityRequest, scope?: GrantScope): CapabilityRequest["resource"] {
  if (scope === "project" && request.resource?.kind === "task" && ["task.run", "task.schedule"].includes(request.capability)) {
    return { kind: "task", task: "*" };
  }
  return request.resource;
}

export function resourceFingerprint(request: CapabilityRequest, scope?: GrantScope): string {
  const resource = grantResource(request, scope);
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
