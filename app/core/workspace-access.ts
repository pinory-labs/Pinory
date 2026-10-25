import { existsSync, statSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { hostStateDir, agentDir } from "./paths.ts";
import { readJsonFile, writeJsonAtomic } from "./json-file.ts";
import { canonicalPath, pathInside } from "./security/resources.ts";
import { serverFilePath } from "../../resources/extension-runtime/server-files.ts";
import { sourceKey, type FileAccessMode, type WorkspaceSource, type SharedParticipant, type SharedWorkspaceResource } from "../shared/workspace-access.ts";

type Store = { resources: SharedWorkspaceResource[]; files: Record<string, FileAccessMode> };
type SharedInput = { id?: string; revision?: number; name: string; path: string; participants: SharedParticipant[]; collaborationTaskId?: string };
const empty = (): Store => ({ resources: [], files: {} });
const projectKey = (path: string) => canonicalPath(path);
const ownerKey = (path: string, source: WorkspaceSource) => JSON.stringify([projectKey(path), sourceKey(source)]);
function validSource(source: WorkspaceSource) {
  if (!source || !["agent", "app", "plugin"].includes(source.kind) || typeof source.id !== "string" || !/^[\w.-]{1,180}$/.test(source.id)) throw new Error("权限来源无效");
}
const privateSegment = (path: string) => path.split(/[\\/]/).some(part => [".pi", ".git"].includes(part.toLowerCase()));

/** Host-owned relationships. No writer is exposed to extension or model APIs. */
export class WorkspaceAccessStore {
  private cache?: { signature: string; store: Store };
  readonly file: string;
  constructor(file: string) { this.file=file; }
  private read(): Store {
    const stat = existsSync(this.file) ? statSync(this.file) : undefined;
    const signature = stat ? `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}` : "missing";
    if (this.cache?.signature === signature) return this.cache.store;
    const data = readJsonFile(this.file) as Store | undefined;
    if (data && (!Array.isArray(data.resources) || !data.files || typeof data.files !== "object")) throw new Error("权限登记文件无效，请检查宿主配置");
    const store = data ?? empty(); this.cache = { signature, store }; return store;
  }
  private change(change: (data: Store) => void) {
    const data = structuredClone(this.read()); change(data);
    writeJsonAtomic(this.file, data); this.cache = undefined;
  }
  list(projectDir?: string): SharedWorkspaceResource[] {
    return structuredClone(this.read().resources.filter(item => !projectDir || item.participants.some(p => projectKey(p.projectPath) === projectKey(projectDir))));
  }
  private upsert(data: Store, input: SharedInput): SharedWorkspaceResource {
    if (typeof input.name !== "string" || !input.name.trim() || input.name.length > 100 || !Array.isArray(input.participants) || !input.participants.length || input.participants.length > 64) throw new Error("请填写共享名称并选择参与项目");
    const path = serverFilePath(process.cwd(), input.path);
    if (privateSegment(path)) throw new Error("不能共享宿主状态、凭据或内部目录");
    const stat = statSync(path); if (!stat.isFile() && !stat.isDirectory()) throw new Error("请选择普通文件或文件夹");
    if (pathInside(agentDir, path) || pathInside(hostStateDir, path)) throw new Error("不能共享宿主私有数据");
    const seen = new Set<string>();
    for (const p of input.participants) {
      if (!p || typeof p.projectId !== "string" || !p.projectId || typeof p.projectPath !== "string" || !["read", "edit"].includes(p.access) || seen.has(p.projectId)) throw new Error("共享参与项目无效");
      seen.add(p.projectId); serverFilePath(process.cwd(), p.projectPath);
    }
    const previous = input.id ? data.resources.find(r => r.id === input.id) : undefined;
    if (input.id && !previous) throw new Error("共享已停止，请刷新列表");
    if (previous && (previous.revision !== input.revision || canonicalPath(previous.path) !== canonicalPath(path))) throw new Error("共享设置已变化，请刷新后重试");
    if (!previous && data.resources.length >= 256) throw new Error("共享位置数量已满");
    if (!previous && data.resources.some(r => canonicalPath(r.path) === canonicalPath(path)&&r.collaborationTaskId===input.collaborationTaskId)) throw new Error("这个原件已经共享，请修改现有共享");
    const saved: SharedWorkspaceResource = { id: previous?.id ?? randomUUID(), name: input.name.trim(), path, type: stat.isDirectory() ? "folder" : "file", rootIdentity: rootIdentity(path,stat.isDirectory()), participants: structuredClone(input.participants), revision: (previous?.revision ?? 0) + 1, updatedAt: Date.now(),collaborationTaskId:previous?.collaborationTaskId??input.collaborationTaskId };
    data.resources = [...data.resources.filter(r => r.id !== saved.id), saved];
    return saved;
  }
  save(input: SharedInput): SharedWorkspaceResource {
    let saved!: SharedWorkspaceResource;
    this.change(data => { saved = this.upsert(data, input); });
    return saved;
  }
  remove(id: string, revision: number) {
    this.change(data => { const item = data.resources.find(r => r.id === id); if (!item || item.revision !== revision) throw new Error("共享设置已变化，请刷新后重试"); data.resources = data.resources.filter(r => r.id !== id); });
  }
  /** The caller must authorize the source file before invoking this host-only method. */
  deliverFile(taskId:string,path:string,participants:SharedParticipant[]) {
    return this.deliverFiles(taskId,[{path,participants}])[0]!;
  }
  /** Validate the complete batch before persisting any delivery permission. */
  deliverFiles(taskId:string,deliveries:Array<{path:string;participants:SharedParticipant[]}>) {
    const saved: SharedWorkspaceResource[]=[];
    if(!deliveries.length)return saved;
    this.change(data=>{
      for(const {path,participants} of deliveries){
        const previous=data.resources.find(r=>r.collaborationTaskId===taskId&&canonicalPath(r.path)===canonicalPath(path));
        const merged=new Map((previous?.participants??[]).map(p=>[p.projectId,p]));
        for(const p of participants){const old=merged.get(p.projectId);merged.set(p.projectId,{...p,access:old?.access==='edit'?'edit':p.access});}
        saved.push(this.upsert(data,{id:previous?.id,revision:previous?.revision,name:basename(path),path,participants:[...merged.values()],collaborationTaskId:taskId}));
      }
    });
    return saved;
  }
  removeDeliveries(taskId:string) {if(this.read().resources.some(r=>r.collaborationTaskId===taskId))this.change(data=>{data.resources=data.resources.filter(r=>r.collaborationTaskId!==taskId);});}
  sharedAccess(projectDir: string, value: string): "read" | "write" | undefined {
    const path = canonicalPath(value, projectDir);
    if (privateSegment(path)) return;
    let access: "read" | "write" | undefined;
    for (const resource of this.read().resources) {
      const member = resource.participants.find(p => projectKey(p.projectPath) === projectKey(projectDir));
      if (!member) continue;
      // Reject replaced roots, junctions and unavailable mounts at use time.
      try { const root = serverFilePath(projectDir, resource.path); const stat = statSync(root); if ((resource.type === "folder" ? !stat.isDirectory() : !stat.isFile()) || resource.rootIdentity !== rootIdentity(root,resource.type==="folder")) continue; } catch { continue; }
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
  fileMode(projectDir: string, source: WorkspaceSource): FileAccessMode { return this.read().files[ownerKey(projectDir, source)] ?? "follow"; }
  setFileMode(projectDir: string, source: WorkspaceSource, mode: FileAccessMode) {
    validSource(source); if (source.kind === "agent" || !["own", "follow"].includes(mode)) throw new Error("文件范围设置无效");
    this.change(data => { data.files[ownerKey(projectDir, source)] = mode; });
  }
}
export const workspaceAccess = new WorkspaceAccessStore(join(hostStateDir, "workspace-access.json"));

/** Only logical shared resources are added; neighbouring project files stay private. */
export function projectBusinessRoots(projectDir: string) { return [resolve(projectDir), ...workspaceAccess.roots(projectDir)]; }
export function sharedLocationLabel(resource: SharedWorkspaceResource) { return resource.name || basename(resource.path); }
function rootIdentity(path:string,folder:boolean) {
  // A file save replaces its inode. Bind individual file grants to the parent
  // directory identity and filename; folder grants bind the directory itself.
  const stat=statSync(folder?path:resolve(path,".."));
  return `${stat.dev}:${stat.ino}:${stat.birthtimeMs}`;
}
