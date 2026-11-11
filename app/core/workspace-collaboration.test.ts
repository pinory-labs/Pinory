import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, symlinkSync, renameSync, existsSync, rmSync, statSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WorkspaceAccessStore, workspaceAccess } from "./workspace-access.ts";
import { AgentWorkLimits } from "./agent-work-limits.ts";
import { addProject, deleteProject, listProjects } from "./project-store.ts";
import { evaluateExecutionRequest, resolveExecutionContext } from "./execution-policy.ts";
import { withSecurityContext } from "./security/context.ts";
import { workspaceReadPage } from "./pi-extensions/collaboration/index.ts";
import { writeProjectRuntimeSettings } from "./project-settings.ts";
import { canonicalPath } from "./security/resources.ts";
import { workspaceFiles } from "./workspace-files.ts";
import { nativeFilesystem, type NativeFileInput } from './security/native-filesystem.ts';
import { fileVersion } from "../../resources/extension-runtime/server-files.ts";
import { extensionDataPath } from "../../resources/extension-runtime/extension-data.ts";
import { projectSessionDir } from './paths.ts';
import { archiveSessionFile } from './session-deletion.ts';
import { flushSecurityAuditLogs } from "./security/audit.ts";

import { closeAgentStates } from "./agent-state.ts";
import { openControlPlane } from "./control-plane/index.ts";

const fixtureRoots: string[] = [];
const fixtureDatabases: ReturnType<typeof openControlPlane>[] = [];
const fixtureProjects = new Set<string>();
after(async () => {
  await nativeFilesystem.close();
  await flushSecurityAuditLogs();
  closeAgentStates();
  for (const plane of fixtureDatabases) plane.database.close();
  for (const id of fixtureProjects) if (listProjects().some(project => project.id === id)) deleteProject(id, "keepData");
  for (const root of fixtureRoots) rmSync(root, { recursive: true, force: true });
});

test('workspace list continues an owner-bound native cursor and checks current grants before each page', async () => {
  const f = fixture(), owner = registerProject(f.a), receiver = registerProject(f.b);
  writeProjectRuntimeSettings(f.b, { executionMode: 'project-isolated', approvalMode: 'trusted' });
  for (let i = 0; i < 15; i++) writeFileSync(join(f.shared, 'page-' + i + '.txt'), String(i));
  const source = await saveAccepted(workspaceAccess, f.a, { name: 'Paged source', path: f.shared, participants: [
    { projectId: owner.id, projectPath: f.a, access: 'edit' }, { projectId: receiver.id, projectPath: f.b, access: 'read' }
  ] });
  const path = 'pinory-share://' + source.id + '/';
  type Page = { entries: { path: string; name: string }[]; nextCursor?: string };
  const identity = { source: 'plugin' as const, extensionKind: 'plugin' as const, extensionId: 'cursor-consumer' };
  const first = await workspaceFiles(f.b, { action: 'list', path, limit: 4 }, async () => {}, identity) as Page;
  assert.equal(first.entries.length, 4); assert.ok(first.nextCursor);
  await assert.rejects(workspaceFiles(f.b, { action: 'list', path, limit: 4, cursor: first.nextCursor }, async () => {}, { ...identity, extensionId: 'other-consumer' }), { code: 'DIRECTORY_CURSOR_EXPIRED' });
  const second = await workspaceFiles(f.b, { action: 'list', path, limit: 4, cursor: first.nextCursor }, async () => {}, identity) as Page;
  assert.equal(new Set([...first.entries, ...second.entries].map(entry => entry.path)).size, 8);
  await workspaceAccess.remove(f.a, source.id, source.revision);
  await assert.rejects(workspaceFiles(f.b, { action: 'list', path, limit: 4, cursor: second.nextCursor }, async () => {}, identity), /已失效或当前项目无权访问/);
});

test('a directory read cannot return outside-project results after execution mode changes', async () => {
  const f = fixture(); registerProject(f.b);
  writeFileSync(join(f.shared, 'outside.txt'), 'outside');
  writeProjectRuntimeSettings(f.b, { executionMode: 'host-unrestricted', approvalMode: 'trusted' });
  await assert.rejects(workspaceFiles(f.b, { action: 'list', path: f.shared }, async () => {
    writeProjectRuntimeSettings(f.b, { executionMode: 'project-isolated', approvalMode: 'trusted' });
  }), /超出当前项目|共享|范围/);
});

test('single-entry metadata uses the selected shared original and enforces current grants', async () => {
  const f=fixture(), owner=registerProject(f.a), receiver=registerProject(f.b);
  writeProjectRuntimeSettings(f.b,{executionMode:'project-isolated',approvalMode:'trusted'});
  writeFileSync(join(f.shared,'target.txt'),'original');
  const source=await saveAccepted(workspaceAccess,f.a,{name:'Source',path:f.shared,participants:[
    {projectId:owner.id,projectPath:f.a,access:'edit'},{projectId:receiver.id,projectPath:f.b,access:'read'}
  ]});
  const path='pinory-share://'+source.id+'/target.txt';
  const result=await workspaceFiles(f.b,{action:'stat',path},async()=>{});
  assert.deepEqual(result,{path,name:'target.txt',directory:false,size:8,modifiedAt:statSync(join(f.shared,'target.txt')).mtime.toISOString(),canWrite:false,canDelete:false});
  await workspaceAccess.remove(f.a,source.id,source.revision);
  await assert.rejects(workspaceFiles(f.b,{action:'stat',path},async()=>{}),/已失效|无权/);
});

function registerProject(path: string) {
  const project = addProject(path);
  fixtureProjects.add(project.id);
  return project;
}

test('Core suppresses file bytes when the grant is revoked while native reading yields', async t => {
  const f = fixture(), owner = registerProject(f.a), receiver = registerProject(f.b);
  writeProjectRuntimeSettings(f.b, { executionMode: 'project-isolated', approvalMode: 'trusted' });
  writeFileSync(join(f.shared, 'private.txt'), 'do not return after revocation');
  const source = await saveAccepted(workspaceAccess, f.a, { name: 'Read source', path: f.shared, participants: [
    { projectId: owner.id, projectPath: f.a, access: 'edit' }, { projectId: receiver.id, projectPath: f.b, access: 'read' }
  ] });
  const read = nativeFilesystem.readFile.bind(nativeFilesystem);
  t.mock.method(nativeFilesystem, 'readFile', async (input: NativeFileInput) => {
    const result = await read(input);
    await workspaceAccess.remove(f.a, source.id, source.revision);
    return result;
  });
  await assert.rejects(workspaceFiles(f.b, { action: 'readBinary', path: 'pinory-share://' + source.id + '/private.txt' }, async () => {}), /已失效|无权|撤销/);
});

test('Core suppresses file bytes when execution switches to isolation during a read', async t => {
  const f = fixture(); registerProject(f.b);
  writeFileSync(join(f.shared, 'outside.txt'), 'outside');
  writeProjectRuntimeSettings(f.b, { executionMode: 'host-unrestricted', approvalMode: 'trusted' });
  const read = nativeFilesystem.readFile.bind(nativeFilesystem);
  t.mock.method(nativeFilesystem, 'readFile', async (input: NativeFileInput) => {
    const result = await read(input);
    writeProjectRuntimeSettings(f.b, { executionMode: 'project-isolated', approvalMode: 'trusted' });
    return result;
  });
  await assert.rejects(workspaceFiles(f.b, { action: 'read', path: join(f.shared, 'outside.txt') }, async () => {}), /超出当前项目|共享|范围/);
});
function fixture(){const root=mkdtempSync(join(tmpdir(),"pinory-workspace-test-"));fixtureRoots.push(root);const a=join(root,"a"),b=join(root,"b"),shared=join(root,"shared");for(const path of [a,b,shared])mkdirSync(path,{recursive:true});return{root,a,b,shared};}

function isolatedStore(f: ReturnType<typeof fixture>) {
  const plane = openControlPlane(":memory:");
  fixtureDatabases.push(plane);
  for (const id of ["a", "b"] as const) plane.projects.create({ id, path: f[id], name: id, summary: "", executionMode: "project-isolated" });
  return new WorkspaceAccessStore(plane.shares);
}

test("invalid sharing participants roll back the entire change", async () => {
  const f = fixture(), store = isolatedStore(f);
  await assert.rejects(saveAccepted(store,f.a, {name:"invalid",path:f.shared,participants:[{projectId:"missing",projectPath:f.b,access:"read"}]}), /参与项目/);
  assert.deepEqual(store.list(), []);
});

test("an unavailable shared source does not prevent location enumeration or reading local files", async () => {
  const f = fixture(), a = registerProject(f.a), b = registerProject(f.b);
  writeProjectRuntimeSettings(f.b, { executionMode: "project-isolated", approvalMode: "trusted" });
  writeFileSync(join(f.b, "local.txt"), "local remains available");
  const share = await saveAccepted(workspaceAccess,f.a, { name: "offline source", path: f.shared, participants: [{ projectId: b.id, projectPath: f.b, access: "read" }] });
  renameSync(f.shared, join(f.root, "temporarily-unavailable"));
  const locations = await workspaceFiles(f.b, { action: "locations" }) as any;
  assert.equal(locations.locations.find((item: any) => item.id === share.id)?.availability, "unchecked");
  const local = await workspaceFiles(f.b, { action: "read", path: "local.txt" }) as any;
  assert.equal(local.text, "local remains available");
  await assert.rejects(workspaceFiles(f.b, { action: "list", path: `pinory-share://${share.id}/` }));
  assert.ok(a.id);
});

test("shared references use the Core file service and never become process paths", async t => {
  const f = fixture(), child = join(f.shared, "child");
  mkdirSync(child);
  const store = isolatedStore(f);
  await saveAccepted(store,f.a, { name: "parent", path: f.shared, participants: [{ projectId: "a", projectPath: f.a, access: "edit" }] });
  const childShare = await saveAccepted(store,f.a, { name: "child", path: child, participants: [{ projectId: "a", projectPath: f.a, access: "read" }] });
  const list = t.mock.method(store, "list");
  const childReference = store.fileReferenceContext(f.a).reference(join(child, "item.txt"));
  assert.equal(list.mock.callCount(), 1, "one reference view reads the current grant snapshot once");
  assert.equal(childReference, `pinory-share://${childShare.id}/item.txt`);
  list.mock.resetCalls();
  assert.equal(store.roots(f.a, true).length, 1);
  assert.equal(list.mock.callCount(), 1);
  assert.equal(store.fileReferenceContext(f.b).reference(join(child, "item.txt")), join(child, "item.txt").replaceAll("\\", "/"));
  await store.remove(f.a, childShare.id, childShare.revision);
  const parent = store.list(f.a)[0]!;
  await store.remove(f.a, parent.id, parent.revision);
  assert.throws(() => store.fileReferenceContext(f.a).resolve(childReference), /已失效或当前项目无权访问/);
});

test("shares grant only the selected original and enforce latest purpose and own-data ceilings",async()=>{
  const f=fixture(),file=join(f.shared,"document.txt");writeFileSync(file,"base");
  const store=isolatedStore(f);
  let resource=await saveAccepted(store,f.a,{name:"one",path:file,participants:[{projectId:"a",projectPath:f.a,access:"read"}]});
  assert.equal(store.sharedAccess(f.a,file),"read");assert.equal(store.sharedAccess(f.b,file),undefined);assert.equal(store.sharedAccess(f.a,join(f.shared,"sibling.txt")),undefined);
  await assert.rejects(saveAccepted(store,f.a,{...resource,revision:0,name:"changed"}),/变化/);
  await store.remove(f.a,resource.id,resource.revision);assert.equal(store.sharedAccess(f.a,file),undefined);
  const projectA=registerProject(f.a),projectB=registerProject(f.b);writeProjectRuntimeSettings(f.a,{executionMode: "project-isolated",approvalMode:"trusted"});
  resource=await saveAccepted(workspaceAccess,f.a,{name:"shared",path:f.shared,participants:[{projectId:projectA.id,projectPath:f.a,access:"read"},{projectId:projectB.id,projectPath:f.b,access:"edit"}]});
  assert.equal(existsSync(join(f.a,".pi","pinory","workspace-access.json")),false);
  assert.equal(existsSync(join(f.b,".pi","pinory","workspace-access.json")),false);
  assert.equal(workspaceAccess.list(f.b).some(item=>item.id===resource.id),true);
  await assert.rejects(saveAccepted(workspaceAccess,f.b,resource),/来源项目管理/);
  const request={projectDir:f.a,source:"pi" as const,capability:"file-read" as const,operation:"test",resource:file};
  assert.equal(evaluateExecutionRequest(request).effect,"allow");assert.equal(evaluateExecutionRequest({...request,capability:"file-write"}).effect,"deny");
  const sharedPrivate=join(f.shared,".pi","secret.txt");mkdirSync(join(f.shared,".pi"),{recursive:true});writeFileSync(sharedPrivate,"private");
  assert.equal(evaluateExecutionRequest({...request,resource:sharedPrivate}).effect,"allow","a project-level grant covers every file inside the selected shared directory");
  const readLocations=await workspaceFiles(f.a,{action:"locations"}) as {locations:Array<{path:string;access:string}>};assert.equal(readLocations.locations.find(l=>l.path===`pinory-share://${resource.id}/`)?.access,"read");
  const constrainedLocations=await withSecurityContext({projectDir:f.a,constraints:{readOnly:true}},()=>workspaceFiles(f.a,{action:"locations"})) as {locations:Array<{access:string}>};assert.ok(constrainedLocations.locations.every(l=>l.access==='read'));
  assert.equal(evaluateExecutionRequest({...request,source:"plugin",extensionId:"sample",extensionKind:"plugin"}).effect,"allow");
  resource=await saveAccepted(workspaceAccess,f.a,{...resource,participants:resource.participants.map(p=>({...p,access:"edit"}))});
  assert.equal(evaluateExecutionRequest({...request,capability:"file-write"}).effect,"allow");
  await workspaceAccess.remove(f.a,resource.id,resource.revision);assert.equal(evaluateExecutionRequest(request).effect,"deny");
});
test("shared references stay stable while current permissions remain Core-owned",async()=>{
  const f=fixture(),file=join(f.shared,"mount.txt");writeFileSync(file,"shared");
  const store=isolatedStore(f);
  const resource=await saveAccepted(store,f.a,{name:"mount",path:file,participants:[{projectId:"a",projectPath:f.a,access:"read"}]});
  const reference=store.fileReferenceContext(f.a).reference(file);
  assert.equal(reference,`pinory-share://${resource.id}/`);
  assert.equal(store.sharedAccess(f.a,file),"read");
  const updated=await saveAccepted(store,f.a,{...resource,participants:[{projectId:"a",projectPath:f.a,access:"edit"}]});
  assert.equal(canonicalPath(store.fileReferenceContext(f.a).resolve(reference)),canonicalPath(file));
  assert.equal(store.sharedAccess(f.a,file),"write");
  assert.equal(updated.revision,2);
});
test("Core file operations read and update shared originals through stable references",async()=>{
  const f=fixture(),owner=registerProject(f.a),receiver=registerProject(f.b),file=join(f.shared,"report.txt");
  writeFileSync(file,"original");
  writeProjectRuntimeSettings(f.b,{executionMode:"project-isolated",approvalMode:"trusted"});
  const resource=await saveAccepted(workspaceAccess,f.a,{name:"shared work",path:f.shared,participants:[
    {projectId:owner.id,projectPath:f.a,access:"edit"},{projectId:receiver.id,projectPath:f.b,access:"edit"}
  ]});
  const rootRef=`pinory-share://${resource.id}/`,fileRef=`pinory-share://${resource.id}/report.txt`,authorize=async()=>{};
  try {
    const page=await workspaceFiles(f.b,{action:"list",path:rootRef},authorize,{source:"pi"}) as {entries:Array<{path:string}>};
    assert.ok(page.entries.some(entry=>entry.path===fileRef));
    const current=await workspaceFiles(f.b,{action:"read",path:fileRef},authorize,{source:"pi"}) as {text:string;version:string};
    assert.equal(current.text,"original");
    await workspaceFiles(f.b,{action:"commit",path:fileRef,text:"updated",expectedVersion:current.version},authorize,{source:"pi"});
    assert.equal(readFileSync(file,"utf8"),"updated","commits modify the source file directly");
    const createdRef=`pinory-share://${resource.id}/created.txt`;
    await workspaceFiles(f.b,{action:"commit",path:createdRef,text:"new"},authorize,{source:"pi"});
    assert.equal(readFileSync(join(f.shared,"created.txt"),"utf8"),"new");
    await workspaceFiles(f.b,{action:"delete",path:createdRef},authorize,{source:"pi"});
    assert.equal(existsSync(join(f.shared,"created.txt")),false);
  } finally {
    await workspaceAccess.remove(f.a,resource.id,resource.revision);
    for(const path of [f.a,f.b]){const project=listProjects().find(item=>item.path===path);if(project)await deleteProject(project.id,"keepData");}
  }
});
test("share revocation is checked again when a stable reference is used", async () => {
  const f=fixture(),file=join(f.shared,"snapshot.txt");writeFileSync(file,"shared");
  const store=isolatedStore(f);
  const resource=await saveAccepted(store,f.a,{name:"snapshot",path:file,participants:[{projectId:"a",projectPath:f.a,access:"read"}]});
  const reference=store.fileReferenceContext(f.a).reference(file);
  await store.remove(f.a,resource.id,resource.revision);
  assert.throws(()=>store.fileReferenceContext(f.a).resolve(reference),/已失效或当前项目无权访问/);
});
test("extension file references are stable across modes and recheck project grants per request", async t => {
  const f = fixture(), file = join(f.shared, "report.csv"), outside = join(f.root, "unshared.txt");
  writeFileSync(file, "report"); writeFileSync(outside, "outside");
  const store = isolatedStore(f);
  const grant = await saveAccepted(store,f.a, { name: "reports", path: f.shared, participants: [
    { projectId: "a", projectPath: f.a, access: "edit" }, { projectId: "b", projectPath: f.b, access: "read" }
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
  const f=fixture(),store=isolatedStore(f);
  await saveAccepted(store,f.a,{name:"folder",path:f.shared,participants:[{projectId:"a",projectPath:f.a,access:"edit"}]});
  renameSync(f.shared,f.shared+"-old");writeFileSync(f.shared,"now a file");assert.equal(store.sharedAccess(f.a,f.shared),undefined);
  const linked=join(f.root,"linked");symlinkSync(f.b,linked,"junction");await assert.rejects(saveAccepted(store,f.a,{name:"link",path:linked,participants:[{projectId:"a",projectPath:f.a,access:"edit"}]}));
  const privateDir=join(f.a,".pi","data");mkdirSync(privateDir,{recursive:true});
  await saveAccepted(store,f.a,{name:"explicit private share",path:privateDir,participants:[{projectId:"b",projectPath:f.b,access:"read"}]});
  assert.equal(store.sharedAccess(f.b,privateDir),"read","an owner-selected share exposes exactly the selected path to the recipient project");
});
test("replacing a shared folder with another folder does not preserve its grant",async()=>{
  const f=fixture(),store=isolatedStore(f);
  await saveAccepted(store,f.a,{name:"folder",path:f.shared,participants:[{projectId:"a",projectPath:f.a,access:"edit"}]});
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
test("large tool directory listings page intact instead of flooding the model context",()=>{
  const entries=Array.from({length:700},(_,i)=>({name:`document-${i}.md`,path:`folder-${i}/`+'long-name-'.repeat(30)+'.md'}));
  const restored:unknown[]=[];let offset=0;
  while(offset<entries.length){const page=workspaceReadPage({entries,truncated:false},offset) as {entries:unknown[];nextOffset:number;complete:boolean};assert.ok(page.entries.length<=100);assert.ok(page.entries.length>0);assert.ok(page.nextOffset>offset);restored.push(...page.entries);offset=page.nextOffset;}
  assert.deepEqual(restored,entries);
});
test("Agent slots skip a saturated project and release aborted waiters",async()=>{
  const limiter=new AgentWorkLimits(2,1),signal=new AbortController(),a=await limiter.acquire("a",signal.signal);const queued=new AbortController();const second=limiter.acquire("a",queued.signal);const rejected=assert.rejects(second);const b=await limiter.acquire("b",signal.signal);assert.deepEqual(limiter.status(),{running:2,queued:1});queued.abort();await rejected;b();a();a();assert.deepEqual(limiter.status(),{running:0,queued:0});
});
test("concurrent host commits reject a stale writer and preserve the winning original",async()=>{
  const f=fixture(),file=join(f.a,"one.txt");writeFileSync(file,"base");writeProjectRuntimeSettings(f.a,{approvalMode:"trusted"});const version=fileVersion(Buffer.from("base"));
  const results=await Promise.allSettled([workspaceFiles(f.a,{action:"commit",path:file,text:"writer-a",expectedVersion:version}),workspaceFiles(f.a,{action:"commit",path:file,text:"writer-b",expectedVersion:version})]);
  assert.equal(results.filter(r=>r.status==="fulfilled").length,1);assert.equal(readFileSync(file,"utf8"),"writer-a");assert.equal(results.filter(r=>r.status==="rejected").length,1);
});


test('session archival preserves child history and tolerates unrelated damaged headers',async t=>{
  const root=mkdtempSync(join(tmpdir(),'pinory-session-archive-')),project=join(root,'project'),sessionDir=projectSessionDir(project);t.after(()=>rmSync(root,{recursive:true,force:true}));mkdirSync(sessionDir,{recursive:true});const id=randomUUID(),file=join(sessionDir,`fixture_${id}.jsonl`),child=join(sessionDir,`fixture_${randomUUID()}.jsonl`),damaged=join(sessionDir,`fixture_${randomUUID()}.jsonl`),parent=join(sessionDir,`fixture_${randomUUID()}.jsonl`);
  writeFileSync(file,JSON.stringify({type:'session',id,parentSession:parent})+'\n');
  writeFileSync(child,JSON.stringify({type:'session',id:randomUUID(),parentSession:file})+'\n');writeFileSync(damaged,'null\n');
  const archived=await archiveSessionFile(id,file);assert.ok(existsSync(archived));assert.equal(existsSync(file),false);
  assert.equal(JSON.parse(readFileSync(child,'utf8').split('\n')[0]!).parentSession,file);assert.equal(readFileSync(damaged,'utf8'),'null\n');
});

test('list and search return current write hints but old hints cannot survive revocation as authority', async () => {
  const f = fixture(), owner = registerProject(f.a), receiver = registerProject(f.b);
  const file = join(f.shared, 'hints.txt'); writeFileSync(file, 'original');
  writeProjectRuntimeSettings(f.b, { executionMode: 'project-isolated', approvalMode: 'trusted' });
  const source = await saveAccepted(workspaceAccess, f.a, { name: 'Hints', path: f.shared,
    participants: [{ projectId: owner.id, projectPath: f.a, access: 'edit' }, { projectId: receiver.id, projectPath: f.b, access: 'edit' }] });
  const path = 'pinory-share://' + source.id + '/';
  const first = await workspaceFiles(f.b, { action: 'list', path }) as { canWrite: boolean; entries: Array<{ path: string; name: string; canWrite: boolean; canDelete: boolean }> };
  assert.equal(first.canWrite, true);
  const hint = first.entries.find(entry => entry.name === 'hints.txt')!; assert.equal(hint.canWrite, true); assert.equal(hint.canDelete, true);
  const readonly = await withSecurityContext({ projectDir: f.b, constraints: { readOnly: true } },
    () => workspaceFiles(f.b, { action: 'search', path, query: 'hints' })) as { entries: Array<{ canWrite: boolean; canDelete: boolean }> };
  assert.equal(readonly.entries.length, 1); assert.equal(readonly.entries[0]!.canWrite, false); assert.equal(readonly.entries[0]!.canDelete, false);
  await workspaceAccess.respond(f.b, source.id, source.revision, 'declined');
  await assert.rejects(workspaceFiles(f.b, { action: 'commit', path: hint.path, text: 'unexpected' }), /已失效或当前项目无权访问/);
  assert.equal(readFileSync(file, 'utf8'), 'original');
});

test('shared search traverses authorized directories in one scoped reader and retains no cursor on truncation', async () => {
  const f = fixture(), owner = registerProject(f.a), receiver = registerProject(f.b);
  writeProjectRuntimeSettings(f.b, { executionMode: 'project-isolated', approvalMode: 'trusted' });
  mkdirSync(join(f.shared, 'nested')); mkdirSync(join(f.shared, 'node_modules'));
  writeFileSync(join(f.shared, 'nested', 'needle.txt'), 'nested');
  writeFileSync(join(f.shared, 'node_modules', 'needle-ignored.txt'), 'ignored');
  const source = await saveAccepted(workspaceAccess, f.a, { name: 'Search', path: f.shared, participants: [
    { projectId: owner.id, projectPath: f.a, access: 'edit' }, { projectId: receiver.id, projectPath: f.b, access: 'read' }
  ] });
  const cursorsBefore = nativeFilesystem.status().cursors;
  const result = await workspaceFiles(f.b, { action: 'search', path: 'pinory-share://' + source.id + '/', query: 'needle', limit: 1 }) as { entries: Array<{ name: string; canWrite: boolean }>; truncated: boolean };
  assert.deepEqual(result.entries.map(entry => entry.name), ['needle.txt']);
  assert.equal(result.entries[0]!.canWrite, false); assert.equal(result.truncated, true);
  assert.equal(nativeFilesystem.status().cursors, cursorsBefore);
});

async function saveAccepted(store: WorkspaceAccessStore, owner: string, input: Parameters<WorkspaceAccessStore['save']>[1]) {
  let saved=await store.save(owner,input);
  for(const member of saved.participants){
    if(member.state==='pending'){
      await store.respond(member.projectPath,saved.id,saved.revision,'accepted');
      saved=store.owned(owner).find(item=>item.id===saved.id)!;
    }
  }
  return saved;
}
