import test from "node:test";
import { after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import { writeProjectRuntimeSettings } from "../project-settings.ts";
import { addProject, deleteProject, listProjects } from "../project-store.ts";
import { createDefaultSecurityPolicy, evaluateCapabilityRequest } from "./policy.ts";
import { CapabilityBroker, createSystemPrincipal } from "./broker.ts";
import { createApprovalGrant } from "./approval.ts";
import { getSecurityRuntime, clearSecurityRuntime } from "./runtime.ts";
import { flushSecurityAuditLogs } from "./audit.ts";
import { withRequestIdentity } from "../request-identity.ts";
import { setSourcePermission, decideExtensionPermission } from "./permission-settings.ts";
import { readPermissionUsage } from "./permission-usage.ts";
import { controlDatabaseFile } from "../control-plane/index.ts";
import { writeSourcePermission, readSourcePermissions } from "./source-permissions.ts";
import { markBuiltin } from "../builtin-trust.ts";
import { withSecurityContext } from "./context.ts";
import { createProjectAgent } from "../project-agents.ts";
import { closeAgentStates } from "../agent-state.ts";
import { CollaborationManager } from "../collaboration.ts";
import { resourcesDir } from "../paths.ts";
import { handleWorkspaceApi } from "../../server/workspace-api.ts";
import { authorizeExecutionAsync } from "../execution-policy.ts";
import type { CapabilityRequest } from "./types.ts";

const fixtureRoots: string[] = [];
const fixtureProjects = new Set<string>();
after(async () => {
  await flushSecurityAuditLogs();
  closeAgentStates();
  for (const id of fixtureProjects) if (listProjects().some(project => project.id === id)) deleteProject(id, "keepData");
  for (const root of fixtureRoots) rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "pinory-source-permissions-"));
  fixtureRoots.push(root);
  writeProjectRuntimeSettings(root, { approvalMode: "manual", executionMode: "project-isolated" });
  mkdirSync(join(root, ".pi"), { recursive: true }); writeFileSync(join(root, ".pi/settings.json"), "{}");
  return root;
}
function registerProject(path: string) {
  const project = addProject(path);
  fixtureProjects.add(project.id);
  return project;
}
const source = { kind: "plugin" as const, id: "fixture" };
test("a one-time confirmation cannot change an extension's saved permission", async () => {
  const root=fixture(), runtime=getSecurityRuntime(root);
  await withRequestIdentity({instanceId:"fixture",userId:"initiator",username:"initiator",provider:"local-owner"},async()=>{
    const waiting=runtime.approvals.confirmOnce({...request(root),interactive:true},10_000);
    const [row]=runtime.approvals.list();
    assert.ok(row?.onceOnly);
    const before=readSourcePermissions(root);
    for(const allowed of [true,false])assert.throws(()=>decideExtensionPermission(root,row.id,allowed),/只能确认本次/);
    assert.deepEqual(readSourcePermissions(root),before);
    runtime.approvals.deny(row.id);
    assert.equal((await waiting).effect,"deny");
  });
});
function request(root: string, capability: CapabilityRequest["capability"] = "net.connect"): CapabilityRequest {
  return { capability, operation: "test", principal: createSystemPrincipal({
    projectId: root, projectPath: root, sessionId: "session", taskId: "task",
    chain: [{ kind: "project", id: root }, source]
  }), resource: { kind: "network", host: "example.invalid", direction: "outbound" } };
}

test("source choices persist, separate projects and owner kinds, and default removes override", () => {
  const a = fixture(), b = fixture();
  setSourcePermission(a, source, "network", "allow");
  assert.equal(getSecurityRuntime(a).broker.authorize(request(a)).effect, "allow");
  assert.equal(getSecurityRuntime(b).broker.authorize(request(b)).effect, "ask");
  assert.equal(getSecurityRuntime(a).broker.authorize({ ...request(a), principal: createSystemPrincipal({ chain: [{kind:"app",id:source.id}] }) }).effect, "ask");
  clearSecurityRuntime(a);
  assert.equal(getSecurityRuntime(a).broker.authorize(request(a)).effect, "allow");
  setSourcePermission(a, source, "network", "deny");
  clearSecurityRuntime(a);
  assert.equal(getSecurityRuntime(a).broker.authorize(request(a)).effect, "deny");
  setSourcePermission(a, source, "network", "default");
  assert.equal(readSourcePermissions(a)["plugin:fixture"], undefined);
  assert.equal(getSecurityRuntime(a).broker.authorize(request(a)).effect, "ask");
  assert.throws(() => writeSourcePermission(a, source, "unknown" as never, "allow"), /无效/);
});

test("explicit source deny beats remembered grants, builtin and trusted bypass", () => {
  const root = fixture(), policy = createDefaultSecurityPolicy();
  policy.approvalMode = "trusted";
  policy.sourcePermissions = { "plugin:fixture": { network: "deny" } };
  const broker = new CapabilityBroker({ policy });
  broker.addGrant(createApprovalGrant(request(root), "project"));
  assert.equal(broker.authorize(markBuiltin(request(root))).effect, "deny");
  policy.sourcePermissions["plugin:fixture"]!.network = "ask";
  broker.setPolicy(policy);
  const fresh = new CapabilityBroker({ policy });
  assert.equal(fresh.authorize(markBuiltin(request(root))).effect, "ask");
});

test("project configuration requires explicit originating extension grants and preserves caller ceilings", () => {
  const root = fixture(), policy = createDefaultSecurityPolicy([root]);
  policy.approvalMode = "trusted";
  const configRequest: CapabilityRequest = { ...request(root), capability: "fs.write",
    resource: { kind: "path", path: join(root, ".pi/settings.json"), access: "write" } };
  assert.equal(evaluateCapabilityRequest(markBuiltin(configRequest), { policy }).effect, "deny");
  setSourcePermission(root, source, "project-config", "allow");
  policy.sourcePermissions = readSourcePermissions(root);
  assert.equal(evaluateCapabilityRequest(configRequest, { policy }).effect, "allow");
  assert.equal(evaluateCapabilityRequest({ ...configRequest, constraints: { projectConfig: false } }, { policy }).effect, "deny");
  assert.equal(evaluateCapabilityRequest({ ...configRequest, constraints: { readOnly: true } }, { policy }).effect, "deny");
  const nested = { ...configRequest, principal: createSystemPrincipal({ projectId: root, projectPath: root,
    chain: [{ kind: "app", id: "origin" }, { kind: "runtime", id: "pinory-runtime" }, source] }) };
  assert.equal(evaluateCapabilityRequest(nested, { policy }).effect, "deny", "calling an Agent cannot shed the App origin");
  setSourcePermission(root, { kind: "app", id: "origin" }, "project-config", "allow");
  policy.sourcePermissions = readSourcePermissions(root);
  assert.equal(evaluateCapabilityRequest(nested, { policy }).effect, "allow");
  const projectLocalState = join(root, ".pi/pinory/app-launches.json");
  assert.equal(evaluateCapabilityRequest({ ...nested, operation: "workspace.delete",
    resource: { kind: "path", path: projectLocalState, access: "write" } }, { policy }).effect, "allow",
  "project-config applies to project-local .pi/pinory data too");
  assert.equal(evaluateCapabilityRequest({ ...nested, operation: "workspace.delete",
    resource: { kind: "path", path: controlDatabaseFile, access: "write" } }, { policy }).effect, "deny",
  "the actual host control database stays outside the project's authorized roots");
  const agent = { ...configRequest, principal: createSystemPrincipal({ projectId: root, projectPath: root,
    chain: [{ kind: "runtime", id: "pinory-runtime" }] }) };
  assert.equal(evaluateCapabilityRequest(agent, { policy }).effect, "allow");
  assert.throws(() => setSourcePermission(root, { kind: "agent", id: "project-agent" }, "project-config", "allow"), /仅适用于/);
  setSourcePermission(root, source, "project-config", "deny");
  policy.sourcePermissions = readSourcePermissions(root);
  assert.equal(evaluateCapabilityRequest(configRequest, { policy }).effect, "deny");
  assert.equal(evaluateCapabilityRequest({ ...nested, operation: "workspace.delete",
    resource: { kind: "path", path: projectLocalState, access: "write" } }, { policy }).effect, "deny");
});

test("allow never bypasses hard boundaries, readonly constraints, roots or dangerous commands", () => {
  const root = fixture(), policy = createDefaultSecurityPolicy([root]);
  policy.sourcePermissions = { "plugin:fixture": { system: "allow", "files-write": "allow", execution: "allow" } };
  const req = request(root);
  assert.equal(evaluateCapabilityRequest({...req,capability:"system.modify"},{policy}).effect,"deny");
  assert.equal(evaluateCapabilityRequest({...req,capability:"fs.write",constraints:{readOnly:true},resource:{kind:"path",path:join(root,"a"),access:"write"}},{policy}).effect,"deny");
  assert.equal(evaluateCapabilityRequest({...req,capability:"fs.write",resource:{kind:"path",path:join(root,"..","other"),access:"write"}},{policy}).effect,"deny");
  assert.equal(evaluateCapabilityRequest({...req,capability:"process.exec",resource:{kind:"command",executable:"sudo",arguments:["command"]}},{policy}).effect,"deny");
});

test("system resources stay read-only even when a source has unrestricted write access", () => {
  const root = fixture(), policy = createDefaultSecurityPolicy();
  policy.approvalMode = "trusted";
  policy.sourcePermissions = { "plugin:fixture": { "files-write": "allow" } };
  const result = evaluateCapabilityRequest({ ...request(root), capability: "fs.write",
    resource: { kind: "path", path: join(resourcesDir, "models.json"), access: "write" },
    constraints: { globalAccess: "write" }
  }, { policy });
  assert.deepEqual({ effect: result.effect, reason: result.reason }, { effect: "deny", reason: "System resources are read-only" });
});

test("switching to ask revokes old grants; new once approval works exactly once", async () => {
  const root = fixture(), runtime = getSecurityRuntime(root), req = request(root);
  runtime.broker.addGrant(createApprovalGrant(req, "project"));
  setSourcePermission(root, source, "network", "ask");
  assert.equal(runtime.broker.authorize(req).effect,"ask");
  assert.ok(runtime.broker.listGrants().every(g=>g.revokedAt));
  const pending = runtime.approvals.request(req);
  runtime.approvals.approve(runtime.approvals.list()[0]!.id, "once");
  assert.equal((await pending).effect,"allow");
  assert.equal(runtime.broker.authorize(req).effect,"ask");
});

test("smart mode queues an explicit source ask, while an out-of-project write stays a hard boundary", async () => {
  const root = fixture(), runtime = getSecurityRuntime(root);
  writeProjectRuntimeSettings(root, { approvalMode: "smart", executionMode: "project-isolated" });
  setSourcePermission(root, source, "network", "ask");
  const pending = authorizeExecutionAsync({ projectDir: root, capability: "network-access", source: "plugin",
    networkHost: "example.invalid", chain: [{ kind: "project", id: root }, source], sessionId: "session" });
  assert.equal(runtime.approvals.list().length, 1);
  runtime.approvals.approve(runtime.approvals.list()[0]!.id, "once");
  await pending;
  await assert.rejects(authorizeExecutionAsync({ projectDir: root, capability: "file-write", source: "pi",
    resource: join(root, "..", "outside.txt") }), /范围/);
  assert.equal(runtime.approvals.list().length, 0);
});

test("permission changes recheck pending requests without letting stale grants authorize them", async () => {
  const root = fixture(), runtime = getSecurityRuntime(root), req = request(root);
  setSourcePermission(root,source,"network","ask");
  const pending = runtime.approvals.request(req);
  setSourcePermission(root,source,"network","deny");
  assert.equal((await pending).effect,"deny");
  assert.equal(runtime.approvals.list().length,0);
});

test("project-scoped sources can cooperate; denied cooperation still blocks accepted task access", async () => {
  const a=fixture(),pa=registerProject(a),pb=createProjectAgent(a,"合作助手","处理事务"),installation=join(a,".pi/apps/fixture-app");
  mkdirSync(installation,{recursive:true});
  writeFileSync(join(installation,"app.json"),JSON.stringify({id:"fixture-app",name:"Cooperation fixture",version:"1.0.0",
    apps:[{id:"main",label:"Cooperation fixture",entry:"index.html",connection:"page",instanceScope:"project"}]}));
  writeFileSync(join(installation,"index.html"),"<!doctype html><title>Fixture</title>");
  const app={kind:"app" as const,id:"fixture-app"},caller={projectId:pa.id,sessionId:"extension:fixture-app",source:app,installation};
  setSourcePermission(a,app,"agent-cooperation","allow");
  let calls=0;
  const manager=new CollaborationManager(join(a,"tasks"),async(task,branch)=>{calls++;manager.checkExecution(task.id,branch.id,a);return "done";});
  const task=await manager.create(caller,{agents:[{agentId:pb.id}]},"project-files","read task");
  await manager.dispatch(task.id,caller,[{key:"one",agentId:pb.id,instruction:"inspect"}]);
  const result=await manager.wait(task.id,caller);
  assert.equal(result.status,"completed",JSON.stringify(result));assert.equal(calls,1);
  setSourcePermission(a,app,"agent-cooperation","deny");
  await assert.rejects(manager.create(caller,{agents:[{agentId:pb.id}]},"denied","read task"),/禁止|撤销/);
});

test("registered Agents cooperate in foreground and background without invitation approvals", async () => {
  const a=fixture(),pa=registerProject(a),pb=createProjectAgent(a,"合作助手","处理事务"),caller={projectId:pa.id,sessionId:"source",source:{kind:"agent" as const,id:"project-agent"}};
  const manager=new CollaborationManager(join(a,"tasks"),async(task,branch)=>{manager.checkExecution(task.id,branch.id,a);return "done";});
  const selection={agents:[{agentId:pb.id}]};
  await withSecurityContext({projectDir:a,background:true,taskId:"background-execution"},async()=>{
    const runtime=getSecurityRuntime(a);assert.equal(runtime.approvals.list().length,0);
    const task=await manager.create(caller,selection,"background","read");
    await withSecurityContext({projectDir:a,taskId:"target-execution"},()=>manager.dispatch(task.id,caller,[{key:"one",agentId:pb.id,instruction:"read"}]));
    const result=await manager.wait(task.id,caller);
    assert.equal(result.status,"completed");
  });
  setSourcePermission(a,caller.source,'agent-cooperation','deny');
  assert.ok(await manager.create(caller,selection,"other-work","read"));
  assert.equal(getSecurityRuntime(a).approvals.deferred().length,0);
});

test("permission discovery and switches use one source of truth without starting credential providers", async () => {
  const root=fixture(),project=registerProject(root);
  const settings=join(root,".pi/settings.json"),data=JSON.parse(readFileSync(settings,"utf8"));
  data.plugins={entries:{"pi-secrets-local":{enabled:false}}};writeFileSync(settings,JSON.stringify(data));
  const server=createServer((req,res)=>void handleWorkspaceApi(req,res,new URL(req.url!,"http://localhost")));
  server.listen(0,"127.0.0.1");await once(server,"listening");
  const origin=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
  try {
    const get=async()=>await(await fetch(origin+"/api/workspace?projectId="+project.id)).json();
    const state=await get();assert.equal("connections" in state,false);
    assert.ok(state.sources.some((s:any)=>s.source.kind==='app'&&s.source.id==='pinory-browser'));
    assert.ok(!state.sources.some((s:any)=>s.source.kind==='plugin'&&s.source.id==='pinory-browser'));
    const agent=state.sources.find((s:any)=>s.source.kind==="agent");
    assert.equal('mode' in agent,false);
    assert.deepEqual(agent.permissions.map((p:any)=>p.category).sort(),
      ['agent-cooperation','agent-use','browser','credentials','execution','external-tools','network'],
      'supported permissions are listed before their first use');
    assert.ok(agent.permissions.some((p:any)=>p.category==='agent-use'));
    for(const category of ['tasks','devices','network-listen','system','extensions'])assert.ok(!agent.permissions.some((p:any)=>p.category===category));
    assert.ok(agent.permissions.some((p:any)=>p.category==="credentials"));
    writeProjectRuntimeSettings(root,{executionMode: "host-unrestricted"});
    assert.equal('mode' in (await get()).sources.find((s:any)=>s.source.kind==="agent"),false);
    writeProjectRuntimeSettings(root,{executionMode: "project-isolated"});
    assert.ok(state.sources.filter((s:any)=>s.source.kind!=='agent').every((s:any)=>s.permissions.some((p:any)=>p.category==='browser')));
    const post=(body:unknown,foreign=false)=>fetch(origin+"/api/workspace",{method:"POST",headers:{"content-type":"application/json",...(foreign?{Origin:"https://foreign.invalid"}:{})},body:JSON.stringify({projectId:project.id,...body as object})});
    const browser={kind:'app' as const,id:'pinory-browser'};
    assert.equal((await post({action:'permissionSetting',source:browser,setting:'browser',allowed:false})).status,400,'browser has no dedicated permission setting');
    assert.equal((await post({action:'permissionSetting',source:browser,setting:'external-tools',allowed:false})).status,200);
    const browserRequest={...request(root),principal:createSystemPrincipal({projectId:root,projectPath:root,chain:[browser]})};
    for(const capability of ['mcp.invoke','browser.control'] as const)
      assert.equal(getSecurityRuntime(root).broker.authorize({...browserRequest,capability}).effect,'deny');
    assert.equal((await post({action:'permissionSetting',source:browser,setting:'external-tools',allowed:true})).status,200);
    for(const capability of ['mcp.invoke','browser.control'] as const)
      assert.equal(getSecurityRuntime(root).broker.authorize({...browserRequest,capability}).effect,'allow');
    assert.equal(getSecurityRuntime(root).broker.authorize({...browserRequest,capability:'secret.use'}).effect,'ask','tool access does not grant credentials');
    assert.equal((await post({action:"permission",source:{kind:"plugin",id:"missing"},category:"network",choice:"allow"})).status,404);
    assert.equal((await post({action:"permission",source:{kind:"plugin",id:"pinory-memory"},category:"system",choice:"allow"})).status,400);
    assert.equal((await post({action:"permission",source:{kind:"agent",id:"project-agent"},category:"network",choice:"deny"},true)).status,403);
    assert.equal((await post({action:"permission",source:{kind:"agent",id:"project-agent"},category:"network",choice:"deny"})).status,200);
    assert.equal(readSourcePermissions(root)["runtime:pinory-runtime"]!.network,"deny");
    const plugin={kind:'plugin' as const,id:'pinory-memory'};
    const runtime=getSecurityRuntime(root),net={...request(root),principal:createSystemPrincipal({projectId:root,projectPath:root,chain:[plugin]})};
    runtime.broker.authorize(net);
    assert.deepEqual(readPermissionUsage(root)['plugin:pinory-memory'],['network']);
    let pluginState=(await get()).sources.find((s:any)=>s.source.kind==='plugin'&&s.source.id===plugin.id);
    assert.equal(pluginState.permissions.find((p:any)=>p.category==='network').allowed,false,'bundled origin does not grant network access');
    assert.equal((await post({action:'permissionSetting',source:plugin,setting:'network',allowed:false})).status,200);
    pluginState=(await get()).sources.find((s:any)=>s.source.kind==='plugin'&&s.source.id===plugin.id);
    assert.equal(pluginState.permissions.find((p:any)=>p.category==='network').allowed,false);
    assert.equal(runtime.broker.authorize(net).effect,'deny');
    assert.equal((await post({action:'permissionSetting',source:plugin,setting:'network',allowed:true})).status,200);
    assert.equal(runtime.broker.authorize(net).effect,'allow');
    assert.equal((await post({action:'permissionSetting',source:plugin,setting:'files',allowed:false})).status,400);
    assert.equal((await post({action:'fileMode',source:plugin,mode:'project'})).status,400);
    assert.equal(pluginState.permissions.some((p:any)=>p.category==='files-read'||p.category==='files-write'),false);
    assert.equal('mode' in pluginState,false);
    const own=join(root,'.pi/data/plugin.pinory-memory');mkdirSync(own,{recursive:true});
    const file={...net,capability:'fs.write' as const,resource:{kind:'path' as const,path:join(own,'a.json')},constraints:{roots:[],extensionStorage:{...plugin,data:{project:own,default:own}}}};
    assert.equal(runtime.broker.authorize(file).effect,'allow','private data remains available');
    assert.equal((await post({action:'permissionSetting',source:plugin,setting:'files',allowed:true})).status,400);
    assert.equal(runtime.broker.authorize({...file,constraints:undefined,resource:{kind:'path',path:join(root,'..','outside.txt')}}).effect,'deny');
    assert.equal((await post({action:'permissionSetting',source:plugin,setting:'unknown',allowed:true})).status,400);
    getSecurityRuntime(root).broker.authorize({...net,capability:'secret.use',resource:{kind:'secret',provider:'vault'}});
    const unavailable=(await get()).sources.find((s:any)=>s.source.kind==='plugin'&&s.source.id===plugin.id).permissions.find((p:any)=>p.category==='credentials');
    assert.equal(unavailable.unavailable,true,'requested permissions remain manageable when service is off');
    data.plugins.entries["pi-secrets-local"].enabled=true;writeFileSync(settings,JSON.stringify(data));
    const enabled=await get(),row=enabled.sources.find((s:any)=>s.source.kind==='plugin'&&s.source.id===plugin.id).permissions.find((p:any)=>p.category==="credentials");
    assert.equal(row.label,"使用受保护的凭据");assert.match(row.description,/不自动解锁/);
    assert.ok(!JSON.stringify(enabled).includes('vaultPassword'));
  } finally {server.closeAllConnections();await new Promise<void>(done=>server.close(()=>done()));}
});

test('first-use extension decisions persist, recheck waiting requests and remain project/source scoped',async()=>{
  const a=fixture(),b=fixture(),runtime=getSecurityRuntime(a),req=request(a);
  const waiting=runtime.approvals.request(req),second=runtime.approvals.request({...req,operation:'another'});
  decideExtensionPermission(a,runtime.approvals.list()[0]!.id,true);
  assert.equal((await waiting).effect,'allow');assert.equal((await second).effect,'allow');
  assert.equal(runtime.approvals.list().length,0);
  clearSecurityRuntime(a);
  assert.equal(getSecurityRuntime(a).broker.authorize(req).effect,'allow');
  assert.deepEqual(readPermissionUsage(a)['plugin:fixture'],['network']);
  assert.equal(getSecurityRuntime(b).broker.authorize(request(b)).effect,'ask');
  assert.equal(getSecurityRuntime(a).broker.authorize({...req,principal:createSystemPrincipal({chain:[{kind:'app',id:'fixture'}]})}).effect,'ask');
  setSourcePermission(a,source,'network','ask');
  const active=getSecurityRuntime(a),denied=active.approvals.request(req);
  decideExtensionPermission(a,active.approvals.list()[0]!.id,false);
  assert.equal((await denied).effect,'deny');
  clearSecurityRuntime(a);
  assert.equal((await getSecurityRuntime(a).approvals.request(req)).effect,'deny','rejection does not prompt again');
});

test('background extension permissions are prepared in foreground; discovery alone grants no authority',async()=>{
  const root=fixture(),pluginDir=join(root,'.pi/extensions/fixture');
  mkdirSync(pluginDir,{recursive:true});
  writeFileSync(join(pluginDir,'plugin.json'),JSON.stringify({id:'fixture',name:'Fixture',version:'1.0.0',entry:'index.ts'}));
  writeFileSync(join(pluginDir,'index.ts'),'export default ()=>{};');
  writeFileSync(join(root,'.pi/settings.json'),JSON.stringify({plugins:{entries:{fixture:{enabled:true}}}}));
  const runtime=getSecurityRuntime(root),req={...request(root),interactive:false};
  assert.equal((await runtime.approvals.request(req,100,undefined,false)).effect,'deny');
  assert.equal(runtime.approvals.list().length,0);
  assert.deepEqual(readPermissionUsage(root)['plugin:fixture'],['network']);
  clearSecurityRuntime(root);
  const restored=getSecurityRuntime(root),deferred=restored.approvals.deferred()[0]!;
  assert.equal(restored.broker.authorize(req).effect,'ask');
  writeFileSync(join(root,'.pi/settings.json'),JSON.stringify({plugins:{entries:{fixture:{enabled:false}}}}));
  assert.throws(()=>decideExtensionPermission(root,deferred.id,true),/已停用、卸载或替换/);
  assert.equal(restored.approvals.deferred().length,1);
  writeFileSync(join(root,'.pi/settings.json'),JSON.stringify({plugins:{entries:{fixture:{enabled:true}}}}));
  decideExtensionPermission(root,deferred.id,true);
  assert.equal(restored.approvals.deferred().length,0);
  assert.equal((await restored.approvals.request(req,100,undefined,false)).effect,'allow');
  assert.throws(()=>decideExtensionPermission(root,'missing',true),/不存在/);
  setSourcePermission(root,source,'network','ask');
  await restored.approvals.request(req,100,undefined,false);
  const stale=restored.approvals.deferred()[0]!;
  assert.ok(!('sources' in stale),'Internal installation bindings are not exposed to the UI');
  writeFileSync(join(pluginDir,'index.ts'),'export default ()=>{ return "replaced"; };');
  assert.throws(()=>restored.approvals.approve(stale.id,'project'),/已停用、卸载或替换/);
  restored.approvals.deny(stale.id);
  const agent={...request(root,'agent.collaborate'),principal:createSystemPrincipal({projectId:root,chain:[{kind:'runtime' as const,id:'pinory-runtime'}]})};
  const pending=restored.approvals.request(agent);
  const id=restored.approvals.list()[0]!.id;
  assert.throws(()=>decideExtensionPermission(root,id,true),/不支持/);
  restored.approvals.deny(id);await pending;
});
