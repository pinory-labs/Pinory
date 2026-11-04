import { existsSync, statSync } from "node:fs";
import { basename, isAbsolute, relative, resolve, sep } from "node:path";
import { randomUUID } from "node:crypto";
import { agentDir, projectWorkspaceAccessFile, resourcesDir } from "./paths.ts";
import { readJsonFile, writeJsonAtomic } from "./json-file.ts";
import { canonicalPath } from "./security/resources.ts";
import { fileReference as projectFileReference, serverFilePath } from "../../resources/extension-runtime/server-files.ts";
import { createExtensionDataReference, createSharedFileReference, parseExtensionDataReference, parseSharedFileReference, sharedFileReferenceRoot } from "../../resources/extension-runtime/file-references.mjs";
import { resolveExtensionDataDirectories } from "../../resources/extension-runtime/extension-data.ts";
import { type SharedParticipant, type SharedWorkspaceResource } from "../shared/workspace-access.ts";
import { listProjects } from "./project-store.ts";
import { sharedMountTarget } from "./security/sandbox/mount-identity.ts";
import { ExecutionPathMapper } from "../../resources/extension-runtime/execution-paths.mjs";

type Store = { resources: SharedWorkspaceResource[] };
type SharedInput = { id?: string; revision?: number; name: string; path: string; participants: SharedParticipant[]; collaborationTaskId?: string };
type SharedGrant = { resource: SharedWorkspaceResource; root: string; access: "read" | "write" };
export type WorkspaceFileIdentity = { extensionId?: string; extensionKind?: "app" | "plugin" | "skill"; extensionAgentDir?: string;
  extensionDataScopes?: readonly ("project" | "global" | "system")[]; extensionInstallationScope?: "system" | "global" | "project" };
export type WorkspaceFileReferenceContext = {
  reference(path: string): string;
  resolve(value: string, allowMissing?: boolean): string;
};
export type WorkspaceSharedMount = { source: string; target: string; access: "read" | "write"; referenceRoot: string };
const empty = (): Store => ({ resources: [] });
const projectKey = (path: string) => canonicalPath(path);
const privateSegment = (path: string) => path.split(/[\\/]/).some(part => [".pi", ".git"].includes(part.toLowerCase()));

/** Project-owned sharing records. Reads aggregate registered projects. */
export class WorkspaceAccessStore {
  private readonly cache = new Map<string, { signature: string; store: Store }>();
  private readonly ownerWrites = new Map<string, Promise<void>>();
  private readonly fileForProject: (projectDir: string) => string;
  private readonly projectDirectories: () => string[];

  constructor(fileForProject: string | ((projectDir: string) => string), projectDirectories: () => string[] = () => []) {
    this.fileForProject = typeof fileForProject === "string" ? () => fileForProject : fileForProject;
    this.fixedFile = typeof fileForProject === "string";
    this.projectDirectories = projectDirectories;
  }

  private readonly fixedFile: boolean;

  private directories(extra?: string): string[] {
    if (this.fixedFile) return [extra ?? ""];
    const values = [...this.projectDirectories(), ...(extra ? [extra] : [])];
    const seen = new Set<string>();
    return values.filter(value => {
      const key = projectKey(value);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  private read(projectDir: string): Store {
    const file = this.fileForProject(projectDir);
    const stat = existsSync(file) ? statSync(file) : undefined;
    const signature = stat ? `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}` : "missing";
    const cached = this.cache.get(file);
    if (cached?.signature === signature) return cached.store;
    const data = readJsonFile(file) as Store | undefined;
    if (data && !Array.isArray(data.resources)) throw new Error("共享设置无效");
    const store = data ? { resources: data.resources } : empty();
    this.cache.set(file, { signature, store });
    return store;
  }

  private change(projectDir: string, change: (data: Store) => void) {
    const file = this.fileForProject(projectDir), data = structuredClone(this.read(projectDir));
    change(data);
    writeJsonAtomic(file, data);
    this.cache.delete(file);
  }

  private async withOwnerWrite<T>(owner: string, operation: () => Promise<T>): Promise<T> {
    const key = projectKey(owner), previous = this.ownerWrites.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>(resolve => { release = resolve; });
    this.ownerWrites.set(key, current);
    await previous.catch(() => {});
    try { return await operation(); }
    finally {
      release();
      if (this.ownerWrites.get(key) === current) this.ownerWrites.delete(key);
    }
  }

  private findResource(id: string, extra?: string): { owner: string; resource: SharedWorkspaceResource } | undefined {
    for (const owner of this.directories(extra)) {
      const resource = this.read(owner).resources.find(item => item.id === id);
      if (resource) return { owner, resource };
    }
    return undefined;
  }

  list(projectDir?: string): SharedWorkspaceResource[] {
    return this.directories(projectDir).flatMap(owner => this.read(owner).resources
      .filter(item => !projectDir || projectKey(owner) === projectKey(projectDir)
        || item.participants.some(p => projectKey(p.projectPath) === projectKey(projectDir)))
      .map(item => structuredClone(item)));
  }

  private upsert(data: Store, input: SharedInput): SharedWorkspaceResource {
    if (typeof input.name !== "string" || !input.name.trim() || input.name.length > 100 || !Array.isArray(input.participants) || !input.participants.length || input.participants.length > 64) throw new Error("请填写共享名称并选择参与项目");
    const path = serverFilePath(process.cwd(), input.path);
    const stat = statSync(path); if (!stat.isFile() && !stat.isDirectory()) throw new Error("请选择普通文件或文件夹");
    const seen = new Set<string>();
    for (const p of input.participants) {
      if (!p || typeof p.projectId !== "string" || !p.projectId || typeof p.projectPath !== "string" || !["read", "edit"].includes(p.access) || seen.has(p.projectId)) throw new Error("共享参与项目无效");
      seen.add(p.projectId); serverFilePath(process.cwd(), p.projectPath);
    }
    const previous = input.id ? data.resources.find(r => r.id === input.id) : undefined;
    if (input.id && !previous) throw new Error("共享已停止，请刷新列表");
    if (previous && (previous.revision !== input.revision || canonicalPath(previous.path) !== canonicalPath(path))) throw new Error("共享设置已变化，请刷新后重试");
    if (!previous && data.resources.length >= 256) throw new Error("共享位置数量已满");
    if (!previous && data.resources.some(r => canonicalPath(r.path) === canonicalPath(path) && r.collaborationTaskId === input.collaborationTaskId)) throw new Error("这个原件已经共享，请修改现有共享");
    const saved: SharedWorkspaceResource = { id: previous?.id ?? randomUUID(), name: input.name.trim(), path, type: stat.isDirectory() ? "folder" : "file", rootIdentity: rootIdentity(path, stat.isDirectory()), participants: structuredClone(input.participants), revision: (previous?.revision ?? 0) + 1, updatedAt: Date.now(), collaborationTaskId: previous?.collaborationTaskId ?? input.collaborationTaskId };
    data.resources = [...data.resources.filter(r => r.id !== saved.id), saved];
    return saved;
  }

  async save(projectDir: string, input: SharedInput): Promise<SharedWorkspaceResource> {
    const existing = input.id ? this.findResource(input.id, projectDir) : undefined;
    if (input.id && !existing) throw new Error("共享已停止，请刷新列表");
    if (existing && projectKey(existing.owner) !== projectKey(projectDir)) throw new Error("共享由来源项目管理");
    const owner = existing?.owner ?? projectDir;
    return await this.withOwnerWrite(owner, async () => {
      const current = input.id ? this.findResource(input.id, projectDir) : undefined;
      if (input.id && !current) throw new Error("共享已停止，请刷新列表");
      if (current && projectKey(current.owner) !== projectKey(owner)) throw new Error("共享由来源项目管理");
      let saved!: SharedWorkspaceResource;
      this.change(owner, data => { saved = this.upsert(data, input); });
      return saved;
    });
  }

  async remove(projectDir: string, id: string, revision: number): Promise<void> {
    const existing = this.findResource(id, projectDir);
    if (!existing || projectKey(existing.owner) !== projectKey(projectDir)) throw new Error("共享由来源项目管理");
    await this.withOwnerWrite(existing.owner, async () => {
      const current = this.findResource(id, projectDir);
      if (!current || projectKey(current.owner) !== projectKey(existing.owner)) throw new Error("共享由来源项目管理");
      this.change(current.owner, data => {
        const item = data.resources.find(r => r.id === id);
        if (!item || item.revision !== revision) throw new Error("共享设置已变化，请刷新后重试");
        data.resources = data.resources.filter(r => r.id !== id);
      });
    });
  }

  /** The caller must authorize the source file before invoking this host-only method. */
  async deliverFile(taskId: string, path: string, participants: SharedParticipant[], sourceProjectDir: string) {
    return (await this.deliverFiles(taskId, [{ path, participants }], sourceProjectDir))[0]!;
  }

  /** Validate the complete batch before persisting any delivery permission. */
  async deliverFiles(taskId: string, deliveries: Array<{ path: string; participants: SharedParticipant[] }>, sourceProjectDir: string): Promise<SharedWorkspaceResource[]> {
    const saved: SharedWorkspaceResource[] = [];
    if (!deliveries.length) return saved;
    for (const { path } of deliveries) {
      if (privateSegment(path)) throw new Error("协作投递不能包含宿主状态、凭据或内部目录");
    }
    return await this.withOwnerWrite(sourceProjectDir, async () => {
      this.change(sourceProjectDir, data => {
        for (const { path, participants } of deliveries) {
          const existing = data.resources.find(r => r.collaborationTaskId === taskId && canonicalPath(r.path) === canonicalPath(path));
          const merged = new Map((existing?.participants ?? []).map(p => [p.projectId, p]));
          for (const p of participants) { const old = merged.get(p.projectId); merged.set(p.projectId, { ...p, access: old?.access === "edit" ? "edit" : p.access }); }
          saved.push(this.upsert(data, { id: existing?.id, revision: existing?.revision, name: basename(path), path, participants: [...merged.values()], collaborationTaskId: taskId }));
        }
      });
      return saved;
    });
  }

  async removeDeliveries(taskId: string, sourceProjectDir: string): Promise<void> {
    await this.withOwnerWrite(sourceProjectDir, async () => {
      if (!this.read(sourceProjectDir).resources.some(resource => resource.collaborationTaskId === taskId)) return;
      this.change(sourceProjectDir, data => { data.resources = data.resources.filter(r => r.collaborationTaskId !== taskId); });
    });
  }

  sharedAccess(projectDir: string, value: string): "read" | "write" | undefined {
    const path = canonicalPath(value, projectDir);
    return sharedGrantAccess(this.grants(projectDir), path);
  }

  /**
   * Create one reference view for one host request. Directory listings can
   * format many paths from the same validated share snapshot; the next request
   * always creates a new view and observes revoked or changed grants.
   */
  fileReferenceContext(projectDir: string, identity: WorkspaceFileIdentity = {}): WorkspaceFileReferenceContext {
    const projectRoot = resolve(projectDir);
    const grants = this.grants(projectDir);
    const data = identity.extensionId && identity.extensionKind
      ? resolveExtensionDataDirectories({ projectDir, id: identity.extensionId, kind: identity.extensionKind,
        agentDir: identity.extensionAgentDir ?? agentDir, resourcesDir, dataScopes: identity.extensionDataScopes,
        installationScope: identity.extensionInstallationScope })
      : undefined;
    const dataPathReference = (path: string) => {
      if (!data || !identity.extensionId || !identity.extensionKind) return undefined;
      for (const scope of ["project", "global", "system", "globalDefaults", "systemDefaults"] as const) {
        const root = data[scope];
        if (!root) continue;
        const child = relative(resolve(root), path);
        if (!isAbsolute(child) && child !== ".." && !child.startsWith(".." + sep))
          return createExtensionDataReference(identity.extensionKind, identity.extensionId, scope, child.replaceAll("\\", "/"));
      }
      return undefined;
    };
    const sharedPathReference = (path: string) => {
      const match = grants.filter(grant => {
        const child = relative(grant.root, path);
        return grant.resource.type === "file" ? child === "" : !isAbsolute(child) && child !== ".." && !child.startsWith(".." + sep);
      }).sort((a, b) => b.root.length - a.root.length)[0];
      return match ? createSharedFileReference(match.resource.id, relative(match.root, path).replaceAll("\\", "/")) : undefined;
    };
    const reference = (value: string) => {
      const path = resolve(value);
      const dataReference = dataPathReference(path);
      if (dataReference) return dataReference;
      const relativeProject = relative(projectRoot, path);
      if (!isAbsolute(relativeProject) && relativeProject !== ".." && !relativeProject.startsWith(".." + sep))
        return projectFileReference(projectRoot, path);
      const sharedReference = sharedPathReference(path);
      if (sharedReference) return sharedReference;
      if (identity.extensionId) throw new Error("扩展文件必须位于当前项目、自己的数据目录或已授权的共享位置");
      return projectFileReference(projectRoot, path);
    };
    const resolveReference = (value: string, allowMissing = false) => {
      const dataReference = parseExtensionDataReference(value);
      if (dataReference) {
        if (!identity.extensionId || !identity.extensionKind || dataReference.id !== identity.extensionId || dataReference.kind !== identity.extensionKind)
          throw new Error("扩展数据引用不属于当前扩展");
        const root = data?.[dataReference.scope];
        if (!root) throw new Error("扩展没有该数据层的访问权");
        if (privateSegment(dataReference.relativePath)) throw new Error("不能访问扩展数据目录中的内部目录");
        return serverFilePath(root, dataReference.relativePath || ".", allowMissing);
      }
      const sharedReference = parseSharedFileReference(value);
      if (sharedReference) {
        const grant = grants.find(item => item.resource.id === sharedReference.id);
        if (!grant) throw new Error("共享文件引用已失效或当前项目无权访问");
        if (grant.resource.type === "file" && sharedReference.relativePath) throw new Error("共享文件引用不能包含子路径");
        return serverFilePath(grant.root, sharedReference.relativePath || ".", allowMissing);
      }
      const path = serverFilePath(projectRoot, value, allowMissing);
      if (identity.extensionId) {
        const relativeProject = relative(projectRoot, path);
        const inProject = !isAbsolute(relativeProject) && relativeProject !== ".." && !relativeProject.startsWith(".." + sep);
        if (!inProject && !dataPathReference(path) && !sharedPathReference(canonicalPath(path)))
          throw new Error("扩展文件必须位于当前项目、自己的数据目录或已授权的共享位置");
      }
      return path;
    };
    return Object.freeze({ reference, resolve: resolveReference });
  }

  /** Stable references cross App, Worker and execution-mode boundaries; host paths do not. */
  fileReference(projectDir: string, value: string, identity: WorkspaceFileIdentity = {}): string {
    return this.fileReferenceContext(projectDir, identity).reference(value);
  }

  /** Resolve against a fresh grant snapshot; authorization is checked again for the operation. */
  resolveFileReference(projectDir: string, value: string, allowMissing = false, identity: WorkspaceFileIdentity = {}): string {
    return this.fileReferenceContext(projectDir, identity).resolve(value, allowMissing);
  }

  /** A fresh, validated snapshot for one operation, never a permission cache. */
  private grants(projectDir: string): SharedGrant[] {
    const project = projectKey(projectDir);
    const projects = new Map<string, string>();
    const grants: SharedGrant[] = [];
    for (const resource of this.list(projectDir)) {
      const member = resource.participants.find(p => {
        let key = projects.get(p.projectPath);
        if (!key) { key = projectKey(p.projectPath); projects.set(p.projectPath, key); }
        return key === project;
      });
      if (!member) continue;
      try {
        const root = serverFilePath(projectDir, resource.path), stat = statSync(root);
        if ((resource.type === "folder" ? !stat.isDirectory() : !stat.isFile())
          || resource.rootIdentity !== rootIdentity(root, resource.type === "folder")) continue;
        grants.push({ resource, root: canonicalPath(root), access: member.access === "edit" ? "write" : "read" });
      } catch { /* Removed, replaced and linked shares no longer grant access. */ }
    }
    return grants;
  }

  roots(projectDir: string, write = false): string[] {
    const grants = this.grants(projectDir);
    return grants.filter(grant => !write || sharedGrantAccess(grants, grant.root) === "write").map(grant => grant.resource.path);
  }

  /** Host paths and the stable virtual targets used by isolated runners. */
  mounts(projectDir: string): WorkspaceSharedMount[] {
    return this.mountsFromGrants(this.grants(projectDir));
  }

  private mountsFromGrants(grants: SharedGrant[]): WorkspaceSharedMount[] {
    const merged = new Map<string, WorkspaceSharedMount>();
    for (const grant of grants) {
      // Resolve overlapping read/edit grants against this same snapshot.
      const access = sharedGrantAccess(grants, grant.root)!;
      const source = resolve(grant.resource.path), key = grant.root;
      const previous = merged.get(key);
      if (!previous || previous.access !== "write" && access === "write")
        merged.set(key, { source, target: sharedMountTarget(source), access, referenceRoot: sharedFileReferenceRoot(grant.resource.id) });
    }
    return [...merged.values()].sort((a, b) => a.target.localeCompare(b.target) || a.source.localeCompare(b.source));
  }

  /** Translate a virtual shared mount only while its project grant is current. */
  hostPathFromMount(projectDir: string, value: string): { path: string; access: "read" | "write" } | undefined {
    const normalized = value.replaceAll("\\", "/");
    if (!normalized.startsWith("/")) return;
    const grants = this.grants(projectDir), mounts = this.mountsFromGrants(grants);
    const path = new ExecutionPathMapper("mapped", mounts).mapPath(normalized, "execution", "host");
    if (!path) return;
    const canonical = canonicalPath(path);
    const access = sharedGrantAccess(grants, canonical);
    return access ? { path, access } : undefined;
  }

}

/** Both operands are already canonical; do not repeat filesystem lookups per grant. */
function sharedGrantAccess(grants: SharedGrant[], path: string): "read" | "write" | undefined {
    let access: "read" | "write" | undefined;
    for (const grant of grants) {
      const child = relative(grant.root, path);
      if (grant.resource.type === "file" ? child !== "" : isAbsolute(child) || child === ".." || child.startsWith("../") || child.startsWith("..\\")) continue;
      if (grant.access === "write") return "write";
      access = "read";
    }
    return access;
}

export const workspaceAccess = new WorkspaceAccessStore(
  projectWorkspaceAccessFile,
  () => listProjects().map(project => project.path)
);

/** Only logical shared resources are added; neighbouring project files stay private. */
export function projectBusinessRoots(projectDir: string) { return [resolve(projectDir), ...workspaceAccess.roots(projectDir)]; }
export function sharedLocationLabel(resource: SharedWorkspaceResource) { return resource.name || basename(resource.path); }
function rootIdentity(path: string, folder: boolean) {
  const stat = statSync(folder ? path : resolve(path, ".."));
  return `${stat.dev}:${stat.ino}:${stat.birthtimeMs}`;
}
