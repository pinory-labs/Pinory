import { posix, resolve } from "node:path";
import { agentDir, buildDir, docsDir, resourcesDir, runtimeDir } from "../paths.ts";
import { readProjectRuntimeSettings } from "../project-settings.ts";
import { isolatedProjectMount } from "../../shared/execution-mode.ts";
import { agentResourceMount, type AgentResource } from "../agent-resources.ts";
import { ExecutionPathMapper, UnmappedExecutionPathError } from "../../../resources/extension-runtime/execution-paths.mjs";
import { localPathFromFileUrl } from "./sandbox/environment.ts";
import { scopedDisplayPath } from "../project-display-path.ts";
import { createFilePaths, type FileResource } from "../../../resources/extension-runtime/file-paths.ts";
import { projectRelativePath } from "../../../resources/extension-runtime/project-paths.mjs";
import { currentProjectExecutionGeneration } from "../project-execution-gate.ts";
import { parseSharedFileReference, createSharedFileReference } from "../../../resources/extension-runtime/file-references.mjs";

export type ExecutionPathMount = { source: string; target: string };

/** One request's view of the project, resources, and explicitly shared files. */
export class ExecutionPathContext {
  readonly projectDir: string;
  readonly isolated: boolean;
  readonly filesystem: "host" | "mapped";
  readonly mapper: InstanceType<typeof ExecutionPathMapper>;
  readonly generation: number;
  private readonly files: ReturnType<typeof createFilePaths>;

  constructor(projectDir: string, options: { isolated?: boolean; filesystem?: "host" | "mapped"; resources?: readonly AgentResource[];
  } = {}) {
    this.projectDir = resolve(projectDir);
    this.generation = currentProjectExecutionGeneration(this.projectDir);
    this.isolated = options.isolated ?? readProjectRuntimeSettings(projectDir).executionMode === "project-isolated";
    this.filesystem = options.filesystem ?? (this.isolated ? "mapped" : "host");
    const mapTarget = (source: string, mapped: string) => this.filesystem === "mapped" ? mapped : source;
    const mounts: ExecutionPathMount[] = [{ source: this.projectDir, target: mapTarget(this.projectDir, isolatedProjectMount) }];
    for (const [source, targetPath] of [
      [resourcesDir, "/pinory/resources"],
      [docsDir, "/pinory/docs"],
      [resolve(agentDir, "skills"), "/pinory/global-skills"],
      [agentDir, "/pinory/global-agent"],
      [runtimeDir, "/pinory/runtime"],
      [resolve(buildDir, "server"), "/pinory/worker"],
      [resolve(resourcesDir, "extension-runtime"), "/pinory/sdk"]
    ]) mounts.push({ source, target: mapTarget(source, targetPath) });
    for (const resource of options.resources ?? []) {
      const mount = agentResourceMount(resource, projectDir);
      mounts.push({ source: mount.source, target: mapTarget(mount.source, mount.target) });
    }
    this.mapper = new ExecutionPathMapper(this.filesystem, mounts);
    this.files = createFilePaths({ projectDir: this.projectDir, executionProjectDir: this.projectRoot, mounts });
  }

  get projectRoot(): string {
    return this.isolated && this.filesystem === "mapped" ? isolatedProjectMount : this.projectDir;
  }

  /** Resolve the path Pi should receive after its tool-call authorization hook. */
  toolPathToHost(value: string, cwd = this.projectDir): string {
    if (typeof value !== "string" || value.includes("\0")) throw new Error("Invalid file path");
    const local = localPathFromFileUrl(value);
    if (!local) throw new Error("File URL is not a local path");
    if (cwd !== this.projectDir) throw new Error("Project file tools must use the project root as their base");
    return this.files.hostPath(local);
  }

  hostPath(value: string): string {
    if (!this.isolated) return value;
    return this.requireHostPath(value);
  }

  executionPath(value: string): string {
    if (!this.isolated) return value;
    const mapped = this.mapper.mapPath(resolve(value), "host", "execution");
    if (!mapped) throw new UnmappedExecutionPathError("host-to-execution", value);
    return mapped;
  }

  /** A file worker can only use the intersection of granted roots and its mounts.
   * Shares outside the mounts remain accessible through the reference API. */
  fileWorkerRoots(roots: readonly string[]): string[] {
    if (!this.isolated) return [...roots];
    const visible = new Set<string>();
    for (const root of roots) {
      const mapped = this.mapper.mapPath(resolve(root), "host", "execution");
      if (mapped) visible.add(mapped);
    }
    return [...visible];
  }

  displayPath(value: string): string {
    return projectRelativePath(this.projectDir, value) ?? (this.isolated ? this.executionPath(value) : value);
  }

  /** Core keeps host bindings private; callers pass project resources or current-native paths. */
  resource(value: string, projectId: string): FileResource {
    const raw = value.startsWith("@") ? value.slice(1) : value;
    const share = parseSharedFileReference(raw);
    if (share) return { scope: "reference", reference: createSharedFileReference(share.id, share.relativePath) };
    const input = localPathFromFileUrl(raw);
    const local = this.isolated && input?.startsWith("/") && !input.startsWith("//") ? posix.normalize(input) : input;
    if (!local || /[\0-\x1f]/.test(local)) throw new Error("Invalid file path");
    // A container system path has no host equivalent. Classify it explicitly;
    // do not turn mapper/validation failures into a new authorization scope.
    if (this.isolated && local.startsWith("/") && !local.startsWith("//")
      && !this.mapper.mapPath(local, "either", "host")) return { scope: "native", path: local };
    const host = this.files.hostPath(local);
    const path = projectRelativePath(this.projectDir, host);
    return path !== undefined ? { scope: "project", projectId, path }
      : { scope: "native", path: this.isolated ? this.executionPath(host) : host };
  }

  assertCurrent(): void {
    if (this.generation !== currentProjectExecutionGeneration(this.projectDir)
      || this.isolated !== (readProjectRuntimeSettings(this.projectDir).executionMode === "project-isolated"))
      throw new Error("项目执行环境已变更，请使用新的执行上下文");
  }

  /** Settings use project-root-relative labels; execution paths stay separate. */
  settingsPath(value: string): string {
    return scopedDisplayPath(value, this.projectDir, this.isolated);
  }

  private requireHostPath(value: string): string {
    const executionPath = this.mapper.mapPath(value, "execution", "host");
    if (executionPath) return executionPath;
    const hostPath = this.mapper.mapPath(value, "host", "execution");
    if (hostPath) return resolve(value);
    throw new UnmappedExecutionPathError("host-to-execution", value);
  }
}
