import { posix, resolve } from "node:path";
import { currentProjectExecutionGeneration } from "../project-execution-gate.ts";
import { currentSecurityContext } from "./context.ts";
import { canAccessExecutionDirectory } from "./directory-access.ts";

const executionFile = Symbol("Core execution filesystem resource");
type Binding = Readonly<{ projectDir: string; path: string; generation: number }>;
type Request = { projectDir?: string; resource?: unknown; principal?: { projectPath?: string; chain: { kind: string }[] }; chain?: { kind: string }[] };

/** Only unmapped paths of the current task namespace. This is not host access. */
export function bindExecutionFile<T extends { projectDir: string; resource: string }>(request: T): T {
  const path = posix.normalize(request.resource);
  if (!path.startsWith("/") || /[\0-\x1f\\]/.test(path)
    || path === "/"
    || ["/workspace", "/pinory", "/proc", "/sys", "/dev"].some(root => path === root || path.startsWith(root + "/")))
    throw new Error("系统文件路径不在当前文件执行器的可见范围内");
  const binding: Binding = Object.freeze({ projectDir: resolve(request.projectDir), path,
    generation: currentProjectExecutionGeneration(request.projectDir) });
  return Object.assign({ ...request, resource: path }, { [executionFile]: binding });
}

export function executionFileBinding(request: Request): Binding | undefined {
  const binding = (request as Request & { [executionFile]?: Binding })[executionFile];
  if (!binding) return undefined;
  const project = request.projectDir ?? request.principal?.projectPath;
  const resource = request.resource;
  const path = typeof resource === "string" ? resource
    : resource && typeof resource === "object" && "kind" in resource && resource.kind === "execution-path" && "path" in resource ? resource.path : undefined;
  if (!project || resolve(project) !== binding.projectDir || path !== binding.path
    || binding.generation !== currentProjectExecutionGeneration(project)) return undefined;
  const context = currentSecurityContext();
  if ([...(request.chain ?? request.principal?.chain ?? []), ...(context?.chain ?? [])]
    .some(item => ["app", "plugin", "skill"].includes(item.kind))) return undefined;
  // A nested file-only/subdirectory grant cannot acquire general system visibility.
  if (context?.constraints?.roots && !canAccessExecutionDirectory(context.constraints, project, project)) return undefined;
  return binding;
}

export function copyExecutionFile<T extends object>(from: Request, to: T): T {
  const binding = executionFileBinding(from);
  return binding ? Object.assign(to, { [executionFile]: binding }) : to;
}
