import { existsSync, statSync } from "node:fs";
import { basename, relative, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { projectWorkspaceAccessFile } from "./paths.ts";
import { readJsonFile, writeJsonAtomic } from "./json-file.ts";
import { canonicalPath, pathInside } from "./security/resources.ts";
import { serverFilePath } from "../../resources/extension-runtime/server-files.ts";
import { type SharedParticipant, type SharedWorkspaceResource } from "../shared/workspace-access.ts";
import { listProjects } from "./project-store.ts";
import { sharedMountTarget } from "./security/sandbox/mount-identity.ts";

type Store = { resources: SharedWorkspaceResource[] };
type SharedInput = { id?: string; revision?: number; name: string; path: string; participants: SharedParticipant[]; collaborationTaskId?: string };
const empty = (): Store => ({ resources: [] });
const projectKey = (path: string) => canonicalPath(path);
const privateSegment = (path: string) => path.split(/[\\/]/).some(part => [".pi", ".git"].includes(part.toLowerCase()));

/** Project-owned sharing records. Reads aggregate registered projects. */
export class WorkspaceAccessStore {
  private readonly cache = new Map<string, { signature: string; store: Store }>();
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
    if (privateSegment(path)) throw new Error("不能共享宿主状态、凭据或内部目录");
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

  save(projectDir: string, input: SharedInput): SharedWorkspaceResource {
    const existing = input.id ? this.findResource(input.id, projectDir) : undefined;
    if (input.id && !existing) throw new Error("共享已停止，请刷新列表");
    if (existing && projectKey(existing.owner) !== projectKey(projectDir)) throw new Error("共享由来源项目管理");
    const owner = existing?.owner ?? projectDir;
    let saved!: SharedWorkspaceResource;
    this.change(owner, data => { saved = this.upsert(data, input); });
    return saved;
  }

  remove(projectDir: string, id: string, revision: number) {
    const existing = this.findResource(id, projectDir);
    if (!existing || projectKey(existing.owner) !== projectKey(projectDir)) throw new Error("共享由来源项目管理");
    this.change(existing.owner, data => {
      const item = data.resources.find(r => r.id === id);
      if (!item || item.revision !== revision) throw new Error("共享设置已变化，请刷新后重试");
      data.resources = data.resources.filter(r => r.id !== id);
    });
  }

  /** The caller must authorize the source file before invoking this host-only method. */
  deliverFile(taskId: string, path: string, participants: SharedParticipant[], sourceProjectDir: string) {
    return this.deliverFiles(taskId, [{ path, participants }], sourceProjectDir)[0]!;
  }

  /** Validate the complete batch before persisting any delivery permission. */
  deliverFiles(taskId: string, deliveries: Array<{ path: string; participants: SharedParticipant[] }>, sourceProjectDir: string) {
    const saved: SharedWorkspaceResource[] = [];
    if (!deliveries.length) return saved;
    this.change(sourceProjectDir, data => {
      for (const { path, participants } of deliveries) {
        const previous = data.resources.find(r => r.collaborationTaskId === taskId && canonicalPath(r.path) === canonicalPath(path));
        const merged = new Map((previous?.participants ?? []).map(p => [p.projectId, p]));
        for (const p of participants) { const old = merged.get(p.projectId); merged.set(p.projectId, { ...p, access: old?.access === "edit" ? "edit" : p.access }); }
        saved.push(this.upsert(data, { id: previous?.id, revision: previous?.revision, name: basename(path), path, participants: [...merged.values()], collaborationTaskId: taskId }));
      }
    });
    return saved;
  }

  removeDeliveries(taskId: string, sourceProjectDir: string) {
    if (this.read(sourceProjectDir).resources.some(r => r.collaborationTaskId === taskId)) {
      this.change(sourceProjectDir, data => { data.resources = data.resources.filter(r => r.collaborationTaskId !== taskId); });
    }
  }

  sharedAccess(projectDir: string, value: string): "read" | "write" | undefined {
    const path = canonicalPath(value, projectDir);
    if (privateSegment(path)) return;
    let access: "read" | "write" | undefined;
    for (const resource of this.list(projectDir)) {
      const member = resource.participants.find(p => projectKey(p.projectPath) === projectKey(projectDir));
      if (!member) continue;
      try { const root = serverFilePath(projectDir, resource.path); const stat = statSync(root); if ((resource.type === "folder" ? !stat.isDirectory() : !stat.isFile()) || resource.rootIdentity !== rootIdentity(root, resource.type === "folder")) continue; } catch { continue; }
      if (resource.type === "file" ? path !== canonicalPath(resource.path) : !pathInside(resource.path, path)) continue;
      if (resource.type === "folder" && privateSegment(relative(resource.path, path))) continue;
      if (member.access === "edit") return "write";
      access = "read";
    }
    return access;
  }

  roots(projectDir: string, write = false): string[] {
    return this.list(projectDir).filter(r => this.sharedAccess(projectDir, r.path) === "write" || !write && this.sharedAccess(projectDir, r.path) === "read").map(r => r.path);
  }

  /** Host paths and the stable virtual targets used by isolated runners. */
  mounts(projectDir: string): Array<{ source: string; target: string; access: "read" | "write" }> {
    const merged = new Map<string, { source: string; target: string; access: "read" | "write" }>();
    for (const resource of this.list(projectDir)) {
      const access = this.sharedAccess(projectDir, resource.path);
      if (!access) continue;
      const source = resolve(resource.path), key = projectKey(source);
      const previous = merged.get(key);
      // A project that has both a read and an edit grant for the same source
      // gets the wider grant once. This also makes the mount plan independent
      // of project-registration and delivery-record order.
      if (!previous || previous.access !== "write" && access === "write")
        merged.set(key, { source, target: sharedMountTarget(source), access });
    }
    return [...merged.values()].sort((a, b) => a.target.localeCompare(b.target) || a.source.localeCompare(b.source));
  }

  /** Translate a virtual shared mount only while its project grant is current. */
  hostPathFromMount(projectDir: string, value: string): { path: string; access: "read" | "write" } | undefined {
    const normalized = value.replaceAll("\\", "/");
    for (const mount of this.mounts(projectDir)) {
      if (normalized !== mount.target && !normalized.startsWith(mount.target + "/")) continue;
      const suffix = normalized.slice(mount.target.length).replace(/^\/+/, "");
      if (suffix.split("/").some(part => part === "." || part === "..")) return;
      const path = suffix ? resolve(mount.source, ...suffix.split("/")) : mount.source;
      if (!pathInside(mount.source, path)) return;
      const access = this.sharedAccess(projectDir, path);
      return access ? { path, access } : undefined;
    }
  }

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
