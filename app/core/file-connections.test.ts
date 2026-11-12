import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { addProject, deleteProject } from './project-store.ts';
import { closeAgentStates } from './agent-state.ts';
import { manageFileSources } from './file-source-management.ts';
import { findFileConnection,listFileConnections,connectionMetadata,connectionLocations,setFileConnectionCredentialResolver,invalidateFileConnectionCredentials } from './file-connections.ts';
import { connectionFileRequest,connectionNativePath } from './file-connection-execution.ts';
import { writeProjectRuntimeSettings } from './project-settings.ts';
import { createSharedFileReference } from '../../resources/extension-runtime/file-references.mjs';

test('connections persist project-scoped metadata without network probes and reject stale changes',async t=>{
  const root=mkdtempSync(join(tmpdir(),'pinory-connections-')),project=addProject(root);
  t.after(()=>{closeAgentStates();deleteProject(project.id,'keepData');rmSync(root,{recursive:true,force:true});});
  writeProjectRuntimeSettings(root,{executionMode:'project-isolated'});
  const input={action:'connect' as const,name:'NAS',url:'https://unreachable.invalid/documents',access:'read' as const,credentialRef:{source:'provider' as const,provider:'local',id:'vault-record'}};
  await manageFileSources(root,input);await manageFileSources(root,input);
  const [saved]=listFileConnections(root);assert.ok(saved);assert.equal(listFileConnections(root).length,1);
  assert.equal(saved.url,'https://unreachable.invalid/documents/');
  assert.equal(findFileConnection(root,createSharedFileReference(saved.id,''))?.revision,1);
  const result=await manageFileSources(root,{action:'list',limit:1});assert.equal(result.kind,'sources');if(result.kind==='sources'){assert.equal(result.sources.length,1);assert.equal(result.sources[0]?.providerId,'webdav');assert.equal(result.canConnect,true);}
  await assert.rejects(manageFileSources(root,{...input,id:saved.id,revision:0,name:'Changed'}),/已变化/);
  await assert.rejects(manageFileSources(root,{...input,url:'https://user:secret@example.com/'}),/账号密码/);
  await manageFileSources(root,{...input,id:saved.id,revision:1,name:'资料'});assert.equal(findFileConnection(root,saved.id)?.revision,2);
  await manageFileSources(root,{action:'disconnect',id:saved.id,revision:2});await manageFileSources(root,{action:'disconnect',id:saved.id,revision:2});
  assert.deepEqual(listFileConnections(root),[]);
});

test('connection execution binds current authorization and maps stable child references',async t=>{
  const root=mkdtempSync(join(tmpdir(),'pinory-connection-execution-')),project=addProject(root);t.after(()=>{closeAgentStates();deleteProject(project.id,'keepData');rmSync(root,{recursive:true,force:true});});
  writeProjectRuntimeSettings(root,{executionMode:'project-isolated'});
  await manageFileSources(root,{action:'connect',name:'Server',url:'https://files.invalid/',access:'read'});
  const source=listFileConnections(root)[0]!,path=createSharedFileReference(source.id,'report.txt'),authorizations:string[]=[];
  const options={projectDir:root,signal:new AbortController().signal,authorize:async(input:any)=>{authorizations.push(input.capability);},bindGrant:()=>{},sources:{mount:async(binding:any)=>{assert.equal(binding.protocol.url,'https://files.invalid/');return '/pinory/shared/'+binding.id;},reference:()=>undefined,request:async(_binding:any,input:any)=>({path:input.path,text:'hello'})}};
  assert.equal(await connectionNativePath(options,path),'/pinory/shared/'+source.id+'/report.txt');
  assert.ok(authorizations.includes('network-access'));assert.ok(authorizations.includes('file-read'));
  const response=await connectionFileRequest(options,{action:'read',path});assert.deepEqual(response?.result,{path,text:'hello'});
  await assert.rejects(connectionFileRequest(options,{action:'commit',path,text:'forbidden'}),/只读/);
  await assert.rejects(connectionNativePath({...options,sources:undefined},path),{code:'SOURCE_UNSUPPORTED'});
});

test('SMB registration uses the same local metadata and stable references without contacting its server',async t=>{
  const root=mkdtempSync(join(tmpdir(),'pinory-smb-metadata-')),project=addProject(root);
  t.after(()=>{closeAgentStates();deleteProject(project.id,'keepData');rmSync(root,{recursive:true,force:true});});
  writeProjectRuntimeSettings(root,{executionMode:'project-isolated'});
  const input={action:'connect' as const,name:'Finance',url:'smb://not-a-real-nas.invalid:1445/Reports/Annual%20reports',access:'read' as const};
  await manageFileSources(root,input);await manageFileSources(root,input);
  const [saved]=listFileConnections(root);assert.ok(saved);assert.equal(listFileConnections(root).length,1);
  assert.equal(connectionMetadata(saved).providerId,'smb');
  assert.equal(connectionLocations(root)[0]?.protocol,'SMB');
  assert.equal(saved.url,input.url+'/');
  await assert.rejects(manageFileSources(root,{...input,url:'smb://not-a-real-nas.invalid/'}),/共享文件夹/);
  await manageFileSources(root,{action:'disconnect',id:saved.id,revision:saved.revision});
  assert.equal(listFileConnections(root).length,0);
});

test('credential invalidation rejects an in-flight credential resolution before a native mount is exposed',async t=>{
  const root=mkdtempSync(join(tmpdir(),'pinory-credential-generation-')),project=addProject(root);
  t.after(()=>{setFileConnectionCredentialResolver(undefined);closeAgentStates();deleteProject(project.id,'keepData');rmSync(root,{recursive:true,force:true});});
  writeProjectRuntimeSettings(root,{executionMode:'project-isolated'});
  await manageFileSources(root,{action:'connect',name:'Vault server',url:'https://vault-files.invalid/',access:'read',credentialRef:{source:'provider',provider:'fixture-vault',id:'record'}});
  const source=listFileConnections(root)[0]!;let finish!:(value:{username:string;password:string})=>void,started!:()=>void,mounts=0;
  const resolving=new Promise<void>(done=>started=done);
  setFileConnectionCredentialResolver(async()=>{started();return new Promise(done=>finish=done);});
  const call=connectionNativePath({projectDir:root,signal:new AbortController().signal,authorize:async()=>{},bindGrant:()=>{},sources:{mount:async()=>{mounts++;return '/pinory/shared/'+source.id;},reference:()=>undefined}},createSharedFileReference(source.id,''));
  await resolving;await invalidateFileConnectionCredentials('fixture-vault');finish({username:'u',password:'synthetic'});
  await assert.rejects(call,/凭据已失效/);assert.equal(mounts,0);
});
