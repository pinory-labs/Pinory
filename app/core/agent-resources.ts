import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { basename, dirname, relative, resolve } from "node:path";
import { tmpdir } from "node:os";
import { agentDir, docsDir, resourcePromptsDir } from "./paths.ts";
import { canonicalPath, nativeCanonicalPath, pathInside } from "./security/resources.ts";
import { pathsEqual } from "./path-utils.ts";
import { promptFileNames } from "../shared/prompt-settings.ts";
import { fileMountTarget } from "./security/sandbox/mount-identity.ts";

export type AgentResource = { path: string; directory: boolean; executable: boolean; pattern?: RegExp };

/** Paths come from Pi's loaded Skill catalog, never from a tool argument or prompt text. */
export function agentResources(skillFiles: readonly string[], options: { agentDir?: string; projectDir?: string } = {}): AgentResource[] {
  const resources: AgentResource[] = skillFiles.filter(file => existsSync(file)).map(file => ({
    path: nativeCanonicalPath(basename(file).toLowerCase() === "skill.md" ? dirname(file) : file),
    directory: basename(file).toLowerCase() === "skill.md",
    executable: basename(file).toLowerCase() === "skill.md"
  }));
  if (existsSync(docsDir)) resources.push({ path: nativeCanonicalPath(docsDir), directory: true, executable: false });
  if (existsSync(resourcePromptsDir)) resources.push({ path: nativeCanonicalPath(resourcePromptsDir), directory: true, executable: false });
  for (const root of [options.agentDir ?? agentDir, ...(options.projectDir ? [resolve(options.projectDir, ".pi")] : [])])
    for (const name of Object.values(promptFileNames).flat()) {
      const path = resolve(root, name);
      if (existsSync(path)) resources.push({ path: nativeCanonicalPath(path), directory: false, executable: false });
    }
  if (options.projectDir) {
    for (const [directory, pattern] of [
      ["tmp/mcp-results", /^mcp-result-[a-f0-9-]{36}\.json$/],
      ["tmp/tool-results", /^tool-result-[a-f0-9]{64}\.txt$/],
      ["media-cache", /^[a-f0-9]{24}\.(?:png|jpg|webp|gif|bmp)$/]
    ] as const) {
      const path = resolve(options.projectDir, ".pi", directory);
      const expected = resolve(canonicalPath(options.projectDir), ".pi", directory);
      if (existsSync(path) && pathsEqual(canonicalPath(path), expected)) resources.push({ path: nativeCanonicalPath(path), directory: true, executable: false, pattern });
    }
  }
  return resources;
}

export function findAgentResource(resources: readonly AgentResource[], path: string, cwd: string): AgentResource | undefined {
  // A URL in shell/embedded source is never an installed filesystem resource.
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(path) && !/^file:/i.test(path)) return;
  const target = resolve(cwd, path);
  return resources.find(resource => {
    if (!(resource.directory ? pathInside(resource.path, target) : pathsEqual(resource.path, canonicalPath(target)))) return false;
    // A Skill's private configuration is not model-readable documentation.
    const parts = relative(resource.directory ? resource.path : dirname(resource.path), canonicalPath(target)).split(/[\\/]/);
    if (resource.pattern && !resource.pattern.test(parts.join("/"))) return false;
    return parts.every(part => !part.startsWith(".") && (!/^(?:auth|credentials|secrets)(?:\.|$)/i.test(part) || /\.md$/i.test(part)))
      && !/\.(?:pem|key|p12|pfx)$/i.test(target);
  });
}

const resourceRead = Symbol("agent-resource-read");
type ResourceRead = { project: string; target: string; path: string };
type ReadRequest = {
  capability: string; operation?: string; source?: string; projectDir?: string;
  principal?: { projectPath?: string };
  resource?: string | { kind: string; path?: string };
};

/** Host provenance authorizes only this read; JSON callers cannot manufacture it. */
export function markAgentResourceRead<T extends ReadRequest>(request: T, resources: readonly AgentResource[]): T {
  request = { ...request };
  delete (request as unknown as Record<symbol, unknown>)[resourceRead];
  if (request.capability !== "file-read" || request.source !== "pi" || !request.projectDir || typeof request.resource !== "string") return request;
  const resource = findAgentResource(resources, request.resource, request.projectDir);
  if (!resource) return request;
  const path = nativeCanonicalPath(request.resource, request.projectDir);
  return { ...request, [resourceRead]: { project: canonicalPath(request.projectDir), target: canonicalPath(path), path } };
}

export function agentResourceReadPath(request: Partial<ReadRequest>): string | undefined {
  const grant = (request as unknown as Record<symbol, ResourceRead>)[resourceRead];
  const project = request.projectDir ?? request.principal?.projectPath;
  const target = typeof request.resource === "string" ? request.resource : request.resource?.kind === "path" ? request.resource.path : undefined;
  if (!grant || request.source !== "pi" || !["file-read", "fs.read"].includes(request.capability ?? "") || !project || !target) return;
  if (canonicalPath(project) === grant.project && canonicalPath(target, project) === grant.target) return grant.path;
}

export function copyAgentResourceRead<T extends object>(source: object, target: T): T {
  const grant = (source as Record<symbol, ResourceRead>)[resourceRead];
  return grant ? { ...target, [resourceRead]: grant } : target;
}

export function agentResourceMount(resource: AgentResource, project?: string) {
  return { source: resource.path, target: fileMountTarget(resource.path, project)
    ?? `/pinory/agent-resources/${createHash("sha256").update(resource.path).digest("hex").slice(0, 16)}` };
}

/** Native spill files belong to the session that produced them, never to every project. */
export function sessionArtifactResource(path: string, cwd: string, branch: () => readonly unknown[]): AgentResource[] {
  const target = resolve(cwd, path);
  if (!pathsEqual(dirname(target), tmpdir()) || /^(?:pi-bash|pi-codemode)-[a-f\d]{16}\.(?:log|txt)$/i.test(basename(target)) === false
    || !existsSync(target) || !pathsEqual(dirname(canonicalPath(target)), canonicalPath(tmpdir()))) return [];
  const found = branch().some(entry => {
    const message = (entry as { message?: { role?: string; toolName?: string; fullOutputPath?: unknown; details?: { fullOutputPath?: unknown } } }).message;
    const output = message?.role === "bashExecution" ? message.fullOutputPath
      : message?.role === "toolResult" && ["bash", "codemode"].includes(message.toolName ?? "") ? message.details?.fullOutputPath : undefined;
    return typeof output === "string" && pathsEqual(output, target);
  });
  return found ? [{ path: nativeCanonicalPath(target), directory: false, executable: false }] : [];
}
