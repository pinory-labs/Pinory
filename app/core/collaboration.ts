import { createHash, randomUUID } from "node:crypto";
import { deferredTarget } from "./agent-tool-policy.ts";
import { agentDir } from "./paths.ts";
import { findExtensionResource } from "./extension-index.ts";
import { currentSecurityContext, withSecurityContext } from "./security/context.ts";
import { findProject } from "./project-store.ts";
import { agentWorkLimits } from "./agent-work-limits.ts";
import { emptyCollaborationUsage, type CollaborationTask, type CollaborationBranch, type CollaborationSelection, type CollaborationUsage } from "../shared/collaboration.ts";
import type { WorkspaceSource } from "../shared/workspace-access.ts";
import { sourceKey } from "../shared/workspace-access.ts";
import { estimateTextTokens } from "@earendil-works/pi-ai/utils/estimate";
import { installCollaborationGuard } from "./collaboration-context.ts";
import { canonicalPath } from "./security/resources.ts";
import { createProjectPrincipal } from "./security/project-principal.ts";
import { getSecurityRuntime } from "./security/runtime.ts";
import { evaluateCapabilityRequest } from "./security/policy.ts";
import type { CapabilityRequest } from "./security/types.ts";
import type { CollaborationAssignment, CollaborationDispatch, CollaborationResult } from "../../resources/extension-runtime/collaboration-contract.ts";
import { workspaceAccess } from "./workspace-access.ts";
import { enforceExecutionAsync } from "./execution-policy.ts";
import { currentProjectAgent } from "./agent-context.ts";
import { defaultProjectAgentId, inProjectAgent, listProjectAgents, resolveProjectAgent } from "./project-agents.ts";
import { agentStateAt, projectAgentState, writeAgentTask, indexAgentSession } from "./agent-state.ts";

type Caller = { projectId: string; agentId?: string; sessionId: string; source: WorkspaceSource; installation?: string };
function cooperationRequest(caller:Caller,taskId?:string):CapabilityRequest {
  const project=findProject(caller.projectId);if(!project)throw new Error("来源 Agent 不存在");
  const owner=caller.source.kind==='agent'?{kind:'runtime' as const,id:'pinory-runtime'}:{kind:caller.source.kind,id:caller.source.id};
  return {capability:'agent.collaborate',operation:'agent.cooperate',approvalRequired:true,
    principal:createProjectPrincipal(project.path,{sessionId:caller.sessionId,taskId,chain:[owner]}),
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

function clipResult(text:string,budget:number) {if(estimateTextTokens(text)<=budget)return text;let low=0,high=text.length;while(low<high){const middle=Math.ceil((low+high)/2);if(estimateTextTokens(text.slice(0,middle))<=budget)low=middle;else high=middle-1;}if(low>0 && /[\uD800-\uDBFF]/.test(text[low-1]!))low--;return text.slice(0,low);}
function limitResult(text:string,budget:number) {const clipped=clipResult(text,Math.max(0,budget-40));return clipped.length===text.length?text:clipped+"\n[其余内容保存在本任务产物，按需读取]";}
async function abortable<T>(promise:Promise<T>,signal:AbortSignal):Promise<T>{signal.throwIfAborted();let abort:(()=>void)|undefined;try{return await Promise.race([promise,new Promise<never>((_,reject)=>{abort=()=>reject(signal.reason);signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();})]);}finally{if(abort)signal.removeEventListener('abort',abort);}}


type Executor = (task: CollaborationTask, branch: CollaborationBranch, prompt: string, signal: AbortSignal, usage: (value: CollaborationUsage) => void) => Promise<string>;
const fingerprint = (value: unknown) => createHash("sha256").update(JSON.stringify(value, (_key, item) => item && typeof item === "object" && !Array.isArray(item) ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item)).digest("hex");
const terminal = (status: string) => ["completed", "failed", "cancelled"].includes(status);
const maxStoredBytes = 128 * 1024 * 1024;

/** One project DB per request; no global project discovery or per-Agent service. */
export class CollaborationManager {
  private readonly directoryFor?: string | ((projectId: string) => string);
  private readonly execute: Executor;
  private readonly recovered = new WeakSet<object>();
  private readonly owners = new Map<string, string>();
  private readonly active = new Map<string, { controller: AbortController; done: Promise<void> }>();
  private readonly dispatches = new Map<string, Set<Promise<unknown>>>();
  private readonly dispatchControllers = new Map<string, Set<AbortController>>();
  private readonly deleting = new Set<string>();
  private readonly retirements = new Map<string, Promise<void>>();
  private readonly deletingSessions = new Set<string>();
  private readonly sessionGenerations = new Map<string, number>();
  constructor(directory?: string | ((projectId: string) => string), execute: Executor = executePiBranch) { this.directoryFor = directory; this.execute = execute; }
  private project(id?: string) {
    const projectId = id ?? currentProjectAgent()?.projectId;
    if (!projectId) throw new Error("协作请求缺少所属项目");
    const project = findProject(projectId); if (!project) throw new Error("协作所属项目不存在");
    return project;
  }
  private db(projectId?: string) {
    const project = this.project(projectId);
    const db = this.directoryFor ? agentStateAt(typeof this.directoryFor === "string" ? this.directoryFor : this.directoryFor(project.id)) : projectAgentState(project.path);
    if (!this.recovered.has(db)) {
      this.recovered.add(db);
      // A live in-process branch is not interrupted merely because its idle DB handle reopened.
      for (const row of db.prepare("SELECT payload FROM tasks WHERE status IN ('preparing','running')").all()) {
        const task = JSON.parse(String(row.payload)) as CollaborationTask; let changed = false;
        for (const branch of task.branches) if (["running", "queued"].includes(branch.status) && !this.active.has(branch.id)) { branch.status = "needs_attention"; branch.error = "宿主重启中断了工作，请核对后继续；未自动重放操作。"; changed = true; }
        if (changed) { task.status = "needs_attention"; task.revision++; task.updatedAt = Date.now(); writeAgentTask(db, task); }
      }
    }
    return db;
  }
  private owner(id: string, projectId?: string): string { return this.project(projectId ?? currentProjectAgent()?.projectId ?? this.owners.get(id)).id; }
  private remember(id: string, project: string) { this.owners.delete(id); this.owners.set(id, project); while (this.owners.size > 2048) this.owners.delete(this.owners.keys().next().value!); }
  private write(task: CollaborationTask) { task.revision++; task.updatedAt = Date.now(); writeAgentTask(this.db(task.sourceProjectId), task); this.remember(task.id, task.sourceProjectId); }
  read(id: string, projectId?: string): CollaborationTask {
    if (!id) throw new Error("缺少 taskId；请先使用 dispatch 的 assignments 派发任务，再使用返回的 taskId");
    if (!/^[a-f0-9-]{32,36}$/.test(id)) throw new Error("taskId 无效，请使用工具返回的 taskId");
    const task = this.find(id, this.owner(id, projectId));
    if (!task) throw new Error("找不到这项协作");
    return task;
  }
  /** A retained transcript may refer to work already retired at capacity. */
  find(id: string, projectId: string): CollaborationTask | undefined {
    const row = this.db(projectId).prepare("SELECT payload FROM tasks WHERE id=?").get(id);
    if (!row) return;
    const task = JSON.parse(String(row.payload)) as CollaborationTask;
    if (task.sourceProjectId !== projectId) throw new Error("协作不属于当前项目");
    this.remember(id, projectId); return task;
  }
  list(projectId?: string, options: { agentId?: string; sessionId?: string; before?: number; limit?: number } = {}): CollaborationTask[] {
    const project = this.project(projectId), limit = Math.min(256, Math.max(1, options.limit ?? 64));
    const rows = options.sessionId ? this.db(project.id).prepare("SELECT payload FROM tasks WHERE agent_id=? AND json_extract(payload,'$.sourceSessionId')=? AND updated_at<? ORDER BY updated_at DESC,id LIMIT ?").all(options.agentId ?? defaultProjectAgentId(project.path), options.sessionId, options.before ?? Number.MAX_SAFE_INTEGER, limit)
      : options.agentId ? this.db(project.id).prepare("SELECT payload FROM tasks WHERE agent_id=? AND updated_at<? ORDER BY updated_at DESC,id LIMIT ?").all(options.agentId, options.before ?? Number.MAX_SAFE_INTEGER, limit)
      : this.db(project.id).prepare("SELECT payload FROM tasks WHERE updated_at<? ORDER BY updated_at DESC,id LIMIT ?").all(options.before ?? Number.MAX_SAFE_INTEGER, limit);
    return rows.map(row => JSON.parse(String(row.payload)) as CollaborationTask);
  }
  assertCaller(task: CollaborationTask, caller: Caller) {
    const project = this.project(caller.projectId), agentId = resolveProjectAgent(project.path, caller.agentId ?? defaultProjectAgentId(project.path)).agentId;
    if (task.sourceProjectId !== caller.projectId || task.sourceAgentId !== agentId || task.sourceSessionId !== caller.sessionId || sourceKey(task.source) !== sourceKey(caller.source) || task.installation !== caller.installation) throw new Error("不能操作其他来源的协作任务");
  }
  private members(caller: Caller, selection: CollaborationSelection) {
    const project = this.project(caller.projectId);
    resolveProjectAgent(project.path, caller.agentId ?? defaultProjectAgentId(project.path));
    if (!selection || Object.keys(selection).some(key => key !== "agents") || !Array.isArray(selection.agents) || !selection.agents.length || selection.agents.length > 8) throw new Error("一次请选择 1–8 位同项目合作 Agent");
    const agents = listProjectAgents(project.path), ids = new Set<string>();
    return selection.agents.map(item => {
      const agent = agents.find(agent => agent.id === item.agentId);
      if (!agent || ids.has(agent.id)) throw new Error("合作 Agent 无效");
      ids.add(agent.id); return { agentId: agent.id, agentName: agent.name };
    });
  }
  async create(caller: Caller, selection: CollaborationSelection, messageId: string, instruction: string): Promise<CollaborationTask> {
    const sessionKey = JSON.stringify([caller.projectId, caller.agentId ?? defaultProjectAgentId(this.project(caller.projectId).path), caller.sessionId]);
    if (this.deletingSessions.has(sessionKey)) throw new Error("来源会话正在删除，不能创建分工");
    const sessionGeneration = this.sessionGenerations.get(sessionKey);
    if (currentSecurityContext()?.collaborationTaskId) throw new Error("合作分工不能嵌套派发任务");
    const project = this.project(caller.projectId), members = this.members(caller, selection);
    if (!messageId || messageId.length > 180 || typeof instruction !== "string" || !instruction.trim() || instruction.length > 100_000) throw new Error("协作消息无效");
    const permission = cooperationDecision(caller);
    if (permission.effect === "deny") throw new Error("Agent 合作权限已撤销");
    if (permission.effect !== "allow") throw new Error("PERMISSION_REQUIRED: 请在前台允许此来源使用 Agent 合作");
    const parent = currentSecurityContext(), limits = parent?.constraints;
    const agentId = resolveProjectAgent(project.path, caller.agentId ?? defaultProjectAgentId(project.path)).agentId;
    const id = fingerprint([caller.projectId, agentId, caller.source, caller.sessionId, caller.installation, messageId]).slice(0, 32), hash = fingerprint([selection, instruction]);
    const row = this.db(project.id).prepare("SELECT payload FROM tasks WHERE id=?").get(id);
    if (row) { const task = this.read(id, project.id); this.assertCaller(task, caller); if (task.fingerprint !== hash) throw new Error("同一消息不能替换协作内容"); return task; }
    const db = this.db(project.id);
    if (Number(db.prepare("SELECT count(*) n FROM tasks WHERE status NOT IN ('completed','cancelled')").get()!.n) >= 64) throw new Error("正在进行的协作太多");
    if (Number(db.prepare("SELECT count(*) n FROM tasks").get()!.n) >= 256) {
      await this.makeRoom(project.id);
      if (this.sessionGenerations.get(sessionKey) !== sessionGeneration) throw new Error("来源会话已被删除，不能创建分工");
      // Re-enter the synchronous reservation after the await: another request
      // may have used the free slot, or accepted this same idempotency key.
      return this.create(caller, selection, messageId, instruction);
    }
    const task: CollaborationTask = { id, sourceProjectId: project.id, sourceAgentId: agentId, sourceSessionId: caller.sessionId, source: caller.source, installation: caller.installation,
      messageId, title: instruction.trim().slice(0, 80), instruction, fingerprint: hash, members, branches: [], status: "preparing", revision: 0, updatedAt: Date.now(), createdAt: Date.now(), background: parent?.background, permissionTaskId: parent?.taskId };
    if (parent?.chain) task.sourceChain = structuredClone(parent.chain);
    if (limits) {
      const { roots, globalAccess, projectConfig, unrestrictedLocalAgent, cwd: _cwd, extensionStorage: _storage, ...constraints } = limits;
      task.executionConstraints = structuredClone(constraints);
      task.fileConstraints = structuredClone({ roots, globalAccess, projectConfig, unrestrictedLocalAgent });
    }
    this.write(task); return task;
  }
  finishPreparing(id: string, failed = false) { const task = this.read(id); if (task.status === "preparing" && !task.branches.length) { task.status = failed ? "needs_attention" : "completed"; this.write(task); } }
  finishSessionPreparing(projectDir: string, sessionId: string, failed = false) {
    const projectId = resolveProjectAgent(projectDir).projectId;
    const agentId = resolveProjectAgent(projectDir).agentId;
    for (const task of this.list(projectId, { agentId, limit: 256 })) if (task.sourceSessionId === sessionId && task.source.kind === "agent" && task.status === "preparing") this.finishPreparing(task.id, failed);
  }
  private check(task: CollaborationTask, branch: Pick<CollaborationBranch, "agentId">) {
    const project = this.project(task.sourceProjectId); resolveProjectAgent(project.path, branch.agentId);
    if (task.source.kind !== "agent") { const resource = findExtensionResource({ cwd: project.path, agentDir, kind: task.source.kind, id: task.source.id }); if (!resource || resource.error || !task.installation || canonicalPath(resource.path) !== canonicalPath(task.installation)) throw new Error("协作来源已停用或替换"); }
    const member = task.members.find(member => member.agentId === branch.agentId);
    if (!member) throw new Error("目标 Agent 未加入当前任务");
    const permission = cooperationDecision({ projectId: project.id, agentId: task.sourceAgentId, sessionId: task.sourceSessionId, source: task.source, installation: task.installation }, task.permissionTaskId ?? null);
    if (permission.effect !== "allow") throw new Error("Agent 合作权限已撤销");
    return project;
  }
  checkExecution(id: string, branchId: string, projectDir: string) {
    const project = resolveProjectAgent(projectDir), task = this.read(id, project.projectId), branch = task.branches.find(branch => branch.id === branchId);
    if (task.status === "cancelled" || !branch || branch.status !== "running" || branch.agentId !== project.agentId) throw new Error("协作已停止或执行身份无效"); this.check(task, branch);
  }
  async dispatch(id: string, caller: Caller, assignments: CollaborationAssignment[], signal?: AbortSignal): Promise<CollaborationDispatch> {
    if (this.deleting.has(id)) throw new Error("合作正在删除");
    signal?.throwIfAborted();
    const controller = new AbortController(), controllers = this.dispatchControllers.get(id) ?? new Set<AbortController>(); controllers.add(controller); this.dispatchControllers.set(id, controllers);
    // The request can cancel acceptance; accepted work belongs to the task,
    // rather than the short-lived tool/HTTP request that submitted it.
    const abort = () => controller.abort(signal?.reason);
    signal?.addEventListener("abort", abort, { once: true });
    let accept!: (value: CollaborationDispatch) => void, reject!: (error: unknown) => void;
    const accepted = new Promise<CollaborationDispatch>((resolve, fail) => { accept = resolve; reject = fail; });
    const pendingSet = this.dispatches.get(id) ?? new Set<Promise<unknown>>();
    const pending = agentWorkLimits.detached(() => this.runDispatch(id, caller, assignments, controller.signal, value => {
      signal?.removeEventListener("abort", abort); accept(value);
    })).catch(reject).finally(() => {
      signal?.removeEventListener("abort", abort);
      pendingSet.delete(pending); if (!pendingSet.size) this.dispatches.delete(id);
      controllers.delete(controller); if (!controllers.size) this.dispatchControllers.delete(id);
    });
    pendingSet.add(pending); this.dispatches.set(id, pendingSet);
    return accepted;
  }
  private async runDispatch(id: string, caller: Caller, assignments: CollaborationAssignment[], signal: AbortSignal, accept: (value: CollaborationDispatch) => void) {
    let task = this.read(id, caller.projectId); this.assertCaller(task, caller);
    if (task.status === "cancelled") throw new Error("协作已停止");
    if (!Array.isArray(assignments) || !assignments.length || assignments.length > 8 || task.branches.length + assignments.filter(a => !task.branches.some(b => b.key === a.key)).length > 24) throw new Error("每批最多 8 个分工，整项协作最多 24 个步骤");
    const keys = new Set<string>(), project = this.project(caller.projectId);
    for (const a of assignments) {
      if (!/^[\w.-]{1,80}$/.test(a.key) || keys.has(a.key) || typeof a.instruction !== "string" || !a.instruction.trim() || a.instruction.length > 24000 || !task.members.some(member => member.agentId === a.agentId) || "projectId" in a) throw new Error("分工内容或目标 Agent 无效"); keys.add(a.key);
      if (a.dependsOn && (!Array.isArray(a.dependsOn) || a.dependsOn.length > 8 || a.dependsOn.some(key => typeof key !== "string" || key === a.key))) throw new Error("分工依赖无效");
      if (a.resources && (!Array.isArray(a.resources) || a.resources.length > 16 || a.resources.some(path => typeof path !== "string" || !path))) throw new Error("每个分工最多引用 16 个文件位置");
      // References locate work. No recursive folder scan, no temporary sharing grants.
      for (const reference of a.resources ?? []) { const path = workspaceAccess.resolveFileReference(project.path, reference); await enforceExecutionAsync({ projectDir: project.path, source: caller.source.kind === "agent" ? "pi" : caller.source.kind, extensionId: caller.source.kind === "agent" ? undefined : caller.source.id, extensionKind: caller.source.kind === "agent" ? undefined : caller.source.kind, capability: "file-read", resource: path, operation: "collaboration.reference", sessionId: caller.sessionId, signal }); }
    }
    const graph = new Map(assignments.map(a => [a.key, a.dependsOn ?? []])), order: string[] = [], visited = new Set<string>();
    const visit = (key: string, ancestors: Set<string>) => { if (ancestors.has(key)) throw new Error("协作依赖不能形成循环"); if (visited.has(key)) return; const next = new Set(ancestors).add(key); for (const dependency of graph.get(key) ?? []) { if (!graph.has(dependency) && !task.branches.some(b => b.key === dependency)) throw new Error("依赖的分工不存在"); if (graph.has(dependency)) visit(dependency, next); } visited.add(key); order.push(key); };
    for (const key of graph.keys()) visit(key, new Set());
    task = this.read(id, caller.projectId); if (task.status === "cancelled" || this.deleting.has(id)) throw new Error("协作已停止"); signal.throwIfAborted();
    if (task.branches.length + assignments.filter(a => !task.branches.some(b => b.key === a.key)).length > 24) throw new Error("整项协作最多 24 个步骤");
    for (const key of order) {
      const assignment = assignments.find(a => a.key === key)!, existing = task.branches.find(b => b.key === key), hash = fingerprint(assignment);
      if (existing) { if (existing.fingerprint !== hash) throw new Error("已接受的分工不能改写，请使用新步骤标识"); continue; }
      const member = task.members.find(member => member.agentId === assignment.agentId)!; this.check(task, member);
      const previous = assignment.continueBranchId ? task.branches.find(b => b.id === assignment.continueBranchId && b.agentId === member.agentId && b.status === "completed") : task.branches.filter(b => b.agentId === member.agentId).at(-1);
      if (assignment.continueBranchId && !previous) throw new Error("只能继续本任务中已完成的同 Agent 分工");
      const sessionId = previous?.sessionId ?? randomUUID(); indexAgentSession(project.path, member.agentId, sessionId, "collaboration", id);
      task.branches.push({ id: randomUUID(), key, agentId: member.agentId, agentName: member.agentName, sessionId, instruction: assignment.instruction, dependsOn: assignment.dependsOn ?? [], resources: assignment.resources ?? [], fingerprint: hash, status: "queued", usage: emptyCollaborationUsage(), updatedAt: Date.now() });
    }
    task.status = task.branches.some(b => ["queued", "running"].includes(b.status)) ? "running" : task.status; this.write(task);
    const promises = new Map<string, Promise<void>>();
    const run = (key: string, ancestors = new Set<string>()): Promise<void> => {
      if (ancestors.has(key)) return Promise.reject(new Error("分工续接顺序与依赖冲突"));
      const existing = promises.get(key); if (existing) return existing;
      const branch = task.branches.find(b => b.key === key)!;
      if (this.active.has(branch.id)) return this.active.get(branch.id)!.done;
      if (terminal(branch.status) || branch.status === "needs_attention") return Promise.resolve();
      const controller = new AbortController(), combined = AbortSignal.any([signal, controller.signal]);
      const done = Promise.resolve().then(async () => {
        let release: (() => void) | undefined;
        try {
          const next = new Set(ancestors).add(key);
          const prior = task.branches.slice(0, task.branches.indexOf(branch)).filter(b => b.sessionId === branch.sessionId).map(b => b.key);
          await abortable(Promise.all([...new Set([...branch.dependsOn, ...prior])].map(dependency => run(dependency, next))), combined);
          let fresh = this.read(id, caller.projectId), work = fresh.branches.find(b => b.id === branch.id)!;
          if (fresh.status === "cancelled") throw new Error("协作已停止");
          if (work.dependsOn.some(key => fresh.branches.find(b => b.key === key)?.status !== "completed")) throw new Error("前置分工未完成");
          this.check(fresh, work); release = await agentWorkLimits.acquire(project.path, combined); combined.throwIfAborted();
          fresh = this.read(id, caller.projectId); work = fresh.branches.find(b => b.id === branch.id)!; this.check(fresh, work);
          work.status = "running"; this.write(fresh);
          const dependencies = work.dependsOn.map(key => { const b = fresh.branches.find(b => b.key === key)!; return `[${b.agentName}/${b.key}]\n${b.result ?? ""}`; }).join("\n\n");
          const prompt = `${work.instruction}${dependencies ? `\n\n[前置结果]\n${limitResult(dependencies,4000)}` : ""}\n\n[项目内合作]\n所有参与 Agent 共用当前项目，工作目录为项目根。相关文件位置：${JSON.stringify(work.resources ?? [])}。这些是位置引用，无需复制文件或另建共享目录。只完成当前分工，不嵌套派发。修改共同原件前读取最新内容；workspace_commit 应携带 expectedVersion。原生文件写入仍须自行协调并发。`;
          const result = await inProjectAgent(project.path, work.agentId, () => this.execute(fresh, work, prompt, combined, usage => { const current = this.read(id, caller.projectId); current.branches.find(b => b.id === branch.id)!.usage = usage; this.write(current); }));
          const current = this.read(id, caller.projectId), saved = current.branches.find(b => b.id === branch.id)!;
          const artifact = Buffer.from(result).subarray(0, 1024 * 1024).toString("utf8").replace(/\uFFFD$/, ""), db = this.db(project.id);
          if (Number(db.prepare("SELECT coalesce(sum(length(CAST(text AS BLOB))),0) n FROM artifacts").get()!.n) + Buffer.byteLength(artifact) > maxStoredBytes) throw new Error("协作产物已占满 128 MiB，请清理已完成任务");
          db.prepare("INSERT OR REPLACE INTO artifacts VALUES (?,?,?)").run(id, branch.id, artifact);
          saved.result = limitResult(result, Math.floor(6000 / assignments.length)); saved.status = combined.aborted ? "cancelled" : "completed"; saved.updatedAt = Date.now(); this.write(current);
        } catch (error) { const current = this.read(id, caller.projectId), saved = current.branches.find(b => b.id === branch.id)!; saved.status = combined.aborted ? "cancelled" : "needs_attention"; saved.error = error instanceof Error ? error.message : String(error); this.write(current); }
        finally { release?.(); this.active.delete(branch.id); }
      });
      this.active.set(branch.id, { controller, done }); promises.set(key, done); return done;
    };
    const work = assignments.map(a => run(a.key));
    accept({ taskId: id, status: task.status, branches: assignments.map(a => { const b = task.branches.find(b => b.key === a.key)!; return { branchId: b.id, key: b.key, agentId: b.agentId, status: b.status }; }) });
    await Promise.all(work);
    task = this.read(id, caller.projectId); if (task.status !== "cancelled") task.status = task.branches.some(b => ["needs_attention", "failed"].includes(b.status)) ? "needs_attention" : task.branches.every(b => terminal(b.status)) ? "completed" : "running"; this.write(task);
    return { taskId: id, status: task.status, results: assignments.map(a => { const b = task.branches.find(b => b.key === a.key)!; return { branchId: b.id, agentId: b.agentId, agent: b.agentName, status: b.status, result: b.result, error: b.error, artifact: b.id, usage: b.usage }; }) };
  }
  /** Wait on existing executors, without polling or occupying a model slot. */
  async wait(id: string, caller: Caller, branchIds?: string[], signal?: AbortSignal, resultBudget = 6000): Promise<CollaborationResult> {
    const task = this.read(id, caller.projectId); this.assertCaller(task, caller);
    if (branchIds && (!Array.isArray(branchIds) || !branchIds.length || branchIds.length > 24 || branchIds.some(value => !task.branches.some(b => b.id === value)))) throw new Error("等待的分工不存在");
    const ids = new Set(branchIds ?? task.branches.map(b => b.id));
    const work = [...ids].flatMap(branchId => this.active.has(branchId) ? [this.active.get(branchId)!.done] : []);
    await agentWorkLimits.yieldWhile(() => signal ? abortable(Promise.all(work), signal) : Promise.all(work));
    const saved = this.read(id, caller.projectId);
    // A sibling batch can still be running; results are only for this wait's snapshot.
    const status = saved.status === "cancelled" ? "cancelled" : saved.branches.some(b => ["queued", "running"].includes(b.status)) ? "running" : saved.branches.some(b => ["needs_attention", "failed"].includes(b.status)) ? "needs_attention" : "completed";
    return { taskId: id, status, results: saved.branches.filter(b => ids.has(b.id)).map(b => ({ branchId: b.id, agentId: b.agentId, agent: b.agentName, status: b.status, result: b.result ? limitResult(b.result, Math.floor(resultBudget / ids.size)) : undefined, error: b.error?.slice(0,1000), artifact: b.id, usage: b.usage })) };
  }
  cancel(id: string, branchId?: string, projectId?: string) {
    const task = this.read(id, projectId); if (!branchId) { task.status = "cancelled"; for (const controller of this.dispatchControllers.get(id) ?? []) controller.abort(new Error("用户停止合作")); }
    for (const branch of task.branches.filter(b => !branchId || b.id === branchId)) if (!terminal(branch.status)) { this.active.get(branch.id)?.controller.abort(new Error("用户停止合作")); if (!this.active.has(branch.id)) branch.status = "cancelled"; }
    this.write(task); return task;
  }
  private archiveWorkSession = async (sessionId: string, taskId: string, projectId: string, agentId: string) => {
    const project = this.project(projectId);
    const { archiveCooperationSession } = await import("./session-deletion.ts");
    await archiveCooperationSession(project, agentId, sessionId, taskId);
  };
  /** Retire only when capacity is reached; no timer or project-wide scan. */
  private async makeRoom(projectId: string) {
    while (Number(this.db(projectId).prepare("SELECT count(*) n FROM tasks").get()!.n) >= 256) {
      let pending = this.retirements.get(projectId);
      if (!pending) {
        const oldest = this.db(projectId).prepare("SELECT id FROM tasks WHERE status IN ('completed','cancelled') ORDER BY updated_at,id LIMIT 1").get();
        if (!oldest) throw new Error("协作记录已满，请先处理未完成任务");
        pending = this.remove(String(oldest.id), undefined, projectId);
        this.retirements.set(projectId, pending);
      }
      try { await pending; }
      finally { if (this.retirements.get(projectId) === pending) this.retirements.delete(projectId); }
    }
  }
  async remove(id: string, archive = this.archiveWorkSession, projectId?: string) {
    if (this.deleting.has(id)) throw new Error("合作正在删除"); this.deleting.add(id);
    try {
      const original = this.read(id, projectId);
      const task = terminal(original.status) ? original : this.cancel(id, undefined, projectId);
      await Promise.allSettled([...(this.dispatches.get(id) ?? [])]);
      for (const branch of new Map(task.branches.map(b => [b.sessionId, b])).values()) await archive(branch.sessionId, id, task.sourceProjectId, branch.agentId);
      const db = this.db(task.sourceProjectId);
      db.exec("BEGIN IMMEDIATE");
      try {
        db.prepare("DELETE FROM session_index WHERE kind='collaboration' AND owner=?").run(id);
        db.prepare("DELETE FROM tasks WHERE id=?").run(id);
        db.exec("COMMIT");
      } catch (error) { db.exec("ROLLBACK"); throw error; }
      this.owners.delete(id);
    }
    finally { this.deleting.delete(id); }
  }
  /** The source session owns only its own tasks, never ordinary forks or App-owned work. */
  async deleteSourceSession<T>(projectId: string, agentId: string, sessionId: string, stop: () => Promise<void>, finish: () => Promise<T>, archive = this.archiveWorkSession): Promise<T> {
    const key = JSON.stringify([projectId, agentId, sessionId]);
    if (this.deletingSessions.has(key)) throw new Error("会话正在删除");
    this.deletingSessions.add(key);
    this.sessionGenerations.set(key, (this.sessionGenerations.get(key) ?? 0) + 1);
    while (this.sessionGenerations.size > 2048) this.sessionGenerations.delete(this.sessionGenerations.keys().next().value!);
    try {
      await stop();
      for (const task of this.list(projectId, { agentId, sessionId, limit: 256 })) await this.remove(task.id, archive, projectId);
      return await finish();
    } finally { this.deletingSessions.delete(key); }
  }
  /** Explicit, project-local cleanup. Never scans other projects or deletes unfinished work. */
  async cleanup(projectId: string, days: number, agentId?: string, archive = this.archiveWorkSession) {
    if (!Number.isSafeInteger(days) || days < 1 || days > 36500) throw new Error("保留天数应为 1–36500 的整数");
    if (agentId) resolveProjectAgent(this.project(projectId).path, agentId);
    const cutoff = Date.now() - days * 86_400_000;
    const rows = agentId
      ? this.db(projectId).prepare("SELECT id FROM tasks WHERE agent_id=? AND status IN ('completed','cancelled','failed') AND updated_at<? ORDER BY updated_at,id LIMIT 256").all(agentId, cutoff)
      : this.db(projectId).prepare("SELECT id FROM tasks WHERE status IN ('completed','cancelled','failed') AND updated_at<? ORDER BY updated_at,id LIMIT 256").all(cutoff);
    const result = { deleted: 0, sessionIds: [] as string[], failed: [] as Array<{ id: string; error: string }> };
    for (const row of rows) {
      try {
        // Earlier removals await I/O. Recheck records that may have been continued meanwhile.
        const task = this.read(String(row.id), projectId);
        if (!terminal(task.status) || task.updatedAt >= cutoff) continue;
        await this.remove(task.id, archive, projectId);
        result.deleted++; result.sessionIds.push(...new Set(task.branches.map(branch => branch.sessionId)));
      } catch (error) { result.failed.push({ id: String(row.id), error: error instanceof Error ? error.message : String(error) }); }
    }
    return result;
  }
  artifact(id: string, branchId: string, offset = 0, projectId?: string) { const task = this.read(id, projectId); if (!Number.isSafeInteger(offset) || offset < 0) throw new Error("产物位置无效"); const row = this.db(task.sourceProjectId).prepare("SELECT text FROM artifacts WHERE task_id=? AND branch_id=?").get(id, branchId); if (!row) throw new Error("产物尚未就绪"); const full = String(row.text), text = clipResult(full.slice(offset), 2000); return { text, nextOffset: offset + text.length, complete: offset + text.length >= full.length }; }
  summary(id: string, offset = 0, projectId?: string) { if (!Number.isSafeInteger(offset) || offset < 0) throw new Error("分工位置无效"); const task = this.read(id, projectId); return { id, status: task.status, members: task.members, branches: task.branches.slice(offset, offset + 4).map(b => ({ id: b.id, key: b.key, agentId: b.agentId, status: b.status, result: b.result ? limitResult(b.result, 1300) : undefined, error: b.error?.slice(0,1000), usage: b.usage })), nextOffset: offset + 4 < task.branches.length ? offset + 4 : undefined }; }
  hasPendingAgent(projectId: string, agentId: string): boolean { return this.list(projectId, { limit: 256 }).some(task => !terminal(task.status) && (task.sourceAgentId === agentId || task.members.some(member => member.agentId === agentId))); }
}

async function executePiBranch(task: CollaborationTask, branch: CollaborationBranch, prompt: string, signal: AbortSignal, onUsage: (usage: CollaborationUsage) => void): Promise<string> {
  const project = findProject(task.sourceProjectId); if (!project) throw new Error("目标项目不存在");
  const { startRpcSession } = await import("./rpc-manager.ts"), { resolveSessionPath } = await import("./session-reader.ts");
  const file = await resolveSessionPath(branch.sessionId, project.path), started = await startRpcSession(branch.sessionId, file ?? "", project.path, undefined, { newSessionId: branch.sessionId, agentId: branch.agentId });
  const session = started.session, usage = emptyCollaborationUsage(); let unsubscribe: (() => void) | undefined;
  const abort = () => { void session.inner.abort(); }; signal.addEventListener("abort", abort, { once: true });
  try {
    signal.throwIfAborted(); if (session.inner.isStreaming || session.inner.isCompacting) throw new Error("协作会话正在执行");
    const tools = session.inner.getActiveToolNames().filter(name => name !== "collaborate");
    session.inner.setActiveToolsByName(tools);
    if (!file) { session.inner.sessionManager.appendSessionInfo(`${branch.agentName} · 协作：${task.title.slice(0,50)}`); session.inner.sessionManager.appendCustomEntry("pinory.collaboration", { taskId: task.id, branchId: branch.id, sourceProjectId: task.sourceProjectId, agentId: branch.agentId }); }
    const first = session.inner.messages.length;
    unsubscribe = session.inner.subscribe(event => { if (event.type !== "message_end" || event.message.role !== "assistant") return; const u = event.message.usage; usage.input += u.input; usage.output += u.output; usage.cacheRead += u.cacheRead; usage.cacheWrite += u.cacheWrite; usage.cost += u.cost.total; usage.requests++; onUsage({ ...usage }); });
    const agentToolNames = [...tools, ...session.inner.getAllTools().filter(deferredTarget).map(tool => tool.name).filter(name => name !== "collaborate")];
    await withSecurityContext({ projectDir: project.path, agentId: branch.agentId, sessionId: branch.sessionId, taskId: task.id, background: true, signal, collaborationTaskId: task.id, collaborationBranchId: branch.id, agentToolNames, chain: [...(task.sourceChain ?? []), { kind: "project", id: project.path }, { kind: "session", id: branch.sessionId }, ...(task.source.kind === "agent" ? [] : [{ kind: task.source.kind, id: task.source.id }])], constraints: { ...task.executionConstraints, ...task.fileConstraints, readOnly: task.executionConstraints?.readOnly } }, () => session.inner.prompt(prompt, { source: "extension", expandPromptTemplates: false }));
    signal.throwIfAborted(); const result = session.inner.messages.slice(first).filter(message => message.role === "assistant").at(-1);
    if (!result || result.stopReason === "error" || result.stopReason === "aborted") throw new Error(result?.errorMessage ?? "协作未完成，请查看工作记录");
    return result.content.filter(content => content.type === "text").map(content => content.text).join("");
  } finally { unsubscribe?.(); signal.removeEventListener("abort", abort); await session.destroy(); }
}
export const collaborationManager = new CollaborationManager();
installCollaborationGuard(context => collaborationManager.checkExecution(context.collaborationTaskId!, context.collaborationBranchId!, context.projectDir));
