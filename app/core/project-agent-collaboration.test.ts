import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync, readFileSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { addProject, deleteProject } from "./project-store.ts";
import { createProjectAgent, defaultProjectAgentId, inProjectAgent } from "./project-agents.ts";
import collaborationTools from "./pi-extensions/collaboration/index.ts";
import { CollaborationManager } from "./collaboration.ts";
import { projectAgentState, closeAgentStates } from "./agent-state.ts";
import { writeProjectRuntimeSettings } from "./project-settings.ts";
import { workspaceAccess } from "./workspace-access.ts";
import { currentProjectAgent } from "./agent-context.ts";
import { withSecurityContext } from "./security/context.ts";
import { agentWorkLimits } from "./agent-work-limits.ts";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { mkdirSync } from "node:fs";
import { workspaceFiles } from "./workspace-files.ts";
import { listFileSources } from "./file-source-management.ts";
import { projectSessionDir, projectSessionTrashDir } from "./paths.ts";
const roots: string[] = [], projects: string[] = [];
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "pinory-agent-cooperation-")); roots.push(root); const project = addProject(root); projects.push(project.id);
  writeProjectRuntimeSettings(root, { executionMode: "project-isolated", approvalMode: "trusted" });
  const agentId = defaultProjectAgentId(root), b = createProjectAgent(root, "校对", "核对文件"), c = createProjectAgent(root, "整理", "汇总结果");
  const caller = { projectId: project.id, agentId, sessionId: "ordinary-chat", source: { kind: "agent" as const, id: "project-agent" } };
  const selection = { agents: [{ agentId: b.id }, { agentId: c.id }] };
  return { root, project, b, c, caller, selection };
}
after(() => { closeAgentStates(); for (const id of projects) deleteProject(id, "keepData"); for (const root of roots) rmSync(root, { recursive: true, force: true }); });

async function dispatchAndWait(manager: CollaborationManager, ...args: Parameters<CollaborationManager["dispatch"]>) {
  const accepted = await manager.dispatch(...args);
  return manager.wait(accepted.taskId, args[1], accepted.branches.map(branch => branch.branchId), args[3]);
}

test("async acceptance returns before work finishes, duplicate dispatch runs once, request abort does not cancel accepted work", { timeout: 5000 }, async () => {
  const f = fixture(); let release!: () => void, executions = 0;
  const held = new Promise<void>(resolve => { release = resolve; });
  const manager = new CollaborationManager(undefined, async () => { executions++; await held; return "done"; });
  const task = await manager.create(f.caller, f.selection, "async", "work");
  const request = new AbortController(), assignments = [{ key: "a", agentId: f.b.id, instruction: "a" }];
  try {
    await agentWorkLimits.run(f.root, new AbortController().signal, async () => {
      const accepted = await manager.dispatch(task.id, f.caller, assignments, request.signal);
      assert.equal(accepted.branches.length, 1);
      assert.equal(manager.read(task.id, f.project.id).status, "running");
      const duplicate = await manager.dispatch(task.id, f.caller, assignments);
      assert.equal(duplicate.branches[0].branchId, accepted.branches[0].branchId);
      request.abort(new Error("HTTP response ended"));
      const waitController = new AbortController();
      const abandonedWait = manager.wait(task.id, f.caller, undefined, waitController.signal);
      waitController.abort(new Error("stop waiting"));
      await assert.rejects(abandonedWait, /stop waiting/);
      assert.equal(manager.read(task.id, f.project.id).status, "running", "cancelling a wait does not stop the work");
      assert.equal(agentWorkLimits.status().running, 2, "the coordinator still owns its independent slot");
      release();
      const result = await manager.wait(task.id, f.caller);
      assert.equal(result.results[0].result, "done");
      assert.equal(executions, 1);
      assert.equal(agentWorkLimits.status().running, 1);
    });
    assert.deepEqual(agentWorkLimits.status(), { running: 0, queued: 0 });
  } finally { release(); await manager.wait(task.id, f.caller); }
});

test("concurrent accepted batches sequence the same work session and deleting accepted work waits for resource release", { timeout: 5000 }, async () => {
  const f = fixture(); let release!: () => void, stopped = false; const calls: string[] = [];
  const held = new Promise<void>(resolve => { release = resolve; });
  const manager = new CollaborationManager(undefined, async (_task, branch, _prompt, signal) => {
    calls.push(branch.key);
    if (branch.key === "a") await held;
    if (branch.key === "c") {
      await new Promise<void>(resolve => signal.addEventListener("abort", () => { stopped = true; resolve(); }, { once: true }));
    }
    return branch.key;
  });
  const task = await manager.create(f.caller, f.selection, "batches", "work");
  await manager.dispatch(task.id, f.caller, [{ key: "a", agentId: f.b.id, instruction: "a" }]);
  await manager.dispatch(task.id, f.caller, [{ key: "b", agentId: f.b.id, instruction: "b", dependsOn: ["a"] }]);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, ["a"]);
  release(); await manager.wait(task.id, f.caller);
  assert.deepEqual(calls, ["a", "b"]);
  await manager.dispatch(task.id, f.caller, [{ key: "c", agentId: f.b.id, instruction: "c" }]);
  await new Promise(resolve => setImmediate(resolve));
  await manager.remove(task.id, async () => { assert.ok(stopped); }, f.project.id);
  assert.equal(manager.list(f.project.id).length, 0);
  assert.deepEqual(agentWorkLimits.status(), { running: 0, queued: 0 });
});

test("Agent sharing tool grants original files, enforces read/edit and revoke, and cannot be driven by extensions", async () => {
  const owner=fixture(),receiver=fixture(),tools:any[]=[];
  mkdirSync(join(owner.root,"shared"));writeFileSync(join(owner.root,"shared","report.txt"),"original");
  collaborationTools({on:()=>()=>{},registerTool:(tool:any)=>tools.push(tool)} as any);
  const tool=tools.find(tool=>tool.name==="workspace_share"),context={cwd:owner.root};
  const invoke=async(input:any,cwd=context.cwd)=>JSON.parse((await tool.execute("share-test",input,new AbortController().signal,undefined,{cwd})).content[0].text);
  const directory=await invoke({action:"recipients"});
  const recipient=directory.recipients.find((entry:any)=>entry.id==="project:"+receiver.project.id);
  assert.ok(recipient,"Agent uses the same recipient directory as any authorized extension");
  const saved=await invoke({action:"save",name:"报告",path:"shared",recipients:[{id:recipient.id,access:"read"}]});
  const source=saved.sources[0],received=listFileSources(receiver.root).sources[0],file=received.path+"report.txt";
  assert.equal(received.owned,false);assert.equal(source.path,"shared");
  assert.equal(received.state,"pending");
  await assert.rejects(workspaceFiles(receiver.root,{action:"read",path:file}),/失效|无权/);
  await invoke({action:"accept",id:source.id,revision:source.revision},receiver.root);
  const read=await workspaceFiles(receiver.root,{action:"read",path:file}) as any;assert.equal(read.text,"original");
  await assert.rejects(workspaceFiles(receiver.root,{action:"commit",path:file,text:"denied",expectedVersion:read.version}),/阻止|拒绝|权限|denied|只读/);
  const accepted=listFileSources(owner.root).sources.find(item=>item.id===source.id)!;
  const updated=await invoke({action:"save",id:source.id,revision:accepted.revision,name:source.name,path:"shared",recipients:[{id:recipient.id,access:"edit"}]});
  await assert.rejects(workspaceFiles(receiver.root,{action:"commit",path:file,text:"pending",expectedVersion:read.version}),/失效|无权/);
  await invoke({action:"accept",id:source.id,revision:updated.sources[0].revision},receiver.root);
  await workspaceFiles(receiver.root,{action:"commit",path:file,text:"edited",expectedVersion:read.version});
  assert.equal(readFileSync(join(owner.root,"shared","report.txt"),"utf8"),"edited");
  for(const kind of ["app","plugin","mcp-server"] as const)await assert.rejects(withSecurityContext({projectDir:owner.root,chain:[{kind,id:"untrusted"}]},()=>invoke({action:"remove",id:source.id,revision:updated.sources[0].revision})),/扩展不能/);
  await assert.rejects(invoke({action:"save",name:"received",path:received.path,recipients:[]}),/不能转分享/);
  await invoke({action:"remove",id:source.id,revision:listFileSources(owner.root).sources.find(item=>item.id===source.id)!.revision});
  await assert.rejects(workspaceFiles(receiver.root,{action:"read",path:file}),/失效|无权/);
  assert.equal(readFileSync(join(owner.root,"shared","report.txt"),"utf8"),"edited","Revocation never deletes originals");
});

test("only registered same-project Agents are selectable and callers cannot replace ownership", async () => {
  const f = fixture(), foreign = fixture(), manager = new CollaborationManager();
  await assert.rejects(manager.create(f.caller, { agents: [{ agentId: foreign.b.id }] }, "bad", "work"), /Agent/);
  await assert.rejects(manager.create(f.caller, { projects: [{ projectId: foreign.project.id }] } as never, "bad", "work"), /同项目/);
  const task = await manager.create(f.caller, f.selection, "one", "检查");
  assert.equal(task.sourceAgentId, f.caller.agentId); assert.equal(manager.list(f.project.id).length, 1);
  assert.throws(() => manager.read(task.id, foreign.project.id), /找不到|不属于/);
  assert.throws(() => manager.assertCaller(task, { ...f.caller, agentId: f.b.id }), /其他来源/);
  assert.throws(() => manager.assertCaller(task, { ...f.caller, source: { kind: "plugin", id: "spoof" } }), /其他来源/);
});

test("Agent and Skill delegation needs no manual participant selection; same-Agent work is a separate session", async () => {
  const f = fixture(), tools: any[] = [];
  collaborationTools({ on:()=>()=>{}, registerTool: (tool: unknown) => tools.push(tool) } as never);
  const tool = tools.find(tool => tool.name === "collaborate"), signal = new AbortController().signal;
  const context = { cwd: f.root, sessionManager: { getSessionId: () => f.caller.sessionId } };
  const manager = new CollaborationManager(undefined, async () => "核对完成");
  await inProjectAgent(f.root, f.caller.agentId, async () => {
    const listed = await tool.execute("list", { action: "list" }, signal, undefined, context);
    const available = JSON.parse(listed.content[0].text);
    assert.equal(available.currentAgent.agentId, f.caller.agentId);
    assert.ok(available.agents.some((agent: any) => agent.agentId === f.b.id));
    const result = await withSecurityContext({ projectDir: f.root, chain: [{ kind: "skill", id: "check-documents" }] }, async () => {
      const task = await manager.create(f.caller, { agents: [{ agentId: f.b.id }] }, "skill", "按 Skill 核对");
      return dispatchAndWait(manager, task.id, f.caller, [{ key: "review", agentId: f.b.id, instruction: "按 Skill 核对" }]);
    });
    assert.equal(result.status, "completed");
    assert.equal(result.results[0].agentId, f.b.id);
  });
  const task = await manager.create(f.caller, { agents: [{ agentId: f.caller.agentId }] }, "self", "另开工作会话");
  await dispatchAndWait(manager, task.id, f.caller, [{ key: "check", agentId: f.caller.agentId, instruction: "核对" }]);
  const branch = manager.read(task.id, f.project.id).branches[0];
  assert.equal(branch.agentId, f.caller.agentId);
  assert.notEqual(branch.sessionId, f.caller.sessionId);
  assert.equal(branch.status, "completed");
});

test("idempotent assignments reuse per-Agent work sessions and directly reference the common project", async () => {
  const f = fixture(), calls: string[] = [], file = join(f.root, "report.txt"); writeFileSync(file, "original");
  const manager = new CollaborationManager(undefined, async (task, branch, prompt, _signal, report) => {
    manager.checkExecution(task.id, branch.id, f.root); assert.equal(currentProjectAgent()!.agentId, branch.agentId);
    assert.ok(prompt.includes('"report.txt"')); calls.push(branch.key); report({ input: 1, output: 2, cacheRead: 3, cacheWrite: 0, cost: .01, requests: 1 }); return "结果🙂";
  });
  const task = await manager.create(f.caller, f.selection, "message", "核对结果");
  assert.equal((await manager.create(f.caller, f.selection, "message", "核对结果")).id, task.id);
  const assignments = [{ key: "read", agentId: f.b.id, instruction: "核对", resources: ["report.txt"] }, { key: "summary", agentId: f.c.id, instruction: "汇总", dependsOn: ["read"], resources: ["report.txt"] }];
  await Promise.all([dispatchAndWait(manager, task.id, f.caller, assignments), dispatchAndWait(manager, task.id, f.caller, assignments)]);
  assert.deepEqual(calls, ["read", "summary"]); const saved = manager.read(task.id, f.project.id);
  assert.equal(saved.status, "completed"); assert.equal(saved.branches[0].usage.cacheRead, 3); assert.notEqual(saved.branches[0].sessionId, f.caller.sessionId);
  await dispatchAndWait(manager, task.id, f.caller, [{ key: "followup", agentId: f.b.id, instruction: "复核", resources: ["report.txt"] }]);
  const followup = manager.read(task.id, f.project.id); assert.equal(followup.branches[2].sessionId, followup.branches[0].sessionId);
  assert.equal(workspaceAccess.list(f.root).filter(share => share.collaborationTaskId === task.id).length, 0); assert.equal(readFileSync(file, "utf8"), "original");
  await assert.rejects(dispatchAndWait(manager, task.id, f.caller, [{ ...assignments[0], instruction: "改写已接受内容" }]), /不能改写/);
});

test("dependency validation rejects cycles and unknown targets before accepting any branch", async () => {
  const f = fixture(), manager = new CollaborationManager(); const task = await manager.create(f.caller, f.selection, "graph", "work");
  await assert.rejects(dispatchAndWait(manager, task.id, f.caller, [{ key: "a", agentId: f.b.id, instruction: "a", dependsOn: ["b"] }, { key: "b", agentId: f.c.id, instruction: "b", dependsOn: ["a"] }]), /循环/);
  await assert.rejects(dispatchAndWait(manager, task.id, f.caller, [{ key: "a", agentId: f.b.id, instruction: "a", dependsOn: ["missing"] }]), /不存在/);
  assert.equal(manager.read(task.id, f.project.id).branches.length, 0);
  const readonly=await withSecurityContext({projectDir:f.root,constraints:{readOnly:true}},()=>manager.create(f.caller,f.selection,"readonly","work"));
  assert.equal(readonly.executionConstraints?.readOnly,true,"Delegation inherits its caller ceiling without a separate purpose selector");
});

test("cancellation releases both running and dependency waiters", async () => {
  const f = fixture(); let started!: () => void; const ready = new Promise<void>(resolve => { started = resolve; });
  const manager = new CollaborationManager(undefined, async (_task, _branch, _prompt, signal) => { started(); await new Promise<void>((_resolve, reject) => { signal.addEventListener("abort", () => reject(signal.reason), { once: true }); }); return "unreachable"; });
  const task = await manager.create(f.caller,f.selection,"message","work");
  const running = dispatchAndWait(manager, task.id, f.caller, [{ key: "a", agentId: f.b.id, instruction: "a" }, { key: "b", agentId: f.c.id, instruction: "b", dependsOn: ["a"] }]);
  await ready; manager.cancel(task.id, undefined, f.project.id); await running;
  assert.ok(manager.read(task.id, f.project.id).branches.every(branch => branch.status === "cancelled")); assert.equal(agentWorkLimits.status().running, 0);
});

test("recovery marks interrupted work and never calls a model to replay it", async () => {
  const f = fixture(), manager = new CollaborationManager(undefined, async () => "done"); const task = await manager.create(f.caller, f.selection, "recover", "work");
  await dispatchAndWait(manager, task.id, f.caller, [{ key: "a", agentId: f.b.id, instruction: "a" }]);
  const interrupted = manager.read(task.id, f.project.id); interrupted.status = "running"; interrupted.branches[0].status = "running";
  projectAgentState(f.root).prepare("UPDATE tasks SET status='running',payload=? WHERE id=?").run(JSON.stringify(interrupted), task.id);
  const restored = new CollaborationManager(undefined, async () => { throw new Error("must not execute"); });
  assert.equal(restored.read(task.id, f.project.id).branches[0].status, "needs_attention");
});

test("artifacts page Unicode without loss and delete waits for work before archiving unique owned sessions", async () => {
  const f = fixture(), text = "结果🙂".repeat(6000), manager = new CollaborationManager(undefined, async () => text);
  const task = await manager.create(f.caller, f.selection, "artifact", "work");
  await dispatchAndWait(manager, task.id, f.caller, [{ key: "a", agentId: f.b.id, instruction: "a" }]);
  let offset = 0, result = ""; const branch = manager.read(task.id, f.project.id).branches[0];
  for (;;) { const page = manager.artifact(task.id, branch.id, offset, f.project.id); result += page.text; if (page.complete) break; assert.ok(page.nextOffset > offset); offset = page.nextOffset; }
  assert.equal(result, text); const archived: string[] = [];
  await manager.remove(task.id, async (sessionId, id, projectId, agentId) => { assert.equal(id, task.id); assert.equal(projectId, f.project.id); assert.equal(agentId, f.b.id); archived.push(sessionId); }, f.project.id);
  assert.deepEqual(archived, [branch.sessionId]); assert.notEqual(branch.sessionId, f.caller.sessionId); assert.equal(manager.list(f.project.id).length, 0);
  assert.equal(projectAgentState(f.root).prepare("SELECT count(*) n FROM session_index WHERE owner=?").get(task.id)!.n, 0);
});

test("nested cooperative execution cannot mint another task", async () => {
  const f = fixture(), manager = new CollaborationManager();
  await assert.rejects(withSecurityContext({ projectDir: f.root, collaborationTaskId: "parent" }, () => manager.create(f.caller, f.selection, "nested", "work")), /嵌套/);
});

test("deleting a source session stops and removes only its own work before archiving the chat", async () => {
  const f = fixture(); let started!: () => void, stopped = false;
  const ready = new Promise<void>(resolve => { started = resolve; });
  const manager = new CollaborationManager(undefined, async (_task, _branch, _prompt, signal) => {
    started(); await new Promise<void>(resolve => signal.addEventListener("abort", () => { stopped = true; resolve(); }, { once: true })); return "stopped";
  });
  const own = await manager.create(f.caller, f.selection, "own", "work");
  const other = await manager.create({ ...f.caller, sessionId: "other" }, f.selection, "other", "other");
  const app = await withSecurityContext({ projectDir: f.root }, () => manager.create({ ...f.caller, sessionId: "extension:app" }, f.selection, "app", "app"));
  const dispatch = dispatchAndWait(manager, own.id, f.caller, [{ key: "a", agentId: f.b.id, instruction: "a" }]); await ready;
  let archived = 0, finished = false;
  const result = await manager.deleteSourceSession(f.project.id, f.caller.agentId, f.caller.sessionId, async () => {
    await assert.rejects(manager.create(f.caller, f.selection, "late", "late"), /会话正在删除/);
  }, async () => { finished = true; assert.equal(manager.list(f.project.id, { sessionId: f.caller.sessionId, agentId: f.caller.agentId }).length, 0); return "archived"; }, async () => {
    assert.equal(stopped, true); archived++;
  });
  await dispatch; assert.equal(result, "archived"); assert.equal(finished, true); assert.equal(archived, 1);
  assert.deepEqual(new Set(manager.list(f.project.id).map(task => task.id)), new Set([other.id, app.id]));
  assert.equal(projectAgentState(f.root).prepare("SELECT count(*) n FROM session_index WHERE owner=?").get(own.id)!.n, 0);
});

test("a failed work archive retains its source chat and task for a safe retry", async () => {
  const f = fixture(), manager = new CollaborationManager(undefined, async () => "done");
  const task = await manager.create(f.caller, f.selection, "retry-source", "work");
  await dispatchAndWait(manager, task.id, f.caller, [{ key: "a", agentId: f.b.id, instruction: "a" }]);
  let sourceArchived = false;
  await assert.rejects(manager.deleteSourceSession(f.project.id, f.caller.agentId, f.caller.sessionId, async () => {}, async () => { sourceArchived = true; }, async () => { throw new Error("archive failed"); }), /archive failed/);
  assert.equal(sourceArchived, false); assert.equal(manager.read(task.id, f.project.id).id, task.id);
  await manager.deleteSourceSession(f.project.id, f.caller.agentId, f.caller.sessionId, async () => {}, async () => { sourceArchived = true; }, async () => {});
  assert.equal(sourceArchived, true); assert.equal(manager.list(f.project.id).length, 0);
});

test("age cleanup archives only ended owned work, keeps current/foreign work and safely retries failures", async () => {
  const f = fixture(), manager = new CollaborationManager(undefined, async (task, branch) => {
    const session = SessionManager.create(f.root, projectSessionDir(f.root), { id: branch.sessionId });
    session.appendCustomEntry("pinory.collaboration", { taskId: task.id });
    session.appendMessage({ role: "assistant", content: [{ type: "text", text: "完成" }], api: "openai-completions", provider: "fixture", model: "fixture", stopReason: "stop", timestamp: Date.now(), usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } });
    return "完成";
  });
  const old = await manager.create(f.caller, f.selection, "old", "旧任务");
  await dispatchAndWait(manager, old.id, f.caller, [{ key: "work", agentId: f.b.id, instruction: "核对" }]);
  const oldTask = manager.read(old.id, f.project.id), work = oldTask.branches[0];
  const workFile = await inProjectAgent(f.root, f.b.id, async () => readdirSync(projectSessionDir(f.root)).find(file => file.includes(work.sessionId))!);
  assert.ok(workFile);
  const db = projectAgentState(f.root), age = (id: string, days: number, status?: string) => {
    const task = manager.read(id, f.project.id); task.updatedAt = Date.now() - days * 86_400_000;
    if (status) task.status = status as typeof task.status;
    db.prepare("UPDATE tasks SET status=?,updated_at=?,payload=? WHERE id=?").run(task.status, task.updatedAt, JSON.stringify(task), id);
  };
  const recent = await manager.create(f.caller, f.selection, "recent", "最近任务"); manager.finishPreparing(recent.id);
  const attention = await manager.create(f.caller, f.selection, "attention", "待处理任务"); age(attention.id, 60, "needs_attention");
  const running = await manager.create(f.caller, f.selection, "running", "进行中"); age(running.id, 60);
  const another = await manager.create({ ...f.caller, agentId: f.c.id }, f.selection, "another", "其他 Agent"); age(another.id, 60, "completed");
  age(old.id, 60);
  await assert.rejects(manager.cleanup(f.project.id, 0), /天数/);
  await assert.rejects(manager.cleanup(f.project.id, 1.5), /天数/);
  const failed = await manager.cleanup(f.project.id, 30, f.caller.agentId, async () => { throw new Error("temporary archive error"); });
  assert.equal(failed.failed.length, 1); assert.equal(failed.deleted, 0);
  assert.equal(manager.read(old.id, f.project.id).status, "completed", "A failed archive must not reset the ended timestamp or hide retry candidates");
  const cleaned = await manager.cleanup(f.project.id, 30, f.caller.agentId);
  assert.equal(cleaned.deleted, 1); assert.deepEqual(cleaned.sessionIds, [work.sessionId]); assert.deepEqual(cleaned.failed, []);
  await inProjectAgent(f.root, f.b.id, async () => {
    assert.equal(existsSync(join(projectSessionDir(f.root), workFile)), false);
    assert.equal(existsSync(join(projectSessionTrashDir(f.root), workFile)), true);
  });
  assert.equal(db.prepare("SELECT count(*) n FROM session_index WHERE owner=?").get(old.id)!.n, 0);
  assert.equal(db.prepare("SELECT count(*) n FROM artifacts WHERE task_id=?").get(old.id)!.n, 0);
  assert.deepEqual(new Set(manager.list(f.project.id).map(task => task.id)), new Set([recent.id, attention.id, running.id, another.id]));
});

test("capacity retirement archives the oldest work session and concurrent creates keep the record bound", async () => {
  const f = fixture(), manager = new CollaborationManager(undefined, async (task, branch) => {
    const session = SessionManager.create(f.root, projectSessionDir(f.root), { id: branch.sessionId });
    session.appendCustomEntry("pinory.collaboration", { taskId: task.id });
    session.appendMessage({ role: "assistant", content: [{ type: "text", text: "完成" }], api: "openai-completions", provider: "fixture", model: "fixture", stopReason: "stop", timestamp: Date.now(), usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } });
    return "完成";
  });
  const oldest = await manager.create(f.caller, f.selection, "oldest", "最早的工作");
  await dispatchAndWait(manager, oldest.id, f.caller, [{ key: "work", agentId: f.b.id, instruction: "核对" }]);
  const work = manager.read(oldest.id, f.project.id).branches[0];
  const workFile = await inProjectAgent(f.root, f.b.id, async () => readdirSync(projectSessionDir(f.root)).find(file => file.includes(work.sessionId))!);
  assert.ok(workFile);
  const db = projectAgentState(f.root);
  const ended = manager.read(oldest.id, f.project.id); ended.updatedAt = 1;
  db.prepare("UPDATE tasks SET updated_at=1,payload=? WHERE id=?").run(JSON.stringify(ended), oldest.id);
  for (let i = 0; i < 255; i++) {
    const task = await manager.create(f.caller, f.selection, `filler-${i}`, "已结束记录");
    manager.finishPreparing(task.id);
  }
  await assert.rejects(manager.create(f.caller, {agents:[{agentId:"unregistered"}]}, "forbidden", "无效请求不能回收记录"), /Agent/);
  assert.equal(db.prepare("SELECT count(*) n FROM tasks").get()!.n, 256);
  assert.equal(manager.read(oldest.id, f.project.id).status, "completed");
  const [first, second, duplicate] = await Promise.all([
    manager.create(f.caller, f.selection, "new-a", "新任务 A"),
    manager.create(f.caller, f.selection, "new-b", "新任务 B"),
    manager.create(f.caller, f.selection, "new-a", "新任务 A"),
  ]);
  assert.equal(first.id, duplicate.id);
  assert.notEqual(first.id, second.id);
  assert.equal(db.prepare("SELECT count(*) n FROM tasks").get()!.n, 256);
  assert.throws(() => manager.read(oldest.id, f.project.id), /找不到/);
  await inProjectAgent(f.root, f.b.id, async () => {
    assert.equal(existsSync(join(projectSessionDir(f.root), workFile)), false);
    assert.equal(existsSync(join(projectSessionTrashDir(f.root), workFile)), true);
  });
  assert.equal(db.prepare("SELECT count(*) n FROM session_index WHERE owner=?").get(oldest.id)!.n, 0);
  assert.equal(db.prepare("SELECT count(*) n FROM artifacts WHERE task_id=?").get(oldest.id)!.n, 0);
});
