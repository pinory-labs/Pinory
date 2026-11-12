import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,mkdirSync,writeFileSync,rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { addProject, deleteProject } from './project-store.ts';
import { closeAgentStates } from './agent-state.ts';
import { changeFileSource,listFileSources,manageFileSources,browseFileSource } from './file-source-management.ts';
import { workspaceAccess } from './workspace-access.ts';
import { setShareRecipientDirectory } from './file-source-recipients.ts';
import { createExtensionHostApi } from './extension-host-api.ts';
import { setSourcePermission } from './security/permission-settings.ts';
import { clearSecurityRuntime } from './security/runtime.ts';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { controlPlane } from './control-plane/index.ts';
import { workspaceFiles } from './workspace-files.ts';
import collaborationTools from './pi-extensions/collaboration/index.ts';
import { withSecurityContext } from './security/context.ts';

test('account-bound recipients do not enumerate projects and invitations gate real file access',async t=>{
  const root=mkdtempSync(join(tmpdir(),'pinory-invite-'));
  const paths=['a','b','outsider'].map(name=>join(root,name));paths.forEach(path=>mkdirSync(path));
  const projects=paths.map(path=>addProject(path));
  const old=process.env.PINORY_DEPLOYMENT_KIND;process.env.PINORY_DEPLOYMENT_KIND='cloud';
  t.after(()=>{setShareRecipientDirectory(undefined);if(old===undefined)delete process.env.PINORY_DEPLOYMENT_KIND;else process.env.PINORY_DEPLOYMENT_KIND=old;closeAgentStates();projects.forEach(p=>deleteProject(p.id,'keepData'));rmSync(root,{recursive:true,force:true});});
  writeFileSync(join(paths[0]!,'report.txt'),'original');
  assert.deepEqual(await manageFileSources(paths[0]!,{action:'recipients'}),{kind:'recipients',recipients:[]});
  await assert.rejects(changeFileSource(paths[0]!,{action:'save',name:'report',path:'report.txt',recipients:[{id:'project:'+projects[1]!.id,access:'edit'}]}),/账号共享/);
  setShareRecipientDirectory({async search(){return {recipients:[{id:'account:alice',name:'Alice',kind:'account'}]};},async resolve(_project,id){return id==='account:alice'?{projectId:projects[1]!.id,name:'Alice'}:undefined;}});
  const directory=await manageFileSources(paths[0]!,{action:'recipients'});assert.equal('projects' in directory,false);assert.equal(JSON.stringify(directory).includes(projects[2]!.id),false);
  await changeFileSource(paths[0]!,{action:'save',name:'report',path:'report.txt',recipients:[{id:'account:alice',access:'edit'}]});
  let source=listFileSources(paths[1]!).sources[0]!;assert.equal(source.state,'pending');
  assert.equal(workspaceAccess.sharedAccess(paths[1]!,join(paths[0]!,'report.txt')),undefined);
  assert.throws(()=>workspaceAccess.resolveFileReference(paths[1]!,source.path),/无权访问/);
  await assert.rejects(changeFileSource(paths[2]!,{action:'accept',id:source.id,revision:source.revision}),/邀请不存在/);
  await changeFileSource(paths[1]!,{action:'accept',id:source.id,revision:source.revision});
  await changeFileSource(paths[1]!,{action:'accept',id:source.id,revision:source.revision});
  assert.equal(workspaceAccess.sharedAccess(paths[1]!,join(paths[0]!,'report.txt')),'write');
  source=listFileSources(paths[1]!).sources[0]!;assert.deepEqual(source.recipients,[]);
  await changeFileSource(paths[1]!,{action:'decline',id:source.id,revision:source.revision});
  assert.equal(workspaceAccess.sharedAccess(paths[1]!,join(paths[0]!,'report.txt')),undefined);
  const owned = listFileSources(paths[0]!).sources[0]!;
  await changeFileSource(paths[0]!,{action:'reinvite',id:owned.id,revision:owned.revision,recipientId:'account:alice'});
  assert.equal(listFileSources(paths[1]!).sources[0]!.state,'pending');
  assert.equal(workspaceAccess.sharedAccess(paths[1]!,join(paths[0]!,'report.txt')),undefined);
  const pending=listFileSources(paths[1]!).sources[0]!;
  await changeFileSource(paths[1]!,{action:'accept',id:pending.id,revision:pending.revision});
  assert.equal(workspaceAccess.sharedAccess(paths[1]!,join(paths[0]!,'report.txt')),'write');
  setShareRecipientDirectory({async search(){return {recipients:[{id:'project:'+projects[2]!.id,name:'Leaked',kind:'project'}]};},async resolve(){return undefined;}});
  await assert.rejects(manageFileSources(paths[0]!,{action:'recipients'}),/无效接收者/);
});

test('source metadata and directory browsing use bounded pages without exposing private folders',async t=>{
  const root=mkdtempSync(join(tmpdir(),'pinory-source-page-'));const project=addProject(root);
  t.after(()=>{closeAgentStates();deleteProject(project.id,'keepData');rmSync(root,{recursive:true,force:true});});
  mkdirSync(join(root,'.pi'),{recursive:true});writeFileSync(join(root,'.pi','private.txt'),'private');
  for(let i=0;i<17;i++)writeFileSync(join(root,'item-'+i+'.txt'),String(i));
  const names:string[]=[];let cursor:string|undefined;
  do {const page=await browseFileSource(root,'.',{cursor,limit:3});names.push(...page.entries.map(e=>e.name));cursor=page.nextCursor;}while(cursor);
  assert.equal(names.length,17);assert.equal(new Set(names).size,17);assert.equal(names.includes('.pi'),false);
  await assert.rejects(browseFileSource(root,'.pi'),/系统内部/);
  await assert.rejects(manageFileSources(root,{action:'list',cursor:'NaN'}),/分页无效/);
  const received=await manageFileSources(root,{action:'list',limit:2});assert.equal(received.kind,'sources');
});

test('any extension uses the same sharing grant and save or browse also requires file read', async t => {
  const root=mkdtempSync(join(tmpdir(),'pinory-source-api-')),project=addProject(root);
  const extension=join(root,'.pi/apps/ordinary-app');mkdirSync(extension,{recursive:true});
  writeFileSync(join(extension,'app.json'),JSON.stringify({id:'ordinary-app',name:'Ordinary',
    mcp:{servers:{main:{transport:'streamable-http',protocolVersion:'2026-07-28',url:'http://127.0.0.1:1234/mcp'}}},
    apps:[{id:'main',label:'Main',entry:'index.html',server:'main',resourceUri:'ui://ordinary/main.html',instanceScope:'project'}]}));
  writeFileSync(join(extension,'index.html'),'<html></html>');
  writeFileSync(join(root,'report.txt'),'original');
  t.after(()=>{clearSecurityRuntime(root);closeAgentStates();deleteProject(project.id,'keepData');rmSync(root,{recursive:true,force:true});});
  const owner={kind:'app' as const,id:'ordinary-app'},api=createExtensionHostApi({extensionId:owner.id,extensionKind:owner.kind,cwd:root});
  const tools:any[]=[];collaborationTools({on:()=>()=>{},registerTool:(tool:unknown)=>tools.push(tool)} as never);
  const shareTool=tools.find(tool=>tool.name==='workspace_share');
  const delegated=(input:unknown)=>withSecurityContext({projectDir:root,chain:[owner]},()=>shareTool.execute('delegated-query',input,new AbortController().signal,undefined,{cwd:root}));
  setSourcePermission(root,owner,'file-sharing','deny');
  await assert.rejects(api.files.sources({action:'list'}),/拒绝|禁止|denied/i);
  await assert.rejects(delegated({action:'list'}),/拒绝|禁止|denied/i);
  setSourcePermission(root,owner,'file-sharing','allow');setSourcePermission(root,owner,'files-read','deny');
  assert.equal((await api.files.sources({action:'list'})).kind,'sources');
  assert.ok(await delegated({action:'list'}));
  await assert.rejects(api.files.sources({action:'browse',path:'.'}),/拒绝|禁止|denied/i);
  await assert.rejects(delegated({action:'browse',path:'.'}),/拒绝|禁止|denied/i);
  await assert.rejects(api.files.sources({action:'save',name:'report',path:'report.txt',recipients:[]}),/拒绝|禁止|denied/i);
  setSourcePermission(root,owner,'files-read','allow');
  assert.equal((await api.files.sources({action:'browse',path:'.'})).kind,'browse');
});

test('source display and local change notifications never probe an unavailable registered root', async t => {
  const root=mkdtempSync(join(tmpdir(),'pinory-source-offline-')),project=addProject(root);
  const unavailable=join(root,'unavailable-volume','shared');
  t.after(()=>{t.mock.restoreAll();syncBuiltinESMExports();clearSecurityRuntime(root);closeAgentStates();deleteProject(project.id,'keepData');rmSync(root,{recursive:true,force:true});});
  controlPlane().shares.mutate(root,'offline-source',()=>({id:'offline-source',name:'Offline',path:unavailable,type:'folder',rootIdentity:'offline',revision:1,updatedAt:Date.now(),
    participants:[{projectId:project.id,projectPath:root,access:'edit',state:'accepted'}]}));
  const probes:string[]=[],key=unavailable.replaceAll('\\','/').toLowerCase();
  const exists=fs.existsSync;
  t.mock.method(fs,'existsSync',(path:fs.PathLike)=>{if(String(path).replaceAll('\\','/').toLowerCase().startsWith(key)){probes.push(String(path));return false;}return exists(path);});
  syncBuiltinESMExports();
  const listed=listFileSources(root);
  assert.equal(listed.sources[0]!.path,'unavailable-volume/shared');
  await workspaceFiles(root,{action:'commit',path:'local.txt',text:'ordinary local write'},async()=>{});
  assert.deepEqual(probes,[],'Displaying metadata or notifying a local write must not test another source');
});
