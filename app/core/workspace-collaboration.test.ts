import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, symlinkSync, renameSync, existsSync, truncateSync, rmSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WorkspaceAccessStore, workspaceAccess } from "./workspace-access.ts";
import { AgentWorkLimits } from "./agent-work-limits.ts";
import { CollaborationManager } from "./collaboration.ts";
import { addProject, deleteProject, listProjects } from "./project-store.ts";
import { evaluateExecutionRequest, resolveExecutionContext } from "./execution-policy.ts";
import { withSecurityContext } from "./security/context.ts";
import { workspaceReadPage, assertCooperationFilePath } from "./pi-extensions/collaboration/index.ts";
import { writeProjectRuntimeSettings } from "./project-settings.ts";
import { canonicalPath } from "./security/resources.ts";
import { workspaceFiles } from "./workspace-files.ts";
import { fileVersion } from "../../resources/extension-runtime/server-files.ts";
import { extensionDataPath } from "../../resources/extension-runtime/extension-data.ts";
import { projectSessionDir, projectSessionTrashDir } from './paths.ts';
import { archiveCooperationSession, archiveSessionFile } from './session-deletion.ts';
import { flushSecurityAuditLogs } from "./security/audit.ts";

const fixtureRoots: string[] = [];
const fixtureProjects = new Set<string>();
after(async () => {
  await flushSecurityAuditLogs();
  for (const id of fixtureProjects) if (listProjects().some(project => project.id === id)) deleteProject(id, "keepData");
  for (const root of fixtureRoots) rmSync(root, { recursive: true, force: true });
});

function registerProject(path: string) {
  const project = addProject(path);
  fixtureProjects.add(project.id);
  return project;
}
function fixture(){const root=mkdtempSync(join(tmpdir(),"pinory-workspace-test-"));fixtureRoots.push(root);const a=join(root,"a"),b=join(root,"b"),shared=join(root,"shared");for(const path of [a,b,shared])mkdirSync(path,{recursive:true});return{root,a,b,shared};}

test("malformed sharing records are rejected",()=>{
  const f=fixture(),file=join(f.root,"permissions.json");
  for(const resources of [null,{},"invalid"]){
    writeFileSync(file,JSON.stringify({resources}));
    const store=new WorkspaceAccessStore(file);
    assert.throws(()=>store.list(f.a),/共享设置无效/);
  }
});

test("shared mount planning validates one fresh snapshot per operation", async t => {
  const f = fixture(), child = join(f.shared, "child");
  mkdirSync(child);
  const store = new WorkspaceAccessStore(join(f.root, "permissions.json"));
  await store.save(f.a, { name: "parent", path: f.shared, participants: [{ projectId: "a", projectPath: f.a, access: "edit" }] });
  const childShare = await store.save(f.a, { name: "child", path: child, participants: [{ projectId: "a", projectPath: f.a, access: "read" }] });
  const list = t.mock.method(store, "list");
  const mounts = store.mounts(f.a);
  assert.equal(list.mock.callCount(), 1, "mount planning must not rescan all projects for each share");
  assert.ok(mounts.every(mount => mount.access === "write"), "a nested read grant cannot narrow an existing edit grant");
  list.mock.resetCalls();
  assert.equal(store.roots(f.a, true).length, 2);
  assert.equal(list.mock.callCount(), 1);
  const childMount = mounts.find(mount => mount.source === child)!;
  list.mock.resetCalls();
  assert.equal(store.hostPathFromMount(f.a, childMount.target)?.access, "write");
  assert.equal(list.mock.callCount(), 1, "translation and authorization use the same snapshot");
  assert.equal(store.mounts(f.b).length, 0, "other projects cannot borrow the snapshot");
  await store.remove(f.a, childShare.id, childShare.revision);
  const parent = store.list(f.a)[0]!;
  await store.remove(f.a, parent.id, parent.revision);
  assert.equal(store.hostPathFromMount(f.a, childMount.target), undefined, "a later operation observes revocation");
});

test("shares grant only the selected original and enforce latest purpose and own-data ceilings",async()=>{
  const f=fixture(),file=join(f.shared,"document.txt");writeFileSync(file,"base");
  const store=new WorkspaceAccessStore(join(f.root,"permissions.json"));
  let resource=await store.save(f.a,{name:"one",path:file,participants:[{projectId:"a",projectPath:f.a,access:"read"}]});
  assert.equal(store.sharedAccess(f.a,file),"read");assert.equal(store.sharedAccess(f.b,file),undefined);assert.equal(store.sharedAccess(f.a,join(f.shared,"sibling.txt")),undefined);
  await assert.rejects(store.save(f.a,{...resource,revision:0,name:"changed"}),/变化/);
  await store.remove(f.a,resource.id,resource.revision);assert.equal(store.sharedAccess(f.a,file),undefined);
  const projectA=registerProject(f.a),projectB=registerProject(f.b);writeProjectRuntimeSettings(f.a,{executionMode: "project-isolated",approvalMode:"trusted"});
  resource=await workspaceAccess.save(f.a,{name:"shared",path:f.shared,participants:[{projectId:projectA.id,projectPath:f.a,access:"read"},{projectId:projectB.id,projectPath:f.b,access:"edit"}]});
  assert.ok(existsSync(join(f.a,".pi","pinory","workspace-access.json")));
  assert.equal(existsSync(join(f.b,".pi","pinory","workspace-access.json")),false);
  assert.equal(workspaceAccess.list(f.b).some(item=>item.id===resource.id),true);
  await assert.rejects(workspaceAccess.save(f.b,resource),/来源项目管理/);
  const request={projectDir:f.a,source:"pi" as const,capability:"file-read" as const,operation:"test",resource:file};
  assert.equal(evaluateExecutionRequest(request).effect,"allow");assert.equal(evaluateExecutionRequest({...request,capability:"file-write"}).effect,"deny");
  const sharedPrivate=join(f.shared,".pi","secret.txt");mkdirSync(join(f.shared,".pi"),{recursive:true});writeFileSync(sharedPrivate,"private");
  assert.equal(evaluateExecutionRequest({...request,resource:sharedPrivate}).effect,"allow","a project-level grant covers every file inside the selected shared directory");
  const readLocations=await workspaceFiles(f.a,{action:"locations"}) as {locations:Array<{path:string;access:string}>};assert.equal(readLocations.locations.find(l=>l.path===`pinory-share://${resource.id}/`)?.access,"read");
  const constrainedLocations=await withSecurityContext({projectDir:f.a,constraints:{readOnly:true}},()=>workspaceFiles(f.a,{action:"locations"})) as {locations:Array<{access:string}>};assert.ok(constrainedLocations.locations.every(l=>l.access==='read'));
  assert.equal(evaluateExecutionRequest({...request,source:"plugin",extensionId:"sample",extensionKind:"plugin"}).effect,"allow");
  resource=await workspaceAccess.save(f.a,{...resource,participants:resource.participants.map(p=>({...p,access:"edit"}))});
  assert.equal(evaluateExecutionRequest({...request,capability:"file-write"}).effect,"allow");
  await workspaceAccess.remove(f.a,resource.id,resource.revision);assert.equal(evaluateExecutionRequest(request).effect,"deny");
});
test("isolated runners get stable shared mount targets with the widest current grant",async()=>{
  const f=fixture(),file=join(f.shared,"mount.txt");writeFileSync(file,"shared");
  const store=new WorkspaceAccessStore(join(f.root,"mounts.json"));
  const resource=await store.save(f.a,{name:"mount",path:file,participants:[{projectId:"a",projectPath:f.a,access:"read"}]});
  const first=store.mounts(f.a);
  assert.equal(first.length,1);assert.equal(first[0]!.access,"read");assert.match(first[0]!.target,/^\/pinory\/shared\/[a-f0-9]{24}$/);
  assert.deepEqual(store.hostPathFromMount(f.a, first[0]!.target), { path: file, access: "read" });
  const updated=await store.save(f.a,{...resource,participants:[{projectId:"a",projectPath:f.a,access:"edit"}]});
  const second=store.mounts(f.a);
  assert.deepEqual(second.map(({source,target,access})=>({source,target,access})),[{source:file,target:first[0]!.target,access:"write"}]);
  assert.deepEqual(store.hostPathFromMount(f.a, `${first[0]!.target}/nested`), undefined);
  assert.equal(updated.revision,2);
});
test("share changes update future task snapshots without mutating an in-flight mount snapshot", async () => {
  const f=fixture(),file=join(f.shared,"snapshot.txt");writeFileSync(file,"shared");
  const store=new WorkspaceAccessStore(join(f.root,"snapshot.json"));
  const resource=await store.save(f.a,{name:"snapshot",path:file,participants:[{projectId:"a",projectPath:f.a,access:"read"}]});
  const inFlight=store.mounts(f.a);
  await store.remove(f.a,resource.id,resource.revision);
  assert.equal(store.mounts(f.a).length,0,"new tasks observe the revoked grant");
  assert.equal(inFlight.length,1,"already-started tasks keep their immutable mount snapshot until they finish");
  assert.equal(inFlight[0]!.source,file);
});
test("extension file references are stable across modes and recheck project grants per request", async t => {
  const f = fixture(), file = join(f.shared, "report.csv"), outside = join(f.root, "unshared.txt");
  writeFileSync(file, "report"); writeFileSync(outside, "outside");
  const store = new WorkspaceAccessStore(join(f.root, "references.json"));
  const grant = await store.save(f.a, { name: "reports", path: f.shared, participants: [
    { projectId: "source", projectPath: f.a, access: "edit" }, { projectId: "consumer", projectPath: f.b, access: "read" }
  ] });
  const selectedPrivateFile = join(f.shared, ".pi", "explicitly-shared.json");
  mkdirSync(join(f.shared, ".pi"), { recursive: true }); writeFileSync(selectedPrivateFile, "selected by source owner");
  for (const kind of ["app", "plugin", "skill"] as const) {
    const id = kind === "skill" ? "sample-skill" : `sample-${kind}`;
    const identity = { extensionId: id, extensionKind: kind, extensionDataScopes: ["project"] as const, extensionInstallationScope: "project" as const };
    const refs = store.fileReferenceContext(f.b, identity);
    const shareRef = `pinory-share://${grant.id}/report.csv`;
    const privateShareRef = `pinory-share://${grant.id}/.pi/explicitly-shared.json`;
    const dataFile = join(extensionDataPath(f.b, id, kind), "state.json");
    assert.equal(refs.reference(join(f.b, "notes.txt")), "notes.txt");
    assert.equal(refs.reference(file), shareRef);
    assert.equal(canonicalPath(refs.resolve(shareRef)), canonicalPath(file));
    assert.equal(refs.reference(selectedPrivateFile), privateShareRef);
    assert.equal(canonicalPath(refs.resolve(privateShareRef)), canonicalPath(selectedPrivateFile));
    assert.equal(refs.reference(dataFile), `pinory-data://${kind}/${encodeURIComponent(id)}/project/state.json`);
    assert.throws(() => refs.resolve(outside), /当前项目、自己的数据目录或已授权的共享位置/);
    assert.throws(() => refs.resolve(`pinory-data://${kind}/other/project/state.json`), /不属于当前扩展/);
  }
  const list = t.mock.method(store, "list");
  const batch = store.fileReferenceContext(f.b, { extensionId: "batch", extensionKind: "app" });
  for (let index = 0; index < 25; index++) batch.reference(join(f.shared, "report.csv"));
  assert.equal(list.mock.callCount(), 1, "a directory response uses one current grant snapshot");
  list.mock.restore();

  const shareRef = `pinory-share://${grant.id}/report.csv`;
  await store.remove(f.a, grant.id, grant.revision);
  assert.throws(() => store.fileReferenceContext(f.b).resolve(shareRef), /已失效或当前项目无权访问/);
});
test("unavailable, replaced and linked share roots never expand access",async()=>{
  const f=fixture(),store=new WorkspaceAccessStore(join(f.root,"permissions.json"));
  await store.save(f.a,{name:"folder",path:f.shared,participants:[{projectId:"a",projectPath:f.a,access:"edit"}]});
  renameSync(f.shared,f.shared+"-old");writeFileSync(f.shared,"now a file");assert.equal(store.sharedAccess(f.a,f.shared),undefined);
  const linked=join(f.root,"linked");symlinkSync(f.b,linked,"junction");await assert.rejects(store.save(f.a,{name:"link",path:linked,participants:[{projectId:"a",projectPath:f.a,access:"edit"}]}));
  const privateDir=join(f.a,".pi","data");mkdirSync(privateDir,{recursive:true});
  await store.save(f.a,{name:"explicit private share",path:privateDir,participants:[{projectId:"b",projectPath:f.b,access:"read"}]});
  assert.equal(store.sharedAccess(f.b,privateDir),"read","an owner-selected share exposes exactly the selected path to the recipient project");
});
test("replacing a shared folder with another folder does not preserve its grant",async()=>{
  const f=fixture(),store=new WorkspaceAccessStore(join(f.root,"permissions.json"));
  await store.save(f.a,{name:"folder",path:f.shared,participants:[{projectId:"a",projectPath:f.a,access:"edit"}]});
  renameSync(f.shared,f.shared+"-old");mkdirSync(f.shared);writeFileSync(join(f.shared,"new.txt"),"private");
  assert.equal(store.sharedAccess(f.a,join(f.shared,"new.txt")),undefined);
});
test("an own-data ancestor cannot borrow another extension's private data",()=>{
  const f=fixture();writeProjectRuntimeSettings(f.a,{executionMode: "project-isolated",approvalMode:"trusted"});
  const root=join(f.a,".pi","data","plugin.inner");mkdirSync(root,{recursive:true});
  const request={projectDir:f.a,source:"plugin" as const,capability:"file-read" as const,resource:join(root,"one.txt"),extensionId:"inner",extensionKind:"plugin" as const,directoryRoot:root,chain:[{kind:"plugin" as const,id:"outer"},{kind:"plugin" as const,id:"inner"}]};
  assert.equal(evaluateExecutionRequest(request).effect,"deny");
  const inherited=withSecurityContext({projectDir:f.a,constraints:{readOnly:true},chain:[{kind:"project",id:f.a}]},()=>resolveExecutionContext({...request,capability:"file-write" as const}));
  assert.equal(evaluateExecutionRequest(inherited).effect,"deny");
});
test("recursive project mutation includes .pi while read-only tasks and project roots stay protected",async()=>{
  const f=fixture(),folder=join(f.a,"business"),privateDir=join(folder,".pi");mkdirSync(privateDir,{recursive:true});writeFileSync(join(folder,"keep.txt"),"original");writeFileSync(join(privateDir,"secret"),"private");writeProjectRuntimeSettings(f.a,{approvalMode:"trusted"});
  await assert.rejects(withSecurityContext({ projectDir: f.a, constraints: { readOnly: true } }, () => workspaceFiles(f.a,{action:"delete",path:folder})),/只允许读取|只读/);
  assert.equal(readFileSync(join(folder,"keep.txt"),"utf8"),"original");
  await workspaceFiles(f.a,{action:"delete",path:folder});
  assert.equal(existsSync(folder),false);
  await assert.rejects(workspaceFiles(f.a,{action:"delete",path:f.a}),/根目录/);
});
test("large tool file reads page without dropping Unicode or returning the full document",()=>{
  const text="abc你好🙂".repeat(8000);let offset=0,restored="";
  while(offset<text.length){const page=workspaceReadPage({text,version:"v1"},offset) as {text:string;nextOffset:number;complete:boolean};assert.ok(page.text.length<text.length);assert.ok(page.nextOffset>offset);assert.ok(!/[\uD800-\uDBFF]$/.test(page.text));restored+=page.text;offset=page.nextOffset;}
  assert.equal(restored,text);
});
test("host collaboration tickets bind installation and message; cancellation releases dependency waiters",async()=>{
  const f=fixture(),a=registerProject(f.a),b=registerProject(f.b),caller={projectId:a.id,sessionId:"source",source:{kind:"agent" as const,id:"project-agent"}};
  let firstStarted!:()=>void;const started=new Promise<void>(r=>firstStarted=r);
  const manager=new CollaborationManager(join(f.root,"tasks"),async(_task,branch,_prompt,signal)=>{firstStarted();await new Promise<void>((_r,reject)=>{signal.addEventListener('abort',()=>reject(signal.reason),{once:true});});return branch.key;});
  const selection={projects:[{projectId:b.id,purpose:"read" as const}]};const ticket=manager.prepare(caller,selection);
  await assert.rejects(manager.createPrepared({...caller,sessionId:"other"},ticket.grantId,"message","work"),/失效/);
  const task=await manager.createPrepared(caller,ticket.grantId,"message","work");
  await assert.rejects(manager.createPrepared(caller,ticket.grantId,"another","work"),/失效/);
  const work=manager.dispatch(task.id,caller,[{key:"one",projectId:b.id,instruction:"read"},{key:"two",projectId:b.id,instruction:"read",dependsOn:["one"]}]);
  await started;manager.cancel(task.id);await work;
  assert.ok(manager.read(task.id).branches.every(b=>b.status==='cancelled'));
});
test("large tool directory listings page intact instead of flooding the model context",()=>{
  const entries=Array.from({length:700},(_,i)=>({name:`document-${i}.md`,path:`folder-${i}/`+'long-name-'.repeat(30)+'.md'}));
  const restored:unknown[]=[];let offset=0;
  while(offset<entries.length){const page=workspaceReadPage({entries,truncated:false},offset) as {entries:unknown[];nextOffset:number;complete:boolean};assert.ok(page.entries.length<=100);assert.ok(page.entries.length>0);assert.ok(page.nextOffset>offset);restored.push(...page.entries);offset=page.nextOffset;}
  assert.deepEqual(restored,entries);
});
test("concurrent host commits reject a stale writer and preserve the winning original",async()=>{
  const f=fixture(),file=join(f.a,"one.txt");writeFileSync(file,"base");writeProjectRuntimeSettings(f.a,{approvalMode:"trusted"});const version=fileVersion(Buffer.from("base"));
  const results=await Promise.allSettled([workspaceFiles(f.a,{action:"commit",path:file,text:"writer-a",expectedVersion:version}),workspaceFiles(f.a,{action:"commit",path:file,text:"writer-b",expectedVersion:version})]);
  assert.equal(results.filter(r=>r.status==="fulfilled").length,1);assert.equal(readFileSync(file,"utf8"),"writer-a");assert.equal(results.filter(r=>r.status==="rejected").length,1);
});
test("Agent slots skip a saturated project and release aborted waiters",async()=>{
  const limiter=new AgentWorkLimits(2,1),signal=new AbortController(),a=await limiter.acquire("a",signal.signal);const queued=new AbortController();const second=limiter.acquire("a",queued.signal);const rejected=assert.rejects(second);const b=await limiter.acquire("b",signal.signal);assert.deepEqual(limiter.status(),{running:2,queued:1});queued.abort();await rejected;b();a();a();assert.deepEqual(limiter.status(),{running:0,queued:0});
});
test("collaboration batches are idempotent, respect dependencies and paginate artifacts losslessly",async()=>{
  const f=fixture(),a=registerProject(f.a),b=registerProject(f.b),calls:string[]=[];const full="abc你好🙂".repeat(6000);
  const manager=new CollaborationManager(join(f.root,"tasks"),async(_task,branch,prompt,_signal,usage)=>{calls.push(branch.key);if(branch.key==="second")assert.match(prompt,/前置结果/);usage({input:10,output:5,cacheRead:20,cacheWrite:0,cost:0,requests:1});return full;});
  const caller={projectId:a.id,sessionId:"source-session",source:{kind:"agent" as const,id:"project-agent"}},selection={projects:[{projectId:b.id,purpose:"read" as const}]};
  writeProjectRuntimeSettings(f.a,{approvalMode:"manual"});
  assert.ok(await manager.create(caller,selection,"message","work"),'registered Agents cooperate without invitation approval');
  const task=await manager.create(caller,selection,"message","work",true);assert.equal((await manager.create(caller,selection,"message","work",true)).id,task.id);assert.equal(manager.list().length,1);
  const assignments=[{key:"first",projectId:b.id,instruction:"inspect"},{key:"second",projectId:b.id,instruction:"check",dependsOn:["first"]}];
  const result=await manager.dispatch(task.id,caller,assignments);assert.equal(result.status,"completed");await manager.dispatch(task.id,caller,assignments);assert.deepEqual(calls,["first","second"]);
  const saved=manager.read(task.id);assert.equal(saved.branches.reduce((sum,v)=>sum+v.usage.requests,0),2);assert.notEqual(saved.branches[0]!.sessionId,caller.sessionId);
  let offset=0,restored="";for(let i=0;i<100;i++){const page=manager.artifact(task.id,saved.branches[0]!.id,offset);restored+=page.text;if(page.complete)break;assert.ok(page.nextOffset>offset);offset=page.nextOffset;}assert.equal(restored,full);
  assert.throws(()=>manager.assertCaller(saved,{...caller,sessionId:"another"}),/来源/);
});
test("stopping cooperation revokes execution and restart does not replay work",async()=>{
  const f=fixture(),a=registerProject(f.a),b=registerProject(f.b),caller={projectId:a.id,sessionId:"session",source:{kind:"agent" as const,id:"project-agent"}};
  const manager=new CollaborationManager(join(f.root,"tasks"),async(task,branch)=>{manager.checkExecution(task.id,branch.id,f.b);manager.cancel(task.id);assert.throws(()=>manager.checkExecution(task.id,branch.id,f.b),/停止|身份/);throw new Error("stopped");});
  const task=await manager.create(caller,{projects:[{projectId:b.id,purpose:"read"}]},"message","work",true);await manager.dispatch(task.id,caller,[{key:"one",projectId:b.id,instruction:"read"}]);assert.equal(manager.read(task.id).status,"cancelled");
  const path=join(f.root,"tasks",task.id+".json"),interrupted=manager.read(task.id);interrupted.status="running";interrupted.branches[0]!.status="running";writeFileSync(path,JSON.stringify(interrupted));
  const restarted=new CollaborationManager(join(f.root,"tasks"),async()=>{throw new Error("must not run");});assert.equal(restarted.read(task.id).branches[0]!.status,"needs_attention");
});

test("corrupt collaboration records do not prevent recovery of intact work",async()=>{
  const f=fixture(),a=registerProject(f.a),b=registerProject(f.b),directory=join(f.root,"tasks");
  const manager=new CollaborationManager(directory,async()=>"unused"),caller={projectId:a.id,sessionId:"source",source:{kind:"agent" as const,id:"project-agent"}};
  const task=await manager.create(caller,{projects:[{projectId:b.id,purpose:"read"}]},"valid","work",true);
  const corrupt=join(directory,randomUUID()+".json");writeFileSync(corrupt,"{broken");
  const restarted=new CollaborationManager(directory,async()=>"must not replay");
  assert.deepEqual(restarted.list().map(t=>t.id),[task.id]);assert.equal(readFileSync(corrupt,"utf8"),"{broken");
});

test("history and artifact budgets evict finished records and retain unfinished work",async()=>{
  const f=fixture(),a=registerProject(f.a),b=registerProject(f.b),directory=join(f.root,"tasks");
  const manager=new CollaborationManager(directory,async()=>"result"),caller={projectId:a.id,sessionId:"source",source:{kind:"agent" as const,id:"project-agent"}},selection={projects:[{projectId:b.id,purpose:"read" as const}]};
  const old=await manager.create(caller,selection,"old","old work",true);await manager.dispatch(old.id,caller,[{key:"old",projectId:b.id,instruction:"read"}]);
  const finished=manager.read(old.id),artifact=join(directory,finished.branches[0]!.id+".txt");
  const pending=await manager.create(caller,selection,"pending","unfinished",true);
  truncateSync(artifact,128*1024*1024);
  const current=await manager.create(caller,selection,"current","current work",true);await manager.dispatch(current.id,caller,[{key:"now",projectId:b.id,instruction:"read"}]);
  assert.equal(manager.read(current.id).status,"completed");assert.ok(existsSync(join(directory,pending.id+".json")));assert.equal(existsSync(join(directory,old.id+".json")),false);assert.equal(existsSync(artifact),false);
  const seed=manager.read(current.id);
  for(let i=0;i<254;i++){const id=randomUUID();writeFileSync(join(directory,id+".json"),JSON.stringify({...seed,id,branches:[],createdAt:100+i,updatedAt:100+i}));}
  assert.equal(manager.list().length,256);
  const added=await manager.create(caller,selection,"overflow","new work",true);
  assert.equal(manager.list().length,256);assert.ok(manager.read(added.id));assert.ok(manager.read(pending.id));assert.equal(manager.list().filter(t=>t.status==='preparing').length,2);
});

test('follow-ups reuse one participant session and dependency batches keep a shared original intact',async()=>{
  const f=fixture(),c=join(f.root,'c');mkdirSync(c);const a=registerProject(f.a),b=registerProject(f.b),pc=registerProject(c);
  for(const path of [f.a,f.b,c])writeProjectRuntimeSettings(path,{approvalMode:'trusted',executionMode: 'project-isolated'});
  const file=join(f.a,'new-essay.txt');writeFileSync(file,'Title\n');const caller={projectId:a.id,sessionId:'main',source:{kind:'agent' as const,id:'project-agent'}};
  const sessions:string[]=[],order:string[]=[];
  const manager=new CollaborationManager(join(f.root,'tasks'),async(task,branch,prompt)=>{
    order.push(branch.key);sessions.push(branch.sessionId);assert.ok(prompt.includes(JSON.stringify(file)));
    manager.checkExecution(task.id,branch.id,branch.projectId===b.id?f.b:c);
    const project=branch.projectId===b.id?f.b:c;
    const original=await workspaceFiles(project,{action:'read',path:file}) as {text:string;version:string};
    await workspaceFiles(project,{action:'commit',path:file,text:original.text+branch.key+'\n',expectedVersion:original.version});return branch.key;
  });
  const task=await manager.create(caller,{projects:[{projectId:b.id,purpose:'edit'},{projectId:pc.id,purpose:'edit'}]},'essay','write opening then closing');
  const result=await manager.dispatch(task.id,caller,[{key:'closing',projectId:pc.id,instruction:'append closing',resources:[file],dependsOn:['opening']},{key:'opening',projectId:b.id,instruction:'append opening',resources:[file]}]);
  assert.equal(result.status,'completed',JSON.stringify(result));assert.deepEqual(order,['opening','closing']);assert.equal(readFileSync(file,'utf8'),'Title\nopening\nclosing\n');
  await Promise.all([manager.dispatch(task.id,caller,[{key:'follow-one',projectId:b.id,instruction:'follow up',resources:[file]}]),manager.dispatch(task.id,caller,[{key:'follow-two',projectId:b.id,instruction:'follow up',resources:[file]}])]);
  assert.equal(new Set(manager.read(task.id).branches.filter(x=>x.projectId===b.id).map(x=>x.sessionId)).size,1);
  assert.equal(readFileSync(file,'utf8'),'Title\nopening\nclosing\nfollow-one\nfollow-two\n');
  const archived:string[]=[];await manager.remove(task.id,async id=>{archived.push(id);});
  assert.equal(new Set(archived).size,2);assert.equal(workspaceAccess.sharedAccess(f.b,file),undefined);assert.ok(existsSync(file));assert.equal(existsSync(join(f.b,'new-essay.txt')),false);
});

test('collaboration shares a created folder as the same writable source tree',async()=>{
  const f=fixture(),a=registerProject(f.a),b=registerProject(f.b),folder=join(f.a,'shared-work'),nested=join(folder,'notes');
  writeProjectRuntimeSettings(f.a,{approvalMode:'trusted',executionMode:'project-isolated'});
  mkdirSync(nested,{recursive:true});writeFileSync(join(nested,'brief.md'),'brief');
  const caller={projectId:a.id,sessionId:'main',source:{kind:'agent' as const,id:'project-agent'}};
  const manager=new CollaborationManager(join(f.root,'tasks'),async(_task,branch)=>{
    assert.equal(workspaceAccess.sharedAccess(f.b,folder),'write');
    const listing=await workspaceFiles(f.b,{action:'list',path:folder}) as {entries:Array<{name:string}>};
    assert.deepEqual(listing.entries.map(entry=>entry.name),['notes']);
    await workspaceFiles(f.b,{action:'commit',path:join(folder,'result.md'),text:'from participant'});
    await workspaceFiles(f.b,{action:'mkdir',path:join(folder,'output')});
    manager.checkExecution(task.id,branch.id,f.b);
    return 'updated the shared folder';
  });
  const task=await manager.create(caller,{projects:[{projectId:b.id,purpose:'edit'}]},'folder-share','prepare shared work');
  await manager.dispatch(task.id,caller,[{key:'write-folder',projectId:b.id,instruction:'write into the shared folder',resources:[folder]}]);
  assert.equal(readFileSync(join(folder,'result.md'),'utf8'),'from participant');
  assert.ok(existsSync(join(folder,'output')));
  assert.deepEqual(manager.read(task.id).branches[0]!.resources,[folder]);
  await manager.remove(task.id,async()=>{});
  assert.equal(workspaceAccess.sharedAccess(f.b,folder),undefined);
  assert.equal(readFileSync(join(folder,'result.md'),'utf8'),'from participant','revoking a grant does not delete the original');
});

test('cooperation delivery rejects project roots, private state, nested private directories and outside paths',async()=>{
  const f=fixture(),a=registerProject(f.a),b=registerProject(f.b);writeProjectRuntimeSettings(f.a,{approvalMode:'trusted',executionMode: 'project-isolated'});
  const secret=join(f.a,'.pi','settings.json'),outside=join(f.shared,'outside.txt');writeFileSync(outside,'private');
  const unsafeFolder=join(f.a,'folder-with-state');mkdirSync(join(unsafeFolder,'.pi'),{recursive:true});writeFileSync(join(unsafeFolder,'.pi','secret.json'),'private');
  const manager=new CollaborationManager(join(f.root,'tasks'),async()=>{throw new Error('must not execute');}),caller={projectId:a.id,sessionId:'main',source:{kind:'agent' as const,id:'project-agent'}};
  const task=await manager.create(caller,{projects:[{projectId:b.id,purpose:'edit'}]},'unsafe','inspect');
  for(const path of [f.a,secret,unsafeFolder,outside])await assert.rejects(manager.dispatch(task.id,caller,[{key:'bad',projectId:b.id,instruction:'use',resources:[path]}]));
  assert.equal(workspaceAccess.list(f.b).some(r=>r.collaborationTaskId===task.id),false);assert.equal(manager.read(task.id).branches.length,0);
  assert.throws(()=>withSecurityContext({projectDir:f.b,collaborationTaskId:task.id},()=>assertCooperationFilePath('same-name.txt')),/绝对路径/);
  assert.doesNotThrow(()=>assertCooperationFilePath('ordinary-project-file.txt'));
});

test('a rejected assignment batch cannot leave a new original delivered',async()=>{
  const f=fixture(),a=registerProject(f.a),b=registerProject(f.b),file=join(f.a,'new.txt');writeFileSync(file,'original');
  writeProjectRuntimeSettings(f.a,{approvalMode:'trusted',executionMode: 'project-isolated'});
  const calls:string[]=[],manager=new CollaborationManager(join(f.root,'tasks'),async(_task,branch)=>{calls.push(branch.key);return 'done';});
  const caller={projectId:a.id,sessionId:'main',source:{kind:'agent' as const,id:'project-agent'}},task=await manager.create(caller,{projects:[{projectId:b.id,purpose:'edit'}]},'atomic','work');
  await manager.dispatch(task.id,caller,[{key:'existing',projectId:b.id,instruction:'original instruction'}]);
  await assert.rejects(manager.dispatch(task.id,caller,[{key:'new',projectId:b.id,instruction:'edit',resources:[file]},{key:'existing',projectId:b.id,instruction:'rewritten instruction'}]),/不能用重连改写/);
  assert.equal(workspaceAccess.sharedAccess(f.b,file),undefined);assert.equal(manager.read(task.id).branches.length,1);assert.deepEqual(calls,['existing']);
});

test('delivery batches are atomic and deleting delivery preserves a permanent share',async()=>{
  const f=fixture(),file=join(f.a,'one.txt'),secret=join(f.a,'.pi','private.txt');writeFileSync(file,'original');mkdirSync(join(f.a,'.pi'));writeFileSync(secret,'private');
  const store=new WorkspaceAccessStore(join(f.root,'permissions.json')),participants=[{projectId:'b',projectPath:f.b,access:'read' as const}];
  await store.save(f.a,{name:'permanent',path:file,participants});const before=store.list(f.a);
  await assert.rejects(store.deliverFiles('task',[{path:file,participants:[{...participants[0]!,access:'edit'}]},{path:secret,participants}],f.a),/内部|私有/);
  assert.deepEqual(store.list(),before);assert.equal(store.sharedAccess(f.b,file),'read');
  await store.deliverFiles('task',[{path:file,participants:[{...participants[0]!,access:'edit'}]}],f.a);assert.equal(store.sharedAccess(f.b,file),'write');
  await store.removeDeliveries('task',f.a);assert.deepEqual(store.list(f.a),before);assert.equal(store.sharedAccess(f.b,file),'read');assert.equal(readFileSync(file,'utf8'),'original');
});

test('session archival preserves child history and tolerates unrelated damaged headers',async t=>{
  const root=mkdtempSync(join(tmpdir(),'pinory-session-archive-')),project=join(root,'project'),sessionDir=projectSessionDir(project);t.after(()=>rmSync(root,{recursive:true,force:true}));mkdirSync(sessionDir,{recursive:true});const id=randomUUID(),file=join(sessionDir,`fixture_${id}.jsonl`),child=join(sessionDir,`fixture_${randomUUID()}.jsonl`),damaged=join(sessionDir,`fixture_${randomUUID()}.jsonl`),parent=join(sessionDir,`fixture_${randomUUID()}.jsonl`);
  writeFileSync(file,JSON.stringify({type:'session',id,parentSession:parent})+'\n');
  writeFileSync(child,JSON.stringify({type:'session',id:randomUUID(),parentSession:file})+'\n');writeFileSync(damaged,'null\n');
  const archived=await archiveSessionFile(id,file);assert.ok(existsSync(archived));assert.equal(existsSync(file),false);
  assert.equal(JSON.parse(readFileSync(child,'utf8').split('\n')[0]!).parentSession,file);assert.equal(readFileSync(damaged,'utf8'),'null\n');
});

test('delete waits for aborted work and cannot resurrect records or duplicate session deletion',async()=>{
  const f=fixture(),a=registerProject(f.a),b=registerProject(f.b);let started!:()=>void,finished=false;const running=new Promise<void>(r=>started=r);
  const manager=new CollaborationManager(join(f.root,'tasks'),async(_t,_b,_p,signal)=>{started();await new Promise<void>(resolve=>signal.addEventListener('abort',()=>{setTimeout(()=>{finished=true;resolve();},10);},{once:true}));return 'aborted result';});
  const caller={projectId:a.id,sessionId:'source',source:{kind:'agent' as const,id:'project-agent'}},task=await manager.create(caller,{projects:[{projectId:b.id,purpose:'read'}]},'delete','work');
  const dispatch=manager.dispatch(task.id,caller,[{key:'one',projectId:b.id,instruction:'work'}]);await running;
  const removed:string[]=[];await manager.remove(task.id,async id=>{assert.ok(finished);removed.push(id);});await dispatch;
  assert.equal(removed.length,1);assert.equal(manager.list().length,0);assert.equal(existsSync(join(f.root,'tasks',task.id+'.json')),false);
});

test('cooperation deletion archives only its own sessions and preserves main chat, originals and other shares',async()=>{
  const f=fixture(),a=registerProject(f.a),b=registerProject(f.b),manager=new CollaborationManager(join(f.root,'tasks'),async()=> 'done');
  const caller={projectId:a.id,sessionId:randomUUID(),source:{kind:'agent' as const,id:'project-agent'}},task=await manager.create(caller,{projects:[{projectId:b.id,purpose:'read'}]},'archive','work');
  await manager.dispatch(task.id,caller,[{key:'one',projectId:b.id,instruction:'read'},{key:'two',projectId:b.id,instruction:'read'}]);
  const targetSessions=projectSessionDir(f.b),mainSessions=projectSessionDir(f.a),branch=manager.read(task.id).branches[0]!;mkdirSync(targetSessions,{recursive:true});mkdirSync(mainSessions,{recursive:true});const owned=join(targetSessions,`fixture_${branch.sessionId}.jsonl`),main=join(mainSessions,`fixture_${caller.sessionId}.jsonl`);
  const header=(id:string)=>({type:'session',version:3,id,timestamp:new Date().toISOString(),cwd:f.b});
  writeFileSync(main,JSON.stringify(header(caller.sessionId))+'\n');
  writeFileSync(owned,[header(branch.sessionId),{type:'custom',id:'ownership',parentId:null,timestamp:new Date().toISOString(),customType:'pinory.collaboration',data:{taskId:task.id}}].map(x=>JSON.stringify(x)).join('\n')+'\n');
  await assert.rejects(archiveCooperationSession(caller.sessionId,task.id,f.a),/不属于/);
  await manager.remove(task.id,(sessionId,taskId,projectId)=>archiveCooperationSession(sessionId,taskId,projectId===b.id?f.b:f.a));assert.equal(existsSync(owned),false);assert.equal(existsSync(join(projectSessionTrashDir(f.b),`fixture_${branch.sessionId}.jsonl`)),true);assert.ok(existsSync(main));
});
