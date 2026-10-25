import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import { appHomeDir } from "../paths.ts";
import { writeProjectRuntimeSettings } from "../project-settings.ts";
import { addProject } from "../project-store.ts";
import { createDefaultSecurityPolicy, evaluateCapabilityRequest } from "./policy.ts";
import { CapabilityBroker, createSystemPrincipal } from "./broker.ts";
import { createApprovalGrant } from "./approval.ts";
import { getSecurityRuntime, clearSecurityRuntime } from "./runtime.ts";
import { setSourcePermission, decideExtensionPermission } from "./permission-settings.ts";
import { readPermissionUsage } from "./permission-usage.ts";
import { writeSourcePermission, readSourcePermissions } from "./source-permissions.ts";
import { markBuiltin } from "../builtin-trust.ts";
import { withSecurityContext } from "./context.ts";
import { CollaborationManager } from "../collaboration.ts";
import { workspaceAccess } from "../workspace-access.ts";
import { handleWorkspaceApi } from "../../server/workspace-api.ts";
import type { CapabilityRequest } from "./types.ts";

function fixture() {
  mkdirSync(appHomeDir, { recursive: true });
  const root = mkdtempSync(join(appHomeDir, "source-permissions-"));
  writeProjectRuntimeSettings(root, { approvalMode: "manual", directoryRestriction: "project" });
  return root;
}
const source = { kind: "plugin" as const, id: "fixture" };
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

test("allow never bypasses hard boundaries, readonly constraints, roots or dangerous commands", () => {
  const root = fixture(), policy = createDefaultSecurityPolicy([root]);
  policy.sourcePermissions = { "plugin:fixture": { system: "allow", "files-write": "allow", execution: "allow" } };
  const req = request(root);
  assert.equal(evaluateCapabilityRequest({...req,capability:"system.modify"},{policy}).effect,"deny");
  assert.equal(evaluateCapabilityRequest({...req,capability:"fs.write",constraints:{readOnly:true},resource:{kind:"path",path:join(root,"a"),access:"write"}},{policy}).effect,"deny");
  assert.equal(evaluateCapabilityRequest({...req,capability:"fs.write",resource:{kind:"path",path:join(root,"..","other"),access:"write"}},{policy}).effect,"deny");
  assert.equal(evaluateCapabilityRequest({...req,capability:"process.exec",resource:{kind:"command",executable:"sudo",arguments:["command"]}},{policy}).effect,"deny");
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

test("permission changes recheck pending requests without letting stale grants authorize them", async () => {
  const root = fixture(), runtime = getSecurityRuntime(root), req = request(root);
  setSourcePermission(root,source,"network","ask");
  const pending = runtime.approvals.request(req);
  setSourcePermission(root,source,"network","deny");
  assert.equal((await pending).effect,"deny");
  assert.equal(runtime.approvals.list().length,0);
});

test("only-own-data sources can cooperate; denied cooperation still blocks accepted task access", async () => {
  const a=fixture(),b=fixture(),pa=addProject(a),pb=addProject(b),installation=join(a,".pi/apps/fixture-app");
  mkdirSync(installation,{recursive:true});
  const manifest=JSON.parse(readFileSync("resources/apps/pinory-files/app.json","utf8"));
  manifest.id="fixture-app";writeFileSync(join(installation,"app.json"),JSON.stringify(manifest));
  mkdirSync(join(installation,"runtime"),{recursive:true});mkdirSync(join(installation,"ui/dist"),{recursive:true});
  writeFileSync(join(installation,"runtime/index.ts"),"export function handleFilesHttp() {}");writeFileSync(join(installation,"runtime/mcp.ts"),"export function handleMcp() {}");writeFileSync(join(installation,"ui/dist/index.html"),"<!doctype html><title>Fixture</title>");
  const app={kind:"app" as const,id:"fixture-app"},caller={projectId:pa.id,sessionId:"extension:fixture-app",source:app,installation};
  workspaceAccess.setFileMode(a,app,"own");setSourcePermission(a,app,"agent-cooperation","allow");
  let calls=0;
  const manager=new CollaborationManager(join(a,"tasks"),async(task,branch)=>{calls++;manager.checkExecution(task.id,branch.id,b);return "done";});
  const task=manager.create(caller,{projects:[{projectId:pb.id,purpose:"read"}]},"own-data","read task");
  const result=await manager.dispatch(task.id,caller,[{key:"one",projectId:pb.id,instruction:"inspect"}]);
  assert.equal(result.status,"completed",JSON.stringify(result));assert.equal(calls,1);assert.equal(workspaceAccess.fileMode(a,app),"own");
  setSourcePermission(a,app,"agent-cooperation","deny");
  assert.throws(()=>manager.create(caller,{projects:[{projectId:pb.id,purpose:"read"}]},"denied","read task",true),/禁止/);
});

test("registered Agents cooperate in foreground and background without invitation approvals", async () => {
  const a=fixture(),b=fixture(),pa=addProject(a),pb=addProject(b),caller={projectId:pa.id,sessionId:"source",source:{kind:"agent" as const,id:"project-agent"}};
  const manager=new CollaborationManager(join(a,"tasks"),async(task,branch)=>{manager.checkExecution(task.id,branch.id,b);return "done";});
  const selection={projects:[{projectId:pb.id,purpose:"read" as const}]};
  await withSecurityContext({projectDir:a,background:true,taskId:"background-execution"},async()=>{
    const runtime=getSecurityRuntime(a);assert.equal(runtime.approvals.list().length,0);
    const task=manager.create(caller,selection,"background","read");
    const result=await withSecurityContext({projectDir:b,taskId:"target-execution"},()=>manager.dispatch(task.id,caller,[{key:"one",projectId:pb.id,instruction:"read"}]));
    assert.equal(result.status,"completed");
  });
  setSourcePermission(a,caller.source,'agent-cooperation','deny');
  assert.ok(manager.create(caller,selection,"other-work","read"));
  assert.equal(getSecurityRuntime(a).approvals.deferred().length,0);
});

test("permission discovery and switches use one source of truth without starting credential providers", async () => {
  const root=fixture(),project=addProject(root);
  const settings=join(root,".pi/settings.json"),data=JSON.parse(readFileSync(settings,"utf8"));
  data.plugins={entries:{"pi-secrets-local":{enabled:false}}};writeFileSync(settings,JSON.stringify(data));
  const server=createServer((req,res)=>void handleWorkspaceApi(req,res,new URL(req.url!,"http://localhost")));
  server.listen(0,"127.0.0.1");await once(server,"listening");
  const origin=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
  try {
    const get=async()=>await(await fetch(origin+"/api/workspace?projectId="+project.id)).json();
    const state=await get();assert.equal("connections" in state,false);
    const agent=state.sources.find((s:any)=>s.source.kind==="agent");
    assert.deepEqual(agent.permissions.map((p:any)=>p.category).sort(),
      ['agent-cooperation','agent-use','browser','credentials','execution','external-tools','files-read','files-write','network'],
      'supported permissions are listed before their first use');
    assert.ok(agent.permissions.some((p:any)=>p.category==='agent-use'));
    for(const category of ['tasks','devices','network-listen','system','extensions'])assert.ok(!agent.permissions.some((p:any)=>p.category===category));
    assert.ok(agent.permissions.some((p:any)=>p.category==="credentials"));
    assert.ok(state.sources.filter((s:any)=>s.source.kind!=='agent').every((s:any)=>s.permissions.some((p:any)=>p.category==='browser')));
    const post=(body:unknown,foreign=false)=>fetch(origin+"/api/workspace",{method:"POST",headers:{"content-type":"application/json",...(foreign?{Origin:"https://foreign.invalid"}:{})},body:JSON.stringify({projectId:project.id,...body as object})});
    assert.equal((await post({action:"permission",source:{kind:"plugin",id:"missing"},category:"network",choice:"allow"})).status,400);
    assert.equal((await post({action:"permission",source:{kind:"plugin",id:"pinory-memory"},category:"system",choice:"allow"})).status,400);
    assert.equal((await post({action:"permission",source:{kind:"agent",id:"project-agent"},category:"network",choice:"deny"},true)).status,400);
    assert.equal((await post({action:"permission",source:{kind:"agent",id:"project-agent"},category:"network",choice:"deny"})).status,200);
    assert.equal(readSourcePermissions(root)["runtime:pinory-runtime"]!.network,"deny");
    const plugin={kind:'plugin' as const,id:'pinory-memory'};
    const runtime=getSecurityRuntime(root),net={...request(root),principal:createSystemPrincipal({projectId:root,projectPath:root,chain:[plugin]})};
    runtime.broker.authorize(net);
    assert.deepEqual(readPermissionUsage(root)['plugin:pinory-memory'],['network']);
    let pluginState=(await get()).sources.find((s:any)=>s.source.kind==='plugin'&&s.source.id===plugin.id);
    assert.equal(pluginState.permissions.find((p:any)=>p.category==='network').allowed,true,'bundled default is reflected');
    assert.equal((await post({action:'permissionSetting',source:plugin,setting:'network',allowed:false})).status,200);
    pluginState=(await get()).sources.find((s:any)=>s.source.kind==='plugin'&&s.source.id===plugin.id);
    assert.equal(pluginState.permissions.find((p:any)=>p.category==='network').allowed,false);
    assert.equal(runtime.broker.authorize(net).effect,'deny');
    assert.equal((await post({action:'permissionSetting',source:plugin,setting:'network',allowed:true})).status,200);
    assert.equal(runtime.broker.authorize(net).effect,'allow');
    assert.equal((await post({action:'permissionSetting',source:plugin,setting:'files',allowed:false})).status,200);
    assert.equal(workspaceAccess.fileMode(root,plugin),'own');
    const own=join(root,'.pi/data/plugin.pinory-memory');mkdirSync(own,{recursive:true});
    const file={...net,capability:'fs.write' as const,resource:{kind:'path' as const,path:join(own,'a.json')},constraints:{roots:[],extensionStorage:{...plugin,data:{project:own,default:own}}}};
    assert.equal(runtime.broker.authorize(file).effect,'allow','private data remains available');
    assert.equal((await post({action:'permissionSetting',source:plugin,setting:'files',allowed:true})).status,200);
    assert.equal(workspaceAccess.fileMode(root,plugin),'follow');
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
  const root=fixture(),runtime=getSecurityRuntime(root),req={...request(root),interactive:false};
  assert.equal((await runtime.approvals.request(req,100,undefined,false)).effect,'deny');
  assert.equal(runtime.approvals.list().length,0);
  assert.deepEqual(readPermissionUsage(root)['plugin:fixture'],['network']);
  clearSecurityRuntime(root);
  const restored=getSecurityRuntime(root),deferred=restored.approvals.deferred()[0]!;
  assert.equal(restored.broker.authorize(req).effect,'ask');
  decideExtensionPermission(root,deferred.id,true);
  assert.equal(restored.approvals.deferred().length,0);
  assert.equal((await restored.approvals.request(req,100,undefined,false)).effect,'allow');
  assert.throws(()=>decideExtensionPermission(root,'missing',true),/不存在/);
  const agent={...request(root,'agent.collaborate'),principal:createSystemPrincipal({projectId:root,chain:[{kind:'runtime' as const,id:'pinory-runtime'}]})};
  const pending=restored.approvals.request(agent);
  const id=restored.approvals.list()[0]!.id;
  assert.throws(()=>decideExtensionPermission(root,id,true),/不支持/);
  restored.approvals.deny(id);await pending;
});
