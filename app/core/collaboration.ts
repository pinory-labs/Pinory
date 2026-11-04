import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { agentDir, projectCollaborationDir } from "./paths.ts";
import { findExtensionResource } from "./extension-index.ts";
import { currentSecurityContext } from "./security/context.ts";
import { readJsonFile, writeJsonAtomic } from "./json-file.ts";
import { findProject, listProjects } from "./project-store.ts";
import { agentWorkLimits } from "./agent-work-limits.ts";
import { emptyCollaborationUsage, type CollaborationTask, type CollaborationBranch, type CollaborationSelection, type CollaborationUsage } from "../shared/collaboration.ts";
import type { SharedParticipant, WorkspaceSource } from "../shared/workspace-access.ts";
import { sourceKey } from "../shared/workspace-access.ts";
import { estimateTextTokens } from "@earendil-works/pi-ai/utils/estimate";
import { installCollaborationGuard } from "./collaboration-context.ts";
import { canonicalPath, pathInside } from "./security/resources.ts";
import { createSystemPrincipal } from "./security/broker.ts";
import { getSecurityRuntime } from "./security/runtime.ts";
import { evaluateCapabilityRequest } from "./security/policy.ts";
import type { CapabilityRequest } from "./security/types.ts";
import type { CollaborationAssignment } from "../../resources/extension-runtime/collaboration-contract.ts";
import { workspaceAccess } from "./workspace-access.ts";
import { serverFilePath } from "../../resources/extension-runtime/server-files.ts";
import { enforceExecutionAsync } from "./execution-policy.ts";

type Caller = { projectId: string; sessionId: string; source: WorkspaceSource; installation?: string };
function cooperationRequest(caller:Caller,taskId?:string):CapabilityRequest {
  const project=findProject(caller.projectId);if(!project)throw new Error("来源 Agent 不存在");
  const owner=caller.source.kind==='agent'?{kind:'runtime' as const,id:'pinory-runtime'}:{kind:caller.source.kind,id:caller.source.id};
  return {capability:'agent.collaborate',operation:'agent.cooperate',approvalRequired:true,
    principal:createSystemPrincipal({projectId:project.path,projectPath:project.path,sessionId:caller.sessionId,taskId,chain:[{kind:'project',id:project.path},owner]}),
    interactive:!currentSecurityContext()?.background,resource:{kind:'generic',value:'Agent 合作'},
    summary:'邀请其他 Agent 工作并交付任务资料，会产生模型用量。'};
}
export function cooperationDecision(caller:Caller, taskId: string | null = currentSecurityContext()?.taskId ?? null) {
  // Inviting a registered Agent is an ordinary Agent action. Extension callers
  // retain their host-bound identity and their own cooperation permission.
  if(caller.source.kind==='agent')return {effect:'allow' as const};
  const request=cooperationRequest(caller,taskId??undefined),runtime=getSecurityRuntime(request.principal.projectPath!);
  return evaluateCapabilityRequest(request,{policy:runtime.broker.getPolicy(),grants:runtime.broker.listGrants()});
}
type Assignment = CollaborationAssignment;
type Executor = (task: CollaborationTask, branch: CollaborationBranch, prompt: string, signal: AbortSignal, usage: (value: CollaborationUsage) => void) => Promise<string>;
const fingerprint = (value: unknown) => createHash("sha256").update(JSON.stringify(value, (_key, item) => item && typeof item === "object" && !Array.isArray(item) ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item)).digest("hex");
const maxArtifactBytes = 1024 * 1024;
const maxStoredBytes = 128 * 1024 * 1024;
const terminal = (s: string) => ["completed", "failed", "cancelled"].includes(s);

/** Durable task metadata; Agent sessions and provider requests remain native Pi. */
export class CollaborationManager {
  private active = new Map<string, { controller: AbortController; done: Promise<void> }>();
  private readonly recoveredDirectories = new Set<string>();
  private preparing=new Map<string,Caller>();
  private deleting=new Set<string>();
  private dispatches=new Map<string,Set<Promise<unknown>>>();
  private dispatchControllers=new Map<string,Set<AbortController>>();
  private readonly directoryFor: (projectId: string) => string;
  private readonly sharedTestDirectory?: string;
  private execute: Executor;
  constructor(directory: string | ((projectId: string) => string), execute: Executor = executePiBranch) {
    this.sharedTestDirectory = typeof directory === "string" ? directory : undefined;
    this.directoryFor = typeof directory === "string" ? () => directory : directory;
    this.execute=execute;
  }
  private directories(): string[] {
    return this.sharedTestDirectory ? [this.sharedTestDirectory] : [...new Set(listProjects().map(project => this.directoryFor(project.id)))];
  }
  private taskDirectory(task: Pick<CollaborationTask, "sourceProjectId">) { return this.directoryFor(task.sourceProjectId); }
  private findDirectory(id: string): string | undefined {
    if (!/^[a-f0-9-]{32,36}$/.test(id)) throw new Error("协作标识无效");
    return this.directories().find(directory => existsSync(join(directory, id + ".json")));
  }
  private path(id: string, directory = this.findDirectory(id)) { if (!/^[a-f0-9-]{32,36}$/.test(id)) throw new Error("协作标识无效"); return join(directory ?? this.directories()[0] ?? "", id + ".json"); }
  private write(task: CollaborationTask) { task.revision++; task.updatedAt = Date.now(); writeJsonAtomic(this.path(task.id, this.taskDirectory(task)), task); }
  private async removeRecord(task:CollaborationTask): Promise<void> {
    const directory = this.taskDirectory(task);
    const source = findProject(task.sourceProjectId);
    if (source) await workspaceAccess.removeDeliveries(task.id, source.path);
    unlinkSync(this.path(task.id, directory));
    for(const branch of task.branches)try{unlinkSync(join(this.taskDirectory(task),branch.id+".txt"));}catch(error){if((error as NodeJS.ErrnoException).code!=="ENOENT")throw error;}
  }
  private async reserveStorage(directory:string,bytes:number,keep:string): Promise<void> {
    const used=()=>readdirSync(directory).filter(f=>/\.(json|txt)$/.test(f)).reduce((sum,file)=>sum+statSync(join(directory,file)).size,0);
    let size=used();
    if(size+bytes<=maxStoredBytes)return;
    for(const task of this.list().reverse()) {
      if((!this.sharedTestDirectory&&this.taskDirectory(task)!==directory)||task.id===keep||!terminal(task.status)||task.branches.some(b=>this.active.has(b.id)))continue;
      await this.removeRecord(task);size=used();
      if(size+bytes<=maxStoredBytes)return;
    }
    throw new Error("未完成的协作记录已占满 128 MiB，请先处理现有任务");
  }
  private recover() {
    for (const directory of this.directories()) {
    if (this.recoveredDirectories.has(directory)) continue;
    if (!existsSync(directory)) continue;
    this.recoveredDirectories.add(directory);
    for (const file of readdirSync(directory).filter(f=>/^[a-f0-9-]{32,36}\.json$/.test(f))) {
      let task:CollaborationTask|undefined;
      try{task=readJsonFile(join(directory,file)) as CollaborationTask|undefined;}catch{continue;}
      if (!task || !Array.isArray(task.branches) || !Array.isArray(task.members)) continue;
      let changed = false;
      for (const branch of task.branches) if (["running","queued"].includes(branch.status)) { branch.status = "needs_attention"; branch.error = "宿主重启中断了这项工作，请查看记录后决定是否继续；未自动重放操作。"; changed = true; }
      if (changed) { task.status = "needs_attention"; this.write(task); }
    }
    }
  }
  read(id: string): CollaborationTask { this.recover(); const directory=this.findDirectory(id); const task = directory ? readJsonFile(this.path(id,directory)) as CollaborationTask | undefined : undefined; if (!task || !Array.isArray(task.branches) || !Array.isArray(task.members)) throw new Error("找不到这项协作或记录已损坏");if(task.status==='preparing'&&!task.branches.length&&Date.now()-task.updatedAt>15*60_000){task.status='cancelled';this.preparing.delete(id);this.write(task);} return task; }
  finishPreparing(id:string,failed=false) { const task=this.read(id);this.preparing.delete(id);if(task.status==="preparing"&&!task.branches.length){task.status=failed?"needs_attention":"completed";this.write(task);} }
  finishSessionPreparing(projectDir:string,sessionId:string,failed=false){for(const[id,caller]of this.preparing){const project=findProject(caller.projectId);if(caller.source.kind==='agent'&&caller.sessionId===sessionId&&project&&canonicalPath(project.path)===canonicalPath(projectDir))this.finishPreparing(id,failed);}}
  list(projectId?: string): CollaborationTask[] {
    this.recover();
    return this.directories().filter(existsSync).flatMap(directory=>readdirSync(directory).filter(f=>/^[a-f0-9-]{32,36}\.json$/.test(f)).flatMap(f=>{try{return [this.read(f.slice(0,-5))];}catch{return [];}}))
      .filter(t=>!projectId || t.sourceProjectId===projectId || t.members.some(m=>m.projectId===projectId)).sort((a,b)=>b.updatedAt-a.updatedAt);
  }
  assertCaller(task: CollaborationTask, caller: Caller) {
    if (task.sourceProjectId !== caller.projectId || task.sourceSessionId !== caller.sessionId || sourceKey(task.source) !== sourceKey(caller.source) || task.installation !== caller.installation) throw new Error("不能操作其他来源的协作任务");
  }
  prepare(caller:Caller,selection:CollaborationSelection) {
    // Only the authenticated host UI calls prepare. Extensions receive an opaque,
    // single-task ticket, never a flag that could approve their own request.
    if(!selection?.projects?.length||selection.projects.length>8)throw new Error("请选择合作 Agent");
    if(cooperationDecision(caller).effect==='deny')throw new Error("此来源已被禁止使用 Agent 合作，请在权限设置中修改");
    const directory=this.directoryFor(caller.projectId);mkdirSync(directory,{recursive:true});
    const grants=readdirSync(directory).filter(f=>/^[a-f0-9-]{36}\.grant\.json$/.test(f));
    for(const file of grants){const grant=readJsonFile(join(directory,file)) as {expiresAt:number};if(grant.expiresAt<Date.now())unlinkSync(join(directory,file));}
    if(readdirSync(directory).filter(f=>f.endsWith(".grant.json")).length>=256)throw new Error("待提交的协作过多");
    const id=randomUUID();writeJsonAtomic(join(directory,id+".grant.json"),{caller,selection,expiresAt:Date.now()+15*60_000});return{grantId:id};
  }
  async createPrepared(caller:Caller,grantId:string,messageId:string,instruction:string): Promise<CollaborationTask> {
    if(!/^[a-f0-9-]{36}$/.test(grantId))throw new Error("协作确认无效");
    const path=join(this.directoryFor(caller.projectId),grantId+".grant.json"),grant=readJsonFile(path) as {caller:Caller;selection:CollaborationSelection;expiresAt:number;messageId?:string};
    if(!grant || fingerprint(grant.caller)!==fingerprint(caller) || grant.expiresAt<Date.now() || grant.messageId && grant.messageId!==messageId)throw new Error("协作确认已失效，请重新选择");
    grant.messageId=messageId;writeJsonAtomic(path,grant);
    return await this.create(caller,grant.selection,messageId,instruction,true);
  }
  async create(caller: Caller, selection: CollaborationSelection, messageId: string, instruction: string, trustedSelection = false): Promise<CollaborationTask> {
    this.recover(); const source = findProject(caller.projectId); if (!source) throw new Error("来源项目不存在");
    if (!messageId || messageId.length > 180 || typeof instruction !== "string" || !instruction.trim() || instruction.length > 100_000) throw new Error("协作消息无效");
    if (!selection || !Array.isArray(selection.projects) || selection.projects.length < 1 || selection.projects.length > 8) throw new Error("一次请选择 1–8 个合作 Agent");
    const ids = new Set<string>();
    const members = selection.projects.map(p=>{ const target = findProject(p.projectId); if (!target || target.id===source.id || ids.has(target.id) || !["read","edit"].includes(p.purpose)) throw new Error("协作项目或用途无效"); ids.add(target.id); return { projectId:target.id, projectName:target.name, purpose:p.purpose }; });
    const permission=cooperationDecision(caller);
    if(permission.effect==='deny')throw new Error("此来源已被禁止使用 Agent 合作，请在权限设置中修改");
    if(permission.effect!=='allow'&&!trustedSelection) {
      if(currentSecurityContext()?.background){const request=cooperationRequest(caller,currentSecurityContext()?.taskId);void getSecurityRuntime(source.path).approvals.request({...request,interactive:false},undefined,undefined,false);}
      throw new Error("PERMISSION_REQUIRED: 请在前台允许此来源使用 Agent 合作，再继续任务");
    }
    const id = fingerprint([caller,messageId]).slice(0,32), hash = fingerprint([selection,instruction]);
    const taskFile=this.path(id,this.directoryFor(source.id));
    if (existsSync(taskFile)) { const existing = this.read(id); this.assertCaller(existing,caller); if (existing.fingerprint!==hash) throw new Error("同一消息不能替换协作内容"); return existing; }
    const all = this.list(source.id);
    if (all.filter(t=>!terminal(t.status)).length>=64) throw new Error("正在进行的协作太多，请先处理现有任务");
    // Keep bounded history; active and attention tasks are never silently discarded.
    const removable = all.filter(t=>terminal(t.status)).reverse();
    while (all.length>=256 && removable.length) { const old=removable.shift()!;await this.removeRecord(old);all.splice(all.indexOf(old),1); }
    if (all.length>=256) throw new Error("协作记录已满，请先处理未完成任务");
    const task: CollaborationTask={ id, sourceProjectId:source.id, sourceSessionId:caller.sessionId, source:caller.source, installation:caller.installation, messageId, title:instruction.trim().slice(0,80), instruction, fingerprint:hash, permissionConfirmed:trustedSelection, members, status:"preparing", branches:[], revision:0, updatedAt:Date.now(), createdAt:Date.now() };
    task.background=currentSecurityContext()?.background===true;
    task.permissionTaskId=currentSecurityContext()?.taskId;
    const parent=currentSecurityContext()?.constraints;
    if(parent){const {roots:_roots,cwd:_cwd,extensionStorage:_storage,...limits}=parent;task.executionConstraints=structuredClone(limits);if(parent.readOnly&&members.some(m=>m.purpose==='edit'))throw new Error("父任务只读，不能派发修改资料的协作");}
    this.write(task);
    if(caller.source.kind==='agent')this.preparing.set(task.id,caller);
    return task;
  }
  private check(task: CollaborationTask, branch: Pick<CollaborationBranch,'projectId'|'purpose'>) {
    const source = findProject(task.sourceProjectId), target = findProject(branch.projectId);
    if (!source || !target) throw new Error("协作项目已删除");
    if(task.source.kind!=="agent") {
      const resource=findExtensionResource({cwd:source.path,agentDir,kind:task.source.kind,id:task.source.id});
      if(!resource || resource.error || !task.installation || canonicalPath(resource.path)!==canonicalPath(task.installation))throw new Error("协作来源已停用或替换");
    }
    const member=task.members.find(m=>m.projectId===branch.projectId); if (!member || branch.purpose==="edit" && member.purpose!=="edit") throw new Error("本任务未允许此协作用途");
    const permission=cooperationDecision({projectId:task.sourceProjectId,sessionId:task.sourceSessionId,source:task.source,installation:task.installation},task.permissionTaskId??null);
    if(permission.effect==='deny'||!task.permissionConfirmed&&permission.effect!=='allow')throw new Error("Agent 合作权限已撤销或收紧，请在前台处理");
    return target;
  }
  checkExecution(id:string,branchId:string,projectDir:string) { const task=this.read(id),branch=task.branches.find(b=>b.id===branchId);if(task.status==="cancelled"||!branch||branch.status!=="running"||canonicalPath(this.check(task,branch).path)!==canonicalPath(projectDir))throw new Error("协作已停止或执行身份无效"); }
  async dispatch(id: string, caller: Caller, assignments: Assignment[], signal?: AbortSignal) {
    if(this.deleting.has(id))throw new Error('合作正在删除');
    const controller=new AbortController(),controllers=this.dispatchControllers.get(id)??new Set<AbortController>();controllers.add(controller);this.dispatchControllers.set(id,controllers);
    const combined=signal?AbortSignal.any([signal,controller.signal]):controller.signal;
    const pending=this.runDispatch(id,caller,assignments,combined),set=this.dispatches.get(id)??new Set<Promise<unknown>>();set.add(pending);this.dispatches.set(id,set);
    try{return await pending;}finally{set.delete(pending);if(!set.size)this.dispatches.delete(id);controllers.delete(controller);if(!controllers.size)this.dispatchControllers.delete(id);}
  }
  private async runDispatch(id: string, caller: Caller, assignments: Assignment[], signal?: AbortSignal) {
    let task=this.read(id); this.assertCaller(task,caller);
    if (task.status==="cancelled") throw new Error("协作已停止");
    if (!Array.isArray(assignments) || !assignments.length || assignments.length>8 || task.branches.length+assignments.filter(a=>!task.branches.some(b=>b.key===a.key)).length>24) throw new Error("每批最多 8 个分工，整项协作最多 24 个步骤");
    const keys=new Set<string>();
    for (const a of assignments) {
      if (!/^[\w.-]{1,80}$/.test(a.key) || keys.has(a.key) || typeof a.instruction!=="string" || !a.instruction.trim() || a.instruction.length>24_000 || !task.members.some(m=>m.projectId===a.projectId)) throw new Error("分工内容或目标项目无效"); keys.add(a.key);
      if (a.dependsOn && (!Array.isArray(a.dependsOn) || a.dependsOn.length>8 || a.dependsOn.some(k=>typeof k!=="string" || k===a.key))) throw new Error("分工依赖无效");
      if(a.resources&&(!Array.isArray(a.resources)||a.resources.length>16||a.resources.some(p=>typeof p!=='string'||!p)))throw new Error('每个分工最多交付 16 个共享文件或文件夹');
    }
    const graph=new Map(assignments.map(a=>[a.key,a.dependsOn??[]]));
    const order:string[]=[],visited=new Set<string>();
    const visit=(key:string,path:Set<string>)=>{ if(path.has(key))throw new Error("协作依赖不能形成循环");if(visited.has(key))return; const next=new Set(path).add(key); for(const dependency of graph.get(key)??[]){ if(!graph.has(dependency)&&!task.branches.some(b=>b.key===dependency))throw new Error("依赖的分工不存在"); if(graph.has(dependency))visit(dependency,next); }visited.add(key);order.push(key); };
    for (const key of graph.keys()) visit(key,new Set());
    const resources=new Map<string,string[]>();
    const validatedResources=new Set<string>();
    const source=findProject(caller.projectId)!;
    for(const a of assignments){
      if(task.branches.some(b=>b.key===a.key))continue;
      const member=task.members.find(m=>m.projectId===a.projectId)!;
      this.check(task,{projectId:a.projectId,purpose:member.purpose});
      const originals:string[]=[];
      for(const value of a.resources??[]){
        const path=serverFilePath(source.path,value);
        if(!pathInside(source.path,path)||canonicalPath(source.path)===canonicalPath(path))throw new Error('合作资源必须位于发起项目内部，不能共享项目根目录');
        await enforceExecutionAsync({projectDir:source.path,source:caller.source.kind==='agent'?'pi':caller.source.kind,extensionId:caller.source.kind==='agent'?undefined:caller.source.id,extensionKind:caller.source.kind==='agent'?undefined:caller.source.kind,capability:'file-read',resource:path,operation:'collaboration.deliver',sessionId:caller.sessionId,signal});
        if(member.purpose==='edit')await enforceExecutionAsync({projectDir:source.path,source:caller.source.kind==='agent'?'pi':caller.source.kind,extensionId:caller.source.kind==='agent'?undefined:caller.source.id,extensionKind:caller.source.kind==='agent'?undefined:caller.source.kind,capability:'file-write',resource:path,operation:'collaboration.deliver',sessionId:caller.sessionId,signal});
        const identity=canonicalPath(path);
        if(!validatedResources.has(identity)){
          const stat=statSync(path);
          if(!stat.isFile()&&!stat.isDirectory())throw new Error('合作资源必须是普通文件或文件夹');
          validateCollaborationResource(path,source.path);
          validatedResources.add(identity);
        }
        originals.push(path);
      }
      resources.set(a.key,[...new Set(originals)]);
    }
    // Authorization can wait for a foreground decision. Do not overwrite work
    // accepted by another dispatch while this request was awaiting it.
    task=this.read(id);this.assertCaller(task,caller);if(task.status==='cancelled')throw new Error('协作已停止');
    signal?.throwIfAborted();
    if(task.branches.length+assignments.filter(a=>!task.branches.some(b=>b.key===a.key)).length>24)throw new Error('整项协作最多 24 个步骤');
    const before=structuredClone(task),deliveries:Array<{path:string;participants:SharedParticipant[]}>=[];
    for (const a of order.map(key=>assignments.find(a=>a.key===key)!)) {
      const hash=fingerprint(a), existing=task.branches.find(b=>b.key===a.key);
      if(existing){ if(existing.fingerprint!==hash)throw new Error("同一步骤已接受，不能用重连改写内容；补充工作请使用新的步骤标识"); continue; }
      const previous=a.continueBranchId?task.branches.find(b=>b.id===a.continueBranchId&&b.projectId===a.projectId&&b.status==="completed"):task.branches.filter(b=>b.projectId===a.projectId).at(-1);
      if(a.continueBranchId&&!previous)throw new Error("只能继续本任务中已完成的同项目分工");
      const member=task.members.find(m=>m.projectId===a.projectId)!;
      this.check(task,{projectId:a.projectId,purpose:member.purpose});
      const target=findProject(a.projectId)!;
      for(const path of resources.get(a.key)??[])deliveries.push({path,participants:[{projectId:source.id,projectPath:source.path,access:member.purpose},{projectId:target.id,projectPath:target.path,access:member.purpose}]});
      task.branches.push({id:randomUUID(),key:a.key,projectId:a.projectId,projectName:member.projectName,purpose:member.purpose,sessionId:previous?.sessionId??randomUUID(),instruction:a.instruction,dependsOn:a.dependsOn??[],resources:resources.get(a.key)??[],fingerprint:hash,status:"queued",usage:emptyCollaborationUsage(),updatedAt:Date.now()});
    }
    // Persist accepted work before granting access. A failed validation or store
    // write must never leave permissions for an unaccepted assignment.
    task.status="running";this.write(task);
    try{await workspaceAccess.deliverFiles(task.id,deliveries,source.path);}catch(error){this.write(before);throw error;}
    this.preparing.delete(id);
    const promises=new Map<string,Promise<void>>();
    const run=(key:string):Promise<void>=>{
      const existing=promises.get(key);if(existing)return existing;
      const branch=task.branches.find(b=>b.key===key)!;
      const active=this.active.get(branch.id);if(active)return active.done;
      if(terminal(branch.status)||branch.status==="needs_attention")return Promise.resolve();
      const controller=new AbortController();const aborted=()=>controller.abort(signal?.reason);signal?.addEventListener("abort",aborted,{once:true});if(signal?.aborted)aborted();
      const done=Promise.resolve().then(async()=>{
        let release:(()=>void)|undefined;
        try {
          await abortable(Promise.all(branch.dependsOn.map(dependency=>run(dependency))),controller.signal);
          // One native session per participant. Serialize its follow-ups without
          // inventing data dependencies (which could create graph cycles).
          const prior=task.branches.slice(0,task.branches.findIndex(b=>b.id===branch.id)).filter(b=>b.sessionId===branch.sessionId);
          await abortable(Promise.all(prior.map(b=>run(b.key))),controller.signal);
          let fresh=this.read(id), work=fresh.branches.find(b=>b.id===branch.id)!;
          if(fresh.status==="cancelled"||controller.signal.aborted){work.status="cancelled";this.write(fresh);return;}
          if(work.dependsOn.some(k=>fresh.branches.find(b=>b.key===k)?.status!=="completed"))throw new Error("前置分工未完成，请先处理依赖");
          const target=this.check(fresh,work);
          release=await agentWorkLimits.acquire(target.path,controller.signal);
          fresh=this.read(id);work=fresh.branches.find(b=>b.id===branch.id)!;this.check(fresh,work);
          controller.signal.throwIfAborted(); if(fresh.status==="cancelled")throw new Error("协作已停止");
          if(fresh.branches.reduce((sum,b)=>sum+b.usage.input+b.usage.cacheRead+b.usage.cacheWrite+b.usage.output,0)>500_000)throw new Error("协作累计用量已到上限，请查看结果后决定后续工作");
          work.status="running";this.write(fresh);
          const dependencies=work.dependsOn.map(k=>{const b=fresh.branches.find(b=>b.key===k)!;return `[${b.projectName}/${b.key}]\n${b.result??""}`;}).join("\n\n");
          for(const path of work.resources??[]){const access=workspaceAccess.sharedAccess(target.path,path);if(!access||work.purpose==='edit'&&access!=='write')throw new Error('交付的共享原件权限已撤销，请保留结果并处理共享设置');}
          const shared=workspaceAccess.list(target.path).map(r=>({name:r.name,path:r.path,type:r.type,access:workspaceAccess.sharedAccess(target.path,r.path)})).filter(r=>r.access);
          const prompt=`${work.instruction}${dependencies?`\n\n[已完成的前置结果]\n${limitResult(dependencies,4000)}`:""}\n\n[共享资源位置]\n当前项目：${target.path}\n本次共同原件（绝对路径）：${JSON.stringify(work.resources??[])}\n${shared.length?`已加入共享：${JSON.stringify(shared).slice(0,8000)}\n`:""}各 Agent 的相对路径属于各自项目，同名不代表同一原件。共同文件和文件夹必须使用已获准的绝对路径；找不到或无权访问时报告阻碍，不要在本地新建同名替代品。\n\n[协作要求]\n只完成分工，按主任务要求交付正文或结果，不要附加无关报告。不要广播日志或转派。${work.purpose==="read"?"本次只读，不能修改资料或执行任意代码。":"共同原件先读最新完整内容，再保留其他人的内容提交，携带 expectedVersion；冲突时重读合并，不得用摘要覆盖正文。"}`;
          const result=await this.execute(fresh,work,prompt,controller.signal,usage=>{ const current=this.read(id), b=current.branches.find(b=>b.id===work.id)!;b.usage=usage;this.write(current); });
          const current=this.read(id), b=current.branches.find(b=>b.id===work.id)!;
          const directory=this.taskDirectory(current);mkdirSync(directory,{recursive:true});
          const artifact=Buffer.from(result), clipped=artifact.length>maxArtifactBytes?Buffer.from(artifact.subarray(0,maxArtifactBytes).toString('utf8').replace(/\uFFFD$/,"" )+"\n[产物超过 1 MiB，已截断]"):artifact;
          await this.reserveStorage(directory,clipped.length,current.id);
          writeFileSync(join(directory,b.id+".txt"),clipped,{mode:0o600});
          b.result=limitResult(result,Math.floor(6000/assignments.length));b.status=controller.signal.aborted?"cancelled":"completed";b.updatedAt=Date.now();this.write(current);
        } catch(error) {const current=this.read(id),b=current.branches.find(b=>b.id===branch.id)!;b.status=controller.signal.aborted?"cancelled":"needs_attention";b.error=error instanceof Error?error.message:String(error);this.write(current);}
        finally {release?.();signal?.removeEventListener("abort",aborted);this.active.delete(branch.id);}
      });
      this.active.set(branch.id,{controller,done});promises.set(key,done);return done;
    };
    await Promise.all(assignments.map(a=>run(a.key)));
    task=this.read(id);if(task.status!=="cancelled")task.status=task.branches.some(b=>b.status==="needs_attention"||b.status==="failed")?"needs_attention":task.branches.every(b=>terminal(b.status))?"completed":"running";this.write(task);
    return {taskId:task.id,status:task.status,results:assignments.map(a=>{const b=task.branches.find(b=>b.key===a.key)!;return {branchId:b.id,project:b.projectName,status:b.status,result:b.result,error:b.error,artifact:b.id,usage:b.usage};})};
  }
  cancel(id:string,branchId?:string) {
    const task=this.read(id);if(!branchId){task.status="cancelled";this.preparing.delete(id);}
    if(!branchId)for(const controller of this.dispatchControllers.get(id)??[])controller.abort(new Error('用户停止合作'));
    for(const branch of task.branches.filter(b=>!branchId||b.id===branchId))if(!terminal(branch.status)){this.active.get(branch.id)?.controller.abort(new Error("用户停止协作"));if(!this.active.has(branch.id))branch.status="cancelled";}
    this.write(task);return task;
  }
  async remove(id:string,archive:(sessionId:string,taskId:string,projectId:string)=>Promise<void>) {
    if(this.deleting.has(id))throw new Error('合作正在删除');
    this.deleting.add(id);
    try{
      this.cancel(id);
      await Promise.allSettled([...(this.dispatches.get(id)??[])]);
      const task=this.read(id);
      for(const branch of task.branches)await archive(branch.sessionId,task.id,branch.projectId);
      await this.removeRecord(task);this.preparing.delete(id);
    }finally{this.deleting.delete(id);}
  }
  artifact(id:string,branchId:string,offset=0) { const task=this.read(id),directory=this.taskDirectory(task);const branch=task.branches.find(b=>b.id===branchId);if(!branch||!existsSync(join(directory,branch.id+".txt")))throw new Error("产物尚未就绪");if(!Number.isSafeInteger(offset)||offset<0)throw new Error("产物位置无效");const full=readFileSync(join(directory,branch.id+".txt"),"utf8");const text=clipResult(full.slice(offset),2000);return{text,nextOffset:offset+text.length,complete:offset+text.length>=full.length}; }
  summary(id:string,offset=0){if(!Number.isSafeInteger(offset)||offset<0)throw new Error("分工位置无效");const task=this.read(id);return{id:task.id,status:task.status,members:task.members,branches:task.branches.slice(offset,offset+4).map(b=>({id:b.id,key:b.key,projectId:b.projectId,status:b.status,result:b.result?limitResult(b.result,1300):undefined,error:b.error?.slice(0,1000),usage:b.usage})),nextOffset:offset+4<task.branches.length?offset+4:undefined};}
}
function validateCollaborationResource(root: string, projectRoot: string) {
  const rootInfo = lstatSync(root);
  if (rootInfo.isSymbolicLink() || !rootInfo.isFile() && !rootInfo.isDirectory() || rootInfo.isFile() && rootInfo.nlink !== 1)
    throw new Error("合作资源不能是链接、硬链接或特殊文件");
  if (relative(projectRoot, root).split(/[\\/]/).some(segment => [".pi", ".git"].includes(segment.toLowerCase())))
    throw new Error("不能交付项目状态或 Git 内部目录");
  if (!rootInfo.isDirectory()) return;
  let count = 0;
  const pending = [root];
  while (pending.length) {
    const directory = pending.pop()!;
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (++count > 50_000) throw new Error("合作文件夹超过 50,000 个项目，请分批交付更小的文件夹");
      if ([".pi", ".git"].includes(entry.name.toLowerCase())) throw new Error("合作文件夹不能包含项目状态或 Git 内部目录");
      const path = join(directory, entry.name), info = lstatSync(path);
      if (info.isSymbolicLink() || !info.isFile() && !info.isDirectory() || info.isFile() && info.nlink !== 1)
        throw new Error("合作文件夹不能包含链接、硬链接或特殊文件");
      if (info.dev !== rootInfo.dev) throw new Error("合作文件夹不能跨入其他挂载卷");
      if (info.isDirectory()) pending.push(path);
    }
  }
}
function clipResult(text:string,budget:number) {if(estimateTextTokens(text)<=budget)return text;let low=0,high=text.length;while(low<high){const middle=Math.ceil((low+high)/2);if(estimateTextTokens(text.slice(0,middle))<=budget)low=middle;else high=middle-1;}if(low>0 && /[\uD800-\uDBFF]/.test(text[low-1]!))low--;return text.slice(0,low);}
function limitResult(text:string,budget:number) {const clipped=clipResult(text,Math.max(0,budget-40));return clipped.length===text.length?text:clipped+"\n[其余内容保存在本任务产物，按需读取]";}
async function abortable<T>(promise:Promise<T>,signal:AbortSignal):Promise<T>{signal.throwIfAborted();let abort:(()=>void)|undefined;try{return await Promise.race([promise,new Promise<never>((_,reject)=>{abort=()=>reject(signal.reason);signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();})]);}finally{if(abort)signal.removeEventListener('abort',abort);}}

async function executePiBranch(task:CollaborationTask,branch:CollaborationBranch,prompt:string,signal:AbortSignal,onUsage:(usage:CollaborationUsage)=>void):Promise<string> {
  const project=findProject(branch.projectId);if(!project)throw new Error("目标项目不存在");
  const {startRpcSession}=await import("./rpc-manager.ts"),{resolveSessionPath}=await import("./session-reader.ts");
  const file=await resolveSessionPath(branch.sessionId,project.path);
  const started=await startRpcSession(branch.sessionId,file??"",project.path,undefined,{newSessionId:branch.sessionId});
  const session=started.session;let unsubscribe:(()=>void)|undefined;const usage=emptyCollaborationUsage();
  const abort=()=>{void session.inner.abort();};signal.addEventListener("abort",abort,{once:true});
  try {
    signal.throwIfAborted();if(session.inner.isStreaming||session.inner.isCompacting)throw new Error("协作会话正在执行");
    const tools=session.inner.getActiveToolNames().filter(name=>name!=="collaborate");
    // Cross-project work uses narrow host interfaces. Arbitrary code and unknown
    // MCP tools could bypass the read-only or version-checked original contract.
    const permitted=["read","workspace_read",...(branch.purpose==='edit'?["workspace_commit","workspace_create_folder"]:[])];
    session.inner.setActiveToolsByName(tools.filter(name=>permitted.includes(name)));
    if(!file){session.inner.sessionManager.appendSessionInfo(`${branch.projectName} · 协作：${task.title.slice(0,50)}`);session.inner.sessionManager.appendCustomEntry("pinory.collaboration",{taskId:task.id,branchId:branch.id,sourceProjectId:task.sourceProjectId});}
    const first=session.inner.messages.length;
    unsubscribe=session.inner.subscribe(event=>{if(event.type!=="message_end"||event.message.role!=="assistant")return;const u=event.message.usage;usage.input+=u.input;usage.output+=u.output;usage.cacheRead+=u.cacheRead;usage.cacheWrite+=u.cacheWrite;usage.cost+=u.cost.total;usage.requests++;onUsage({...usage});if(usage.requests>=16||usage.input+usage.output+usage.cacheRead+usage.cacheWrite>=150_000)abort();});
    const {withSecurityContext}=await import("./security/context.ts");
    await withSecurityContext({projectDir:project.path,sessionId:branch.sessionId,taskId:task.id,background:true,signal,collaborationTaskId:task.id,collaborationBranchId:branch.id,agentToolNames:session.inner.getActiveToolNames(),chain:[{kind:"project",id:project.path},{kind:"session",id:branch.sessionId}],constraints:{...task.executionConstraints,readOnly:task.executionConstraints?.readOnly||branch.purpose==="read"}},()=>session.inner.prompt(prompt,{source:"extension",expandPromptTemplates:false}));
    signal.throwIfAborted();const result=session.inner.messages.slice(first).filter(m=>m.role==="assistant").at(-1);
    if(!result||result.stopReason==="error"||result.stopReason==="aborted")throw new Error(result?.errorMessage??"协作未完成，请查看目标工作记录");
    return result.content.filter(c=>c.type==="text").map(c=>c.text).join("");
  } finally {unsubscribe?.();signal.removeEventListener("abort",abort);await session.destroy();}
}
export const collaborationManager=new CollaborationManager(projectId => {
  const project=findProject(projectId);
  if(!project)throw new Error("协作所属项目不存在");
  return projectCollaborationDir(project.path);
});
installCollaborationGuard(context=>collaborationManager.checkExecution(context.collaborationTaskId!,context.collaborationBranchId!,context.projectDir));
