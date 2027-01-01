import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp,mkdir,writeFile,readFile,rm,chmod } from 'node:fs/promises';
import { join,dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { controlPlane,closeControlPlane } from '../control-plane/index.ts';
import { globalSettingsFile } from '../paths.ts';
import { writeProjectRuntimeSettings } from '../project-settings.ts';
import { manageFileSources } from '../file-source-management.ts';
import { listFileConnections,setFileConnectionCredentialResolver,invalidateFileConnectionCredentials } from '../file-connections.ts';
import { callExtensionModuleJson,disposeExtensionModules,extensionModuleStatus } from '../extension-module-host.ts';
import { FileConnectionAuthority } from '../file-connection-execution.ts';
import { workspaceBinaryFiles } from '../workspace-binary-files.ts';
import { projectContainers,projectContainerName } from '../security/sandbox/project-containers.ts';
import { resolveContainerEngine } from '../security/sandbox/container-engine.ts';
import { withDockerFileDownload } from '../security/sandbox/docker.ts';
import { runContainerCommand } from '../security/sandbox/container-command.ts';
import { setSourcePermission } from '../security/permission-settings.ts';
import { getSecurityRuntime } from '../security/runtime.ts';
import { nativeFileSourceResourceCounts,closeNativeFileSources } from './docker-native-sources.ts';
import { startFileProtocolServer, testFileProtocols } from '../../../tests/fixtures/file-protocol-server.ts';

const image=process.env.PINORY_TEST_NATIVE_IMAGE;
const smbImage=process.env.PINORY_TEST_SMB_IMAGE;
for(const protocol of testFileProtocols)test('real external '+protocol+' through ordinary Worker: saved metadata, native and managed access, read-only, offline and disconnect',{
  skip:process.platform!=='linux'||!image||(protocol==='smb'&&!smbImage),timeout:160_000
},async t=>{
  const root=await mkdtemp(join(tmpdir(),'pinory-external-acceptance-')),project=join(root,'receiver'),original=join(root,'external-server');
  await mkdir(project);await mkdir(original);await writeFile(join(original,'report.txt'),'external original');
  const large = 'large download.bin', size = 16 * 1024 * 1024;
  await writeFile(join(original, large), Buffer.alloc(size, 82));
  const engine=resolveContainerEngine()!;let fixture:Awaited<ReturnType<typeof startFileProtocolServer>>|undefined,credentialReads=0;
  try{
    controlPlane().projects.create({id:randomUUID(),name:'External receiver',path:project,summary:'',executionMode:'project-isolated'});
    await mkdir(dirname(globalSettingsFile),{recursive:true});await writeFile(globalSettingsFile,'{}');
    writeProjectRuntimeSettings(project,{executionMode:'project-isolated',approvalMode:'trusted'});
    const packagePath=join(project,'.pi/extensions/external-fixture'),entry=join(packagePath,'runtime.mjs');await mkdir(packagePath,{recursive:true});
    await writeFile(join(packagePath,'plugin.json'),JSON.stringify({id:'external-fixture',name:'External fixture',version:'1.0.0'}));
    await writeFile(join(project,'.pi/settings.json'),JSON.stringify({plugins:{entries:{'external-fixture':{enabled:true}}}}));
    for(const category of ['files-read','files-write','network','credentials','file-sharing'] as const)setSourcePermission(project,{kind:'plugin',id:'external-fixture'},category,'allow');
    await writeFile(entry,"import fs from 'node:fs';export async function run({context,body:v}){const api=context.pinory;if(v.kind==='ping')return {ok:true};if(v.kind==='managed')return api.files.request(v.input);if(v.kind==='source'){const result=await api.files.sources(v.input);if(v.hold)await new Promise(done=>setTimeout(done,v.hold));return result;}const {paths:[path]}=await api.files.path({direction:'native',paths:[v.path]});if(v.text)fs.writeFileSync(path,v.text);const {paths:[reference]}=await api.files.path({direction:'reference',paths:[path]});return {text:fs.readFileSync(path,'utf8'),reference};}");
    const approvals=getSecurityRuntime(project).approvals;
    const approved=new Set<string>();
    const approve=setInterval(()=>{
      for(const pending of approvals.list()){
        const operation=pending.request.operation;
        if(!['files.connection.native','files.connection.connect','files.connection.credential'].includes(operation)){
          approvals.deny(pending.id,'Unexpected approval in fixture: '+operation);continue;
        }
        if(!approved.has(operation)){approved.add(operation);t.diagnostic('Fixture approved '+operation);}
        approvals.approve(pending.id,'project');
      }
    },25);
    t.after(()=>clearInterval(approve));
    const operation={projectDir:project,packagePath,entry,extensionId:'external-fixture',extensionKind:'plugin' as const,handler:'run',mode:'json' as const,context:{projectDir:project}};
    const call=(body:Record<string,unknown>)=>callExtensionModuleJson(operation,body);
    assert.deepEqual(await call({kind:'ping'}),{ok:true});
    const info=await runContainerCommand(engine,['inspect','--format','{{json .NetworkSettings.Networks}}',projectContainerName(project)],5000);assert.equal(info.code,0);
    const gateway=(Object.values(JSON.parse(info.stdout!))[0] as {Gateway:string}).Gateway;
    if(protocol==='smb'){await chmod(original,0o777);await chmod(join(original,'report.txt'),0o666);}
    fixture=await startFileProtocolServer({engine,protocol,image:image!,smbImage,gateway,fixtureDir:root,exportDir:original});
    const {name:server,hostKey,username,password,url}=fixture;
    let wrongHostKey:string|undefined;
    if(hostKey){
      execFileSync('ssh-keygen',['-q','-t','ed25519','-N','','-f',join(root,'wrong-host')]);
      wrongHostKey=(await readFile(join(root,'wrong-host.pub'),'utf8')).trim();
    }
    setFileConnectionCredentialResolver(async(_project,ref)=>{assert.equal(ref.id,'fixture-record');credentialReads++;return {username,password};});
    const input={action:'connect' as const,name:'External documents',url,access:'edit' as const,credentialRef:{source:'provider' as const,provider:'local',id:'fixture-record'},...(hostKey?{hostKey}:{})};
    if(wrongHostKey){
      await assert.rejects(manageFileSources(project,{...input,hostKey:undefined}),/公钥/);
      await manageFileSources(project,{...input,hostKey:wrongHostKey});
      const wrong=listFileConnections(project)[0]!;
      await assert.rejects(call({path:'pinory-share://'+wrong.id+'/report.txt'}),/公钥.*不符/);
      assert.equal(await readFile(join(original,'report.txt'),'utf8'),'external original');
      await manageFileSources(project,{action:'disconnect',id:wrong.id,revision:wrong.revision});
      credentialReads=0;
    }
    await manageFileSources(project,input);await manageFileSources(project,input);const source=listFileConnections(project)[0]!,reference='pinory-share://'+source.id+'/report.txt';
    assert.equal(listFileConnections(project).length,1);assert.equal(credentialReads,0,'Saving/listing does not unlock a vault or contact a server');
    assert.equal(nativeFileSourceResourceCounts().publishers,0,'External origins do not create a Pinory publication');
    const first=await call({path:reference,text:'native changed external'});assert.deepEqual(first,{text:'native changed external',reference});assert.equal(await readFile(join(original,'report.txt'),'utf8'),'native changed external');t.diagnostic('external native mount and original write passed');
    await call({path:reference});assert.equal(credentialReads,1,'Bound mount reuses its credential resolution');
    if(protocol==='smb'){
      // The transport idle deadline is 3s. An ordinary pause between browser
      // views must not expose a dead pooled connection on the next operation.
      await new Promise(done=>setTimeout(done,4_000));
      assert.equal((await call({path:reference}) as any).text,'native changed external');
      assert.equal(credentialReads,1,'Transport pool expiry does not rebuild the mount or unlock credentials');
    }
    const page=await call({kind:'managed',input:{action:'list',path:'pinory-share://'+source.id+'/',limit:2}}) as any;
    assert.ok(page.entries.some((entry: {path: string}) => entry.path === reference));
    const content=await call({kind:'managed',input:{action:'read',path:reference}}) as any;assert.equal(content.text,'native changed external');
    await call({kind:'managed',input:{action:'commit',path:reference,text:'managed changed external',expectedVersion:content.version}});assert.equal(await readFile(join(original,'report.txt'),'utf8'),'managed changed external');
    const sharedRoot='pinory-share://'+source.id+'/';
    await call({kind:'managed',input:{action:'mkdir',path:sharedRoot+'empty-folder'}});
    assert.equal((await call({kind:'managed',input:{action:'stat',path:sharedRoot+'empty-folder'}}) as any).directory,true);
    await call({kind:'managed',input:{action:'move',path:reference,destination:sharedRoot,name:'renamed.txt'}});
    assert.equal(await readFile(join(original,'renamed.txt'),'utf8'),'managed changed external');
    await call({kind:'managed',input:{action:'move',path:sharedRoot+'renamed.txt',destination:sharedRoot,name:'report.txt'}});
    await call({kind:'managed',input:{action:'delete',path:sharedRoot+'empty-folder'}});
    assert.equal((await runContainerCommand(engine,['pause',server],5000)).code,0);await new Promise(done=>setTimeout(done,1200));
    let heartbeats=0;const timer=setInterval(()=>heartbeats++,10),started=performance.now();
    try{await assert.rejects(call({kind:'managed',input:{action:'read',path:'pinory-share://'+source.id+'/not-cached.txt'}}));assert.ok(performance.now()-started<12000);assert.ok(heartbeats>10);assert.deepEqual(await call({kind:'ping'}),{ok:true});t.diagnostic(JSON.stringify({externalFailureMs:Math.round(performance.now()-started),coreHeartbeats:heartbeats}));}
    finally{clearInterval(timer);assert.equal((await runContainerCommand(engine,['unpause',server],5000)).code,0);}
    assert.equal((await call({path:reference}) as any).text,'managed changed external');
    await invalidateFileConnectionCredentials('local');
    assert.equal(extensionModuleStatus(packagePath,project).instances.length,0,'Vault invalidation stops actual native credential holders');
    assert.equal((await call({path:reference}) as any).text,'managed changed external');
    assert.equal(credentialReads,2,'New execution resolves a fresh credential after invalidation');
    await manageFileSources(project,{...input,id:source.id,revision:source.revision,access:'read'});assert.equal(extensionModuleStatus(packagePath,project).instances.length,0);
    assert.equal((await call({path:reference}) as any).text,'managed changed external');await assert.rejects(call({path:reference,text:'forbidden'}),/EROFS|read.only|只读/);
    const updated=listFileConnections(project)[0]!;
    const signal = new AbortController().signal;
    const check = new FileConnectionAuthority(project, updated, signal);
    await workspaceBinaryFiles.download({projectDir:project,path:large,signal,authorize:async()=>check.assertCurrent},
      async (use,verify)=>{
        const binding = await check.bind('read', false, verify);
        return withDockerFileDownload(project,binding,large,signal,use,verify);
      }, async file=>{
        assert.equal(file.size,size);
        assert.equal('version' in file,false,'A protocol download does not claim resumability');
        let received=0;
        for await(const block of file.chunks()){
          assert.ok(block.length<=128*1024&&block.every(byte=>byte===82));
          received+=block.length;
        }
        assert.equal(received,size);
      });
    t.diagnostic('Read-only 16 MiB browser transport from the real '+protocol+' server passed');
    // Self-management must return its committed result before its own owner stops.
    const oldInstance=extensionModuleStatus(packagePath,project).instances[0]!.id;
    const disconnecting=call({kind:'source',hold:200,input:{action:'disconnect',id:source.id,revision:updated.revision}});
    const deadline=performance.now()+10000;while(listFileConnections(project).length){assert.ok(performance.now()<deadline);await new Promise(done=>setTimeout(done,10));}
    let resumed=false;const next=call({kind:'ping'}).then(value=>{resumed=true;return value;});
    await new Promise(done=>setTimeout(done,30));assert.equal(resumed,false,'New requests wait while the disconnect response still owns the retiring Worker');
    const disconnected=await disconnecting as any;assert.equal(disconnected.kind,'sources');
    assert.deepEqual(await next,{ok:true});assert.ok(extensionModuleStatus(packagePath,project).instances.every(instance=>instance.id!==oldInstance));
    await assert.rejects(call({path:reference}),/无权|不存在|失效|unavailable/);
    await disposeExtensionModules();const idleDeadline=Date.now()+30000;while(Object.values(nativeFileSourceResourceCounts()).some(Boolean)){assert.ok(Date.now()<idleDeadline,JSON.stringify(nativeFileSourceResourceCounts()));await new Promise(done=>setTimeout(done,100));}
    assert.deepEqual(nativeFileSourceResourceCounts(),{managers:0,publishers:0,owners:0});
    t.diagnostic('Actual external server native write, managed list/read/commit, cached credential resolution, read-only, outage recovery, self-disconnect and default idle cleanup passed');
  }finally{
    const errors:unknown[]=[];
    const cleanup=async(run:()=>unknown|Promise<unknown>)=>{try{await run();}catch(error){errors.push(error);}};
    if(fixture)await cleanup(fixture.close);
    await cleanup(()=>disposeExtensionModules());
    await cleanup(()=>closeNativeFileSources());
    await cleanup(()=>projectContainers.removeProject(project));
    setFileConnectionCredentialResolver(undefined);await cleanup(()=>closeControlPlane());
    if(errors.length)throw new AggregateError(errors,'Test resources were not fully released; retained fixture: '+root);
    await rm(root,{recursive:true,force:true});
  }
});
