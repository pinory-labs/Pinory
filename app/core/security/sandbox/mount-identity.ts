import { createHash } from "node:crypto";
import { isAbsolute, relative, resolve } from "node:path";
import { agentDir, docsDir, resourcesDir } from "../../paths.ts";

/** Stable aliases let multiple installed packages coexist in one project environment. */
export function mountIdentity(source: string): string {
  const path = resolve(source);
  return createHash("sha256").update(process.platform === "win32" ? path.toLowerCase() : path).digest("hex").slice(0, 24);
}
export function packageMountTarget(source: string): string { return "/pinory/packages/" + mountIdentity(source); }

/** Stable target for a host folder/file explicitly shared with a project. */
export function sharedMountTarget(source: string): string { return "/pinory/shared/" + mountIdentity(source); }

export function projectMountTarget(source: string, project?: string, target = "/workspace"): string | undefined {
  if (!project) return;
  const path = relative(resolve(project), resolve(source)).replaceAll("\\", "/");
  if (path === ".." || path.startsWith("../") || isAbsolute(path)) return;
  return target + (path ? "/" + path : "");
}

/** Ordinary files use the fixed project/installation view, without per-command aliases. */
export function fileMountTarget(source: string, project?: string, projectTarget = "/workspace"): string | undefined {
  return projectMountTarget(source, project, projectTarget)
    ?? projectMountTarget(source, resourcesDir, "/pinory/resources")
    ?? projectMountTarget(source, resolve(agentDir, "skills"), "/pinory/global-skills")
    ?? projectMountTarget(source, agentDir, "/pinory/global-agent")
    ?? projectMountTarget(source, docsDir, "/pinory/docs");
}

export function dataMountTarget(source: string, scope: string, project?: string, projectTarget = "/workspace"): string {
  if (project) {
    const local = projectMountTarget(source, project, projectTarget);
    if (local) return local;
    if (scope === "global") {
      const shared = projectMountTarget(source, resolve(agentDir, "data"), "/pinory/data/global");
      if (shared) return shared;
    } else {
      const readonly = fileMountTarget(source);
      if (readonly) return readonly;
    }
  }
  return "/pinory/data/" + scope + "/" + mountIdentity(source);
}
