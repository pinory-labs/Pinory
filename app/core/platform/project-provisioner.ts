import { mkdir, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { z } from "zod";
import { controlPlane } from "../control-plane/index.ts";
import { restoreHosting } from "./hosting.ts";
import { appHomeDir } from "../paths.ts";
import { ensureProjectAgents } from "../project-agents.ts";
import { pathsEqual } from "../path-utils.ts";
import { managedStorageRoot, managedStorageId } from "../project-storage-location.ts";
import { NativeProjectStorage } from "../control-plane/native-project-storage.ts";
import { StoragePoolActivation } from "../control-plane/storage-pool-activation.ts";
import { BotRepository } from "../bots/repository.ts";
import { beginProjectTransition, isProjectTaskActive, markProjectRetired } from "../project-execution-gate.ts";

export const managedProjectStorage = new NativeProjectStorage(managedStorageRoot);
export const storagePoolActivation = new StoragePoolActivation(managedStorageRoot);
export const projectStorageBytes = z.number().int().min(1024 ** 2).max(2 ** 50).multipleOf(1024);

export async function managedProjectStorageCapacity(): Promise<number | undefined> {
  const status = await storagePoolActivation.status();
  return status.state === "enabled" ? status.bytes : undefined;
}

export async function resizeManagedProjectStorage(projectId: string, storageBytes: number) {
  const project = controlPlane().projects.find(projectId);
  if (!project || project.executionMode !== "project-isolated" || managedStorageId(project.path) !== projectId)
    throw new Error("此项目没有可调整的托管存储");
  const result = await managedProjectStorage.resize(projectId, projectStorageBytes.parse(storageBytes));
  if (result.limitBytes !== BigInt(storageBytes)) throw new Error("实际存储上限与请求不一致");
}

export const openingJobSchema = z
  .object({
    id: z.uuid(),
    projectId: z.uuid(),
    name: z.string().trim().min(1).max(100),
    template: z.literal("default-v1"),
    claimToken: z.uuid(),
    storageBytes: projectStorageBytes.optional(),
    metered: z.literal(true).optional(),
  })
  .strict();
export type OpeningJob = z.infer<typeof openingJobSchema>;

/** Only creates isolated systems in a host-owned root; never accepts remote paths or executable templates. */
export class ManagedProjectProvisioner {
  async retire(projectId:string,revision:string, signal:AbortSignal) {
    z.uuid().parse(projectId);z.uuid().parse(revision);
    const plane=controlPlane(),database=plane.database;
    const known=database.sql.prepare("SELECT * FROM project_retirements WHERE project_id=?").get(projectId);
    if(known && known.revision!==revision)throw new Error("退役任务身份不匹配");
    if(known?.done)return;
    const path=managedProjectStorage.location(projectId).workspace,project=plane.projects.find(projectId);
    if(!known && (!project?.managedStorage||!pathsEqual(project.path,path)))throw new Error("无法确认原托管项目");
    if(isProjectTaskActive(path))throw new Error("项目还有正在执行的任务，请稍后重试退役");
    const transition=beginProjectTransition(path,signal);
    try {
      await transition.ready;signal.throwIfAborted();
      new BotRepository(database).assertSourceRemovable(projectId);
      const volume=known ? JSON.parse(String(known.volume)) : await managedProjectStorage.retirementIdentity(projectId);
      const {quiesceProjectExecutionServices,removeProjectExecutionEnvironments}=await import("../execution-lifecycle.ts");
      if(!known){
        const {resolveContainerEngineAsync}=await import("../security/sandbox/container-engine.ts");
        if(!await resolveContainerEngineAsync())throw new Error("无法确认原项目容器已停止。请恢复容器引擎后重试。");
        await quiesceProjectExecutionServices(path,{closing:true});
        await removeProjectExecutionEnvironments(path);
        new BotRepository(database).assertSourceRemovable(projectId);
        database.transaction(()=>{
          database.sql.prepare("INSERT INTO project_retirements(project_id,revision,volume) VALUES(?,?,?)").run(projectId,revision,JSON.stringify(volume));
          plane.projects.remove(projectId);
        });
        markProjectRetired(path);
        const {forgetProjectSessions}=await import("../session-store.ts");forgetProjectSessions(path);
      }
      const {forgetWorkspaceProject}=await import("../control-plane/workspace-presentation.ts");
      forgetWorkspaceProject(projectId,path);
      await managedProjectStorage.retire(projectId,volume);
      database.sql.prepare("UPDATE project_retirements SET done=1 WHERE project_id=?").run(projectId);
    }finally{transition.release();}
  }
  async provision(input: OpeningJob): Promise<void> {
    const job = openingJobSchema.parse(input),
      plane = controlPlane();
    const root = resolve(appHomeDir, "systems");
    if(plane.database.sql.prepare("SELECT 1 FROM project_retirements WHERE project_id=?").get(job.projectId))
      throw new Error("该项目已进入退役流程");
    const existing = plane.projects.find(job.projectId);
    const useManaged = job.storageBytes !== undefined || (existing ? !!existing.managedStorage : !!await managedProjectStorageCapacity());
    const target = useManaged ? managedProjectStorage.location(job.projectId).workspace : join(root, job.projectId);
    const opening = plane.database.sql.prepare("SELECT project_id FROM platform_openings WHERE id=?").get(job.id);
    if (opening && opening.project_id !== job.projectId)
      throw new Error("开通任务的项目身份不一致");
    if (existing && (!opening || !pathsEqual(existing.path, target) || existing.executionMode !== "project-isolated"))
      throw new Error("项目身份已被其它数据占用");
    if (!useManaged) {
      await mkdir(root, { recursive: true });
      if (!pathsEqual(await realpath(root), root))
        throw new Error("系统根目录不能是外部链接");
      await mkdir(target, { recursive: true });
    }
    else {
      if (!await managedProjectStorageCapacity()) throw new Error("主机的托管存储暂不可用");
      await managedProjectStorage.prepare(job.projectId, job.storageBytes);
    }
    if (
      !useManaged && !pathsEqual(await realpath(root), root) ||
      !pathsEqual(await realpath(target), target)
    )
      throw new Error("系统目录不能链接到受控目录之外");
    plane.database.transaction(() => {
      const known = plane.database.sql
        .prepare("SELECT project_id FROM platform_openings WHERE id=?")
        .get(job.id);
      if (known && known.project_id !== job.projectId)
        throw new Error("开通任务的项目身份不一致");
      const project = plane.projects.find(job.projectId);
      if (
        project &&
        (!known ||
          resolve(project.path) !== target ||
          project.executionMode !== "project-isolated")
      )
        throw new Error("项目身份已被其它数据占用");
      if (!project)
        plane.projects.create({
          id: job.projectId,
          name: job.name,
          path: target,
          summary: "",
          executionMode: "project-isolated",
        });
      if (!known)
        plane.database.sql
          .prepare("INSERT INTO platform_openings(id,project_id) VALUES(?,?)")
          .run(job.id, job.projectId);
      if(job.metered)plane.database.sql.prepare("INSERT OR IGNORE INTO project_hosting(project_id,deadline) VALUES(?,0)").run(job.projectId);
    });
    if(job.metered)restoreHosting();
    ensureProjectAgents(target);
  }
}
