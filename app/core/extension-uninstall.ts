import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import { agentDir } from "./paths.ts";
import { pathKey } from "./path-utils.ts";
import { extensionInstallations } from "./extension-installations.ts";
import { extensionDataPath } from "../../resources/extension-runtime/extension-data.ts";
import { removeManagedResource } from "./extension-lifecycle-coordinator.ts";
import type { ExtensionUninstallPlan, UninstallResourceKind } from "../shared/extension-uninstall.ts";

type UninstallContext = {
  projectDir: string; kind: UninstallResourceKind; targetPath: string;
  projects: readonly { path: string; name?: string }[]; agentDir?: string;
};
const folders = { app: "apps", plugin: "extensions", skill: "skills" } as const;

/** Check every component without following a junction into another owner's data. */
function assertOwnedPath(owner: string, path: string, optional = false): boolean {
  const segments = relative(resolve(owner), resolve(path)).split(/[\\/]/);
  if (!segments.length || segments.some(segment => !segment || segment === "..") || /^[A-Za-z]:/.test(segments[0]!)) throw new Error("Invalid extension removal path");
  let current = resolve(owner);
  for (let index = 0; index < segments.length; index++) {
    current = join(current, segments[index]!);
    let stat;
    try { stat = lstatSync(current); }
    catch (error) { if (optional && (error as NodeJS.ErrnoException).code === "ENOENT") return false; throw error; }
    if (stat.isSymbolicLink() || index < segments.length - 1 && !stat.isDirectory()) throw new Error(`Cannot uninstall through a linked path: ${current}`);
  }
  return true;
}

function identity(path: string, kind: UninstallResourceKind): { id: string; name: string } {
  const fallback = lstatSync(path).isDirectory() ? basename(path) : basename(path, extname(path));
  const manifest = join(path, `${kind}.json`);
  // Removal must remain possible for an invalid or disabled package. Only its identity is needed.
  if (kind !== "skill" && existsSync(manifest)) {
    const stat = lstatSync(manifest);
    if (stat.isSymbolicLink() || stat.size > 2 * 1024 * 1024) throw new Error("Invalid extension manifest for uninstall");
    try {
      const raw = JSON.parse(readFileSync(manifest, "utf8"));
      const id = typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : fallback;
      return { id, name: typeof raw.name === "string" && raw.name.trim() ? raw.name : id };
    } catch { /* A malformed manifest has only the installed directory identity. */ }
  }
  return { id: fallback, name: fallback };
}

function hasOtherInstallation(options: UninstallContext, projectDir: string, id: string, globalData: boolean): boolean {
  const ownerAgent = options.agentDir ?? agentDir;
  const installations = options.kind === "skill"
    ? [join(ownerAgent, "skills"), join(projectDir, ".pi", "skills")].flatMap(root => existsSync(root)
      ? readdirSync(root, { withFileTypes: true }).filter(entry => !entry.name.startsWith(".") && !entry.isSymbolicLink()).map(entry => ({ path: join(root, entry.name), scope: pathKey(root) === pathKey(join(ownerAgent, "skills")) ? "global" : "project" })) : [])
    : extensionInstallations(projectDir, ownerAgent, options.kind);
  return installations.some(item => (!globalData || item.scope !== "project") && pathKey(item.path) !== pathKey(options.targetPath) && identity(item.path, options.kind).id === id);
}

export function planExtensionUninstall(options: UninstallContext): ExtensionUninstallPlan {
  if (!Object.hasOwn(folders, options.kind)) throw new Error("Invalid uninstall resource kind");
  const ownerAgent = resolve(options.agentDir ?? agentDir);
  const targetPath = resolve(options.targetPath);
  const globalRoot = join(ownerAgent, folders[options.kind]);
  const projectRoot = join(resolve(options.projectDir), ".pi", folders[options.kind]);
  const parent = pathKey(dirname(targetPath));
  const scope = parent === pathKey(globalRoot) ? "global" : parent === pathKey(projectRoot) ? "project" : undefined;
  if (!scope || basename(targetPath).startsWith(".")) throw new Error("Only installed global or project extensions can be uninstalled");
  assertOwnedPath(scope === "global" ? dirname(ownerAgent) : options.projectDir, targetPath);
  const stat = lstatSync(targetPath);
  if (!stat.isDirectory() && !(stat.isFile() && (options.kind === "plugin" ? [".ts", ".js"] : options.kind === "skill" ? [".md"] : []).includes(extname(targetPath)))) throw new Error("Invalid installed extension path");
  const resource = identity(targetPath, options.kind);
  const dataDirectories: ExtensionUninstallPlan["dataDirectories"] = [];
  const projects = [...new Map([{ path: resolve(options.projectDir) }, ...options.projects].map(project => [pathKey(project.path), project])).values()];
  const owners = scope === "global" ? [
    { path: dirname(ownerAgent), scope: "global" as const, label: "全局数据" },
    ...projects.map(project => ({ path: project.path, scope: "project" as const, label: `项目：${project.name ?? basename(project.path)}` }))
  ] : [{ path: options.projectDir, scope: "project" as const, label: `项目：${projects.find(project => pathKey(project.path) === pathKey(options.projectDir))?.name ?? basename(options.projectDir)}` }];
  for (const owner of owners) {
    const path = extensionDataPath(owner.path, resource.id, options.kind);
    if (!assertOwnedPath(owner.path, path, true)) continue;
    if (!lstatSync(path).isDirectory()) throw new Error(`Extension data must be a directory: ${path}`);
    // Same kind/id installations share this layer. The user can explicitly choose to clear it.
    const shared = (owner.scope === "global" ? projects : [{ path: owner.path }]).some(project => hasOtherInstallation(options, project.path, resource.id, owner.scope === "global"));
    if (!dataDirectories.some(item => pathKey(item.path) === pathKey(path))) dataDirectories.push({ path, scope: owner.scope, label: owner.label, shared });
  }
  return { kind: options.kind, resourceId: resource.id, name: resource.name, scope, targetPath, dataDirectories };
}

export async function uninstallExtension(options: UninstallContext & {
  resourceId: string; scope: "global" | "project"; deleteDataPaths?: string[];
}) {
  const plan = planExtensionUninstall(options);
  const selected = [...new Set(options.deleteDataPaths ?? [])];
  const validate = () => {
    const current = planExtensionUninstall(options);
    if (current.resourceId !== options.resourceId || current.scope !== options.scope) throw new Error("Extension installation changed; reopen the uninstall dialog");
    if (selected.some(path => !current.dataDirectories.some(item => pathKey(item.path) === pathKey(path)))) throw new Error("Data deletion is limited to the listed extension data directories");
  };
  validate();
  const dataPaths = selected.map(path => plan.dataDirectories.find(item => pathKey(item.path) === pathKey(path))!.path);
  const transaction = await removeManagedResource({ projectDir: options.projectDir, kind: plan.kind, scope: plan.scope,
    resourceId: plan.resourceId, targetPath: plan.targetPath, dataPaths, validate });
  return { plan, transaction };
}
