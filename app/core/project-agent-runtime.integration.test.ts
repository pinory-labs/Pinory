import collaborationTools from "./pi-extensions/collaboration/index.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { assertAgentFixtureHome, createAgentProvider } from "../../tests/fixtures/agent-provider.ts";
import { appHomeDir } from "./paths.ts";
import { addProject, deleteProject } from "./project-store.ts";
import { listSessions } from "./session-store.ts";
import { createProjectAgent, defaultProjectAgentId, inProjectAgent, updateProjectAgent } from "./project-agents.ts";
import { writeProjectRuntimeSettings } from "./project-settings.ts";
import { startRpcSession, destroyAllRpcSessions } from "./rpc-manager.ts";
import { resolveSessionPath, getSessionEntries } from "./session-reader.ts";
import { getSessionReplayEvents } from "./session-events.ts";
import { closeAgentStates } from "./agent-state.ts";
import { CollaborationManager } from "./collaboration.ts";
import { CapabilityBroker, createSystemPrincipal } from "./security/broker.ts";
import { createDefaultSecurityPolicy } from "./security/policy.ts";
import { ExecutionRunner } from "./security/runner.ts";
import { projectContainers } from "./security/sandbox/project-containers.ts";

test("native Pi runtimes, streams and cooperation use separate Agent identities on one shared project", { timeout: 90_000 }, async () => {
  assertAgentFixtureHome(appHomeDir);
  const root = mkdtempSync(join(tmpdir(), "pinory-agent-runtime-")), project = addProject(root);
  const provider = await createAgentProvider(appHomeDir);
  writeProjectRuntimeSettings(root, { executionMode: "host-unrestricted", approvalMode: "trusted" });
  const first = defaultProjectAgentId(root), other = createProjectAgent(root, "核对助手", "检查共同的项目文件");
  updateProjectAgent(root, first, { instructions: "身份甲：负责日常事务", extensions: { mode: "select", extensionIds: [] } });
  updateProjectAgent(root, other.id, { instructions: "身份乙：核对后报告", model: { mode: "select", provider: "fixture", modelId: "fixture" }, extensions: { mode: "select", extensionIds: [] } });
  writeFileSync(join(root, "共同资料.txt"), "所有 Agent 使用同一份资料");
  try {
    const files: string[] = [];
    await Promise.all([first, other.id].map(agentId => inProjectAgent(root, agentId, async () => {
      const { session } = await startRpcSession("same-runtime-id", "", root, undefined, { newSessionId: "same-runtime-id", agentId });
      await session.inner.prompt(agentId === first ? "甲的会话" : "乙的会话", { expandPromptTemplates: false });
      assert.equal(session.owner.agentId, agentId); assert.ok(session.inner.getLastAssistantText()?.includes(agentId === first ? "甲的会话" : "乙的会话"));
      const file = await resolveSessionPath("same-runtime-id", root); assert.ok(file?.includes(agentId)); files.push(file!);
      assert.ok(getSessionReplayEvents("same-runtime-id").every(event => event.event.agentId === agentId));
      assert.equal((await listSessions(project.id))[0].agentId, agentId);
    })));
    assert.notEqual(files[0], files[1]); assert.equal(provider.requests.length, 2);
    const prompts = provider.requests.map(request => JSON.stringify(request.messages));
    assert.ok(prompts.some(prompt => prompt.includes("身份甲"))); assert.ok(prompts.some(prompt => prompt.includes("身份乙")));
    assert.ok(prompts.every(prompt => !(prompt.includes("身份甲") && prompt.includes("身份乙"))), "Other Agent instructions never enter this Agent's request");
    const manager = new CollaborationManager(), caller = { projectId: project.id, agentId: first, sessionId: "same-runtime-id", source: { kind: "agent" as const, id: "project-agent" } };
    const task = await manager.create(caller, { agents: [{ agentId: other.id }] }, "runtime-task", "核对资料");
    await manager.dispatch(task.id, caller, [{ key: "check", agentId: other.id, instruction: "报告核对结果", resources: ["共同资料.txt"] }]);
    const result = await manager.wait(task.id, caller);
    assert.equal(result.status, "completed", JSON.stringify(result)); assert.equal(result.results[0].agentId, other.id); assert.ok(result.results[0].usage.requests > 0);
    assert.equal(provider.requests.length, 3, "Status and identity operations must not call a model");
    await inProjectAgent(root, other.id, async () => assert.equal((await listSessions(project.id)).length, 1, "Cooperation work does not flood the ordinary conversation list"));
    const own = await manager.create(caller, { agents: [{ agentId: first }] }, "self-runtime-task", "另开临时工作会话");
    await manager.dispatch(own.id, caller, [{ key: "check", agentId: first, instruction: "独立核对并报告" }]);
    const ownResult = await manager.wait(own.id, caller);
    assert.equal(ownResult.status, "completed");
    const ownSession = manager.read(own.id, project.id).branches[0].sessionId;
    assert.notEqual(ownSession, caller.sessionId);
    await inProjectAgent(root, first, async () => {
      const ownFile = await resolveSessionPath(ownSession, root); assert.ok(ownFile);
      const entries = await getSessionEntries(ownFile!);
      assert.ok(entries.some(entry => entry.type === "custom" && entry.customType === "pinory.collaboration"));
      assert.equal((await listSessions(project.id)).length, 1);
      await manager.remove(own.id, undefined, project.id);
      assert.equal(await resolveSessionPath(ownSession, root), null);
      assert.ok(await resolveSessionPath(caller.sessionId, root));
    });
    assert.equal(provider.requests.length, 4, "Cleanup and listing add no model calls");
    // Exercise the exact tool entry used by 小白, not just the manager API.
    await inProjectAgent(root, first, async () => {
      const tools=new Map<string,any>();
      collaborationTools({on:()=>()=>{},registerTool:(tool:any)=>tools.set(tool.name,tool)} as any);
      const invoke=async(id:string,args:any)=>{
        const result=await tools.get("collaborate").execute(id,args,new AbortController().signal,()=>{},{cwd:root,sessionManager:{getSessionId:()=>caller.sessionId}});
        return JSON.parse(result.content[0].text);
      };
      const requestedResult=await invoke("native-tool-other",{action:"dispatch",assignments:[{key:"review",agentId:other.id,instruction:"报告工作完成"}]});
      assert.ok(requestedResult.branches.length);
      await invoke("native-tool-other-wait",{action:"wait",taskId:requestedResult.taskId});
      const direct=await invoke("native-tool-direct",{action:"dispatch",assignments:[{key:"self",instruction:"直接派发给自己的临时会话"}]});
      assert.ok(direct.branches.length);
      const finished=await invoke("native-tool-direct-wait",{action:"wait",taskId:direct.taskId});
      assert.equal(finished.status,"completed"); assert.equal(finished.results[0].agentId,first);
      assert.equal(provider.requests.length,6,"Each work assignment makes exactly one model call; no selector or planning inference");
      const {collaborationManager}=await import("./collaboration.ts");
      await collaborationManager.remove(requestedResult.taskId,undefined,project.id);
      await collaborationManager.remove(direct.taskId,undefined,project.id);
    });
    // Invalid selections fail explicitly instead of silently choosing another model.
    const invalid = createProjectAgent(root, "无效模型", "检查配置诊断"); updateProjectAgent(root, invalid.id, { model: { mode: "select", provider: "missing", modelId: "missing" } });
    await assert.rejects(startRpcSession("missing-model", "", root, [], { agentId: invalid.id }), /模型不可用/);
  } finally { await destroyAllRpcSessions(); await provider.close(); closeAgentStates(); deleteProject(project.id, "keepData"); rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test("registered Agents execute concurrently in the same Docker project without per-Agent containers", {
  skip: !process.env.PINORY_TEST_SUPERVISOR_IMAGE ? "Set an isolated Supervisor test image" : false, timeout: 90_000,
}, async () => {
  assertAgentFixtureHome(appHomeDir);
  const root = mkdtempSync(join(tmpdir(), "pinory-multi-agent-docker-")), project = addProject(root);
  const first = defaultProjectAgentId(root), other = createProjectAgent(root, "核对", "读取共同文件").id;
  writeFileSync(join(root, "shared.txt"), "same-original");
  const broker = new CapabilityBroker({ policy: createDefaultSecurityPolicy([root]) }), runner = new ExecutionRunner(broker);
  const constraints = { runner: "isolated-strict", roots: [root], network: "deny" as const, globalAccess: "read" as const,
    containerImage: process.env.PINORY_TEST_SUPERVISOR_IMAGE!, timeoutMs: 30000 };
  try {
    const results = await Promise.all([first, other].map(agentId => inProjectAgent(root, agentId, async () => {
      broker.addGrant({ scope: "session", sessionId: agentId, principalId: "fixture", capability: "process.exec", effect: "allow" });
      const principal = createSystemPrincipal({ projectId: project.id, projectPath: root, sessionId: agentId, chain: [{ kind: "user", id: "fixture" }] });
      const result = await runner.run({ executable: "node", arguments: ["-e", "console.log(JSON.stringify({host:require('node:os').hostname(),content:require('node:fs').readFileSync('shared.txt','utf8')}))"], cwd: root, principal, constraints });
      assert.equal(result.code, 0, result.stderr); return JSON.parse(result.stdout);
    })));
    assert.equal(results[0].host, results[1].host); assert.equal(results[0].content, "same-original"); assert.equal(results[1].content, "same-original");
    assert.equal(projectContainers.status().filter(item => item.project === root).length, 1);
  } finally { await projectContainers.removeProject(root); closeAgentStates(); deleteProject(project.id, "keepData"); rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});
