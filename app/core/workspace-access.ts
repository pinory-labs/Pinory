import { statSync, type Stats } from "node:fs";
import { basename, isAbsolute, relative, resolve, sep } from "node:path";
import { randomUUID } from "node:crypto";
import { agentDir, resourcesDir } from "./paths.ts";
import { pathKey } from "./path-utils.ts";
import { controlPlane } from "./control-plane/index.ts";
import { readProjectSecuritySettings } from "./project-store.ts";
import type { ShareRepository } from "./control-plane/shares.ts";
import { canonicalPath } from "./security/resources.ts";
import { fileReference as projectFileReference, serverFilePath } from "../../resources/extension-runtime/server-files.ts";
import { createExtensionDataReference, createSharedFileReference, parseExtensionDataReference, parseSharedFileReference } from "../../resources/extension-runtime/file-references.mjs";
import { resolveExtensionDataDirectories } from "../../resources/extension-runtime/extension-data.ts";
import { type SharedParticipant, type SharedWorkspaceResource } from "../shared/workspace-access.ts";

type SharedInput = { id?: string; revision?: number; name: string; path: string; participants: Array<Omit<SharedParticipant,'state'>>; collaborationTaskId?: string };
type SharedGrant = { resource: SharedWorkspaceResource; root: string; access: "read" | "write" };
export type WorkspaceFileIdentity = { extensionId?: string; extensionKind?: "app" | "plugin" | "skill"; extensionAgentDir?: string;
  extensionDataScopes?: readonly ("project" | "global" | "system")[]; extensionInstallationScope?: "system" | "global" | "project" };
export type WorkspaceFileReferenceContext = {
  reference(path: string): string;
  resolve(value: string, allowMissing?: boolean): string;
};
const projectKey = (path: string) => canonicalPath(path);
const privateSegment = (path: string) => path.split(/[\\/]/).some(part => [".pi", ".git"].includes(part.toLowerCase()));

/** Project-owned grants queried through the host control plane, never project files. */
export class WorkspaceAccessStore {
  private readonly ownerWrites = new Map<string, Promise<void>>();
  private get repository(): ShareRepository { return this.store ?? controlPlane().shares; }
  private readonly store?: ShareRepository;
  constructor(store?: ShareRepository) { this.store = store; }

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

  private findResource(id: string): { owner: string; resource: SharedWorkspaceResource } | undefined {
    return this.repository.find(id);
  }

  list(projectDir?: string, page?: { offset: number; limit: number }): SharedWorkspaceResource[] {
    return this.repository.list(projectDir, page);
  }

  owned(projectDir: string): SharedWorkspaceResource[] { return this.repository.owned(projectDir); }

  private upsert(previous: SharedWorkspaceResource | undefined, input: SharedInput, owner: string): SharedWorkspaceResource {
    if (typeof input.name !== "string" || !input.name.trim() || input.name.length > 100 || !Array.isArray(input.participants) || !input.participants.length || input.participants.length > 101) throw new Error("请填写共享名称并选择参与项目");
    const path = serverFilePath(process.cwd(), input.path);
    const stat = statSync(path); if (!stat.isFile() && !stat.isDirectory()) throw new Error("请选择普通文件或文件夹");
    const seen = new Set<string>();
    for (const p of input.participants) {
      if (!p || typeof p.projectId !== "string" || !p.projectId || typeof p.projectPath !== "string" || !["read", "edit"].includes(p.access) || seen.has(p.projectId)) throw new Error("共享参与项目无效");
      seen.add(p.projectId); serverFilePath(process.cwd(), p.projectPath);
    }
    if (input.id && !previous) throw new Error("共享已停止，请刷新列表");
    if (previous && (previous.revision !== input.revision || canonicalPath(previous.path) !== canonicalPath(path))) throw new Error("共享设置已变化，请刷新后重试");
    const saved: SharedWorkspaceResource = { id: previous?.id ?? randomUUID(), name: input.name.trim(), path, type: stat.isDirectory() ? "folder" : "file", rootIdentity: rootIdentity(path, stat.isDirectory()), participants: input.participants.map(member => {
      const before = previous?.participants.find(p => p.projectId === member.projectId);
      const state = projectKey(member.projectPath) === projectKey(owner) ? 'accepted' : before && before.access === member.access && before.recipientId === member.recipientId ? before.state : 'pending';
      return { ...member, state };
    }), revision: (previous?.revision ?? 0) + 1, updatedAt: Date.now(), collaborationTaskId: previous?.collaborationTaskId ?? input.collaborationTaskId };
    return saved;
  }

  async save(projectDir: string, input: SharedInput): Promise<SharedWorkspaceResource> {
    const existing = input.id ? this.findResource(input.id) : undefined;
    if (input.id && !existing) throw new Error("共享已停止，请刷新列表");
    if (existing && projectKey(existing.owner) !== projectKey(projectDir)) throw new Error("共享由来源项目管理");
    const owner = existing?.owner ?? projectDir;
    return await this.withOwnerWrite(owner, async () => {
      const current = input.id ? this.findResource(input.id) : undefined;
      if (input.id && !current) throw new Error("共享已停止，请刷新列表");
      if (current && projectKey(current.owner) !== projectKey(owner)) throw new Error("共享由来源项目管理");
      let saved!: SharedWorkspaceResource;
      const id = input.id ?? randomUUID();
      this.repository.mutate(owner, id, previous => { saved = this.upsert(previous, input, owner); saved.id = id; return saved; });
      return saved;
    });
  }

  async remove(projectDir: string, id: string, revision: number): Promise<void> {
    const existing = this.findResource(id);
    if (!existing || projectKey(existing.owner) !== projectKey(projectDir)) throw new Error("共享由来源项目管理");
    await this.withOwnerWrite(existing.owner, async () => {
      const current = this.findResource(id);
      if (!current || projectKey(current.owner) !== projectKey(existing.owner)) throw new Error("共享由来源项目管理");
      this.repository.mutate(current.owner, id, item => {
        if (!item || item.revision !== revision) throw new Error("共享设置已变化，请刷新后重试");
        return undefined;
      });
    });
  }

  async respond(projectDir: string, id: string, revision: number, state: 'accepted' | 'declined'): Promise<void> {
    const existing = this.findResource(id);
    if (!existing || projectKey(existing.owner) === projectKey(projectDir)) throw new Error('共享邀请不存在');
    await this.withOwnerWrite(existing.owner, async () => this.repository.mutate(existing.owner, id, resource => {
      const member = resource?.participants.find(item => projectKey(item.projectPath) === projectKey(projectDir));
      if (!resource || !member) throw new Error('共享邀请不存在');
      if (member.state === state) return resource;
      if (resource.revision !== revision) throw new Error('共享设置已变化，请刷新后重试');
      member.state = state; resource.revision++; resource.updatedAt = Date.now();
      return resource;
    }));
  }

  async reinvite(projectDir: string, id: string, revision: number, recipientId: string): Promise<void> {
    await this.withOwnerWrite(projectDir, async () => this.repository.mutate(projectDir, id, resource => {
      if (!resource || resource.revision !== revision) throw new Error('共享设置已变化，请刷新后重试');
      const member = resource.participants.find(item => item.recipientId === recipientId);
      if (!member) throw new Error('接收者不存在');
      if (member.state === 'pending') return resource;
      member.state = 'pending'; resource.revision++; resource.updatedAt = Date.now();
      return resource;
    }));
  }

  sharedAccess(projectDir: string, value: string): "read" | "write" | undefined {
    const path = canonicalPath(value, projectDir);
    return sharedGrantAccess(this.grants(projectDir, path), path);
  }

  /**
   * Create one reference view for one host request. Directory listings can
   * format many paths from the same validated share snapshot; the next request
   * always creates a new view and observes revoked or changed grants.
   */
  fileReferenceContext(projectDir: string, identity: WorkspaceFileIdentity = {}): WorkspaceFileReferenceContext {
    const projectRoot = resolve(projectDir);
    const hostUnrestricted = readProjectSecuritySettings(projectDir).executionMode === "host-unrestricted";
    const grantViews = new Map<string, SharedGrant[]>();
    let resources: SharedWorkspaceResource[] | undefined;
    const grantsFor = (path: string) => { let grants = grantViews.get(path); if (!grants) { grants = this.grants(projectDir, path, resources ??= this.list(projectDir)); grantViews.set(path, grants); } return grants; };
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
      const match = grantsFor(path).filter(grant => {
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
      if (identity.extensionId && !hostUnrestricted) throw new Error("扩展文件必须位于当前项目、自己的数据目录或已授权的共享位置");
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
        const resource = this.findResource(sharedReference.id)?.resource;
        const grant = resource ? this.grants(projectDir, resource.path, [resource]).find(item => item.resource.id === sharedReference.id) : undefined;
        if (!grant) throw new Error("共享文件引用已失效或当前项目无权访问");
        if (grant.resource.type === "file" && sharedReference.relativePath) throw new Error("共享文件引用不能包含子路径");
        return serverFilePath(grant.root, sharedReference.relativePath || ".", allowMissing);
      }
      const path = serverFilePath(projectRoot, value, allowMissing);
      if (identity.extensionId) {
        const relativeProject = relative(projectRoot, path);
        const inProject = !isAbsolute(relativeProject) && relativeProject !== ".." && !relativeProject.startsWith(".." + sep);
        if (!hostUnrestricted && !inProject && !dataPathReference(path) && !sharedPathReference(canonicalPath(path)))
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
  private grants(projectDir: string, target?: string, resources = this.list(projectDir)): SharedGrant[] {
    const project = pathKey(resolve(projectDir));
    const projects = new Map<string, string>();
    const grants: SharedGrant[] = [];
    for (const resource of resources) {
      if (target) { const child = relative(resolve(resource.path), resolve(target)); if (resource.type === "file" ? child !== "" : isAbsolute(child) || child === ".." || child.startsWith(".." + sep)) continue; }
      const member = resource.participants.find(p => {
        let key = projects.get(p.projectPath);
        if (!key) { key = pathKey(resolve(p.projectPath)); projects.set(p.projectPath, key); }
        return key === project;
      });
      if (!member || member.state !== 'accepted') continue;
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
    // Registry metadata only. The selected target is validated by sharedAccess.
    const project = pathKey(resolve(projectDir));
    return this.list(projectDir).filter(resource => resource.participants.some(member => member.state === 'accepted' && pathKey(resolve(member.projectPath)) === project && (!write || member.access === "edit"))).map(resource => resource.path);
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

export const workspaceAccess = new WorkspaceAccessStore();

/** Only logical shared resources are added; neighbouring project files stay private. */
export function projectBusinessRoots(projectDir: string) { return [resolve(projectDir), ...workspaceAccess.roots(projectDir)]; }
export function sharedLocationLabel(resource: SharedWorkspaceResource) { return resource.name || basename(resource.path); }
function rootIdentity(path: string, folder: boolean) {
  return sharedRootIdentity(statSync(folder ? path : resolve(path, "..")));
}

export function sharedRootIdentity(stat: Pick<Stats, "dev" | "ino" | "birthtimeMs">) {
  return `${stat.dev}:${stat.ino}:${stat.birthtimeMs}`;
}
