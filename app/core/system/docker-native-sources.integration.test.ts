import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { dockerAdapter, containerNodeRuntime } from '../security/sandbox/docker.ts';
import { projectContainers, projectContainerName } from '../security/sandbox/project-containers.ts';
import { closeNativeFileSources, revokeNativeFileSource, nativeFileSourceResourceCounts, DockerNativeSources } from './docker-native-sources.ts';
import type { SandboxExecution } from '../security/sandbox/types.ts';
import { controlPlane, closeControlPlane } from '../control-plane/index.ts';
import { workspaceAccess } from '../workspace-access.ts';
import { writeProjectRuntimeSettings } from '../project-settings.ts';
import { callExtensionModuleJson, disposeExtensionModules, extensionModuleStatus, withExtensionExecutionPolicyChange } from '../extension-module-host.ts';
import { setSourcePermission } from '../security/permission-settings.ts';
import { getSecurityRuntime } from '../security/runtime.ts';
import { changeFileSource } from '../file-source-management.ts';
import { globalSettingsFile } from '../paths.ts';
import { dirname } from 'node:path';
import { resolveContainerEngine } from '../security/sandbox/container-engine.ts';
import { runContainerCommand } from '../security/sandbox/container-command.ts';

const image = process.env.PINORY_TEST_NATIVE_IMAGE;
test('production Docker owner views consume native protocol shares and revoke the actual owner', {
  skip: !image || process.platform !== 'linux', timeout: 180_000
}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'pinory-native-acceptance-'));
  const sender = join(root, 'sender'), receiver = join(root, 'receiver'), receiverUser = join(root, 'receiver-user');
  await mkdir(sender); await mkdir(receiver); await mkdir(receiverUser, { mode: 0o777 });
  await writeFile(join(sender, 'report.txt'), 'original');
  await writeFile(join(sender, 'private.txt'), 'private');
  const executions: SandboxExecution[] = [];
  async function start(user = '0:0') {
    const body = `const fs=require('node:fs'),rl=require('node:readline');
      let fd;console.log(JSON.stringify({ready:true}));
      rl.createInterface({input:process.stdin}).on('line',line=>{try{const v=JSON.parse(line);let result;
      if(v.op==='read')result=fs.readFileSync(v.path,'utf8');
      if(v.op==='write'){fs.writeFileSync(v.path,v.text);result=true;}
      if(v.op==='open'){fd=fs.openSync(v.path,'r');result=true;}
      if(v.op==='fd'){const b=Buffer.alloc(64);result=b.subarray(0,fs.readSync(fd,b,0,64,0)).toString();}
      if(v.op==='security'){result={caps:fs.readFileSync('/proc/self/status','utf8').match(/^CapEff:.*$/m)[0],
        fuse:fs.existsSync('/dev/fuse'),management:fs.existsSync('/tmp/pinory-native-owners'),
        source:fs.existsSync(${JSON.stringify(sender)}),shared:fs.readdirSync('/pinory/shared')};}
      console.log(JSON.stringify({result}));}catch(e){console.log(JSON.stringify({error:e.code||e.message}));}});`;
    const project = user === '0:0' ? receiver : receiverUser;
    const execution = await dockerAdapter.start({ executable: containerNodeRuntime().target, arguments: ['-e', body],
      cwd: project, projectDir: project, env: {}, requestId: randomUUID(), persistentService: true,
      principal: { root: { kind: 'user', id: 'test' }, chain: [{ kind: 'app', id: 'native-fixture' }], requestId: randomUUID(), createdAt: new Date().toISOString() },
      constraints: { containerImage: image!, containerUser: user, network: 'deny' } });
    executions.push(execution);
    const lines = createInterface({ input: execution.process.stdout });
    const waiting: Array<(value: any) => void> = [], buffered: any[] = [];
    lines.on('line', line => { const value = JSON.parse(line); const next = waiting.shift(); if (next) next(value); else buffered.push(value); });
    let stderr = ''; execution.process.stderr.on('data', chunk => { stderr += chunk; });
    const next = () => new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Task response timeout: ' + stderr)), 20_000);
      const done = (value: any) => { clearTimeout(timer); resolve(value); };
      if (buffered.length) done(buffered.shift()); else waiting.push(done);
    });
    execution.process.stdout.resume(); assert.deepEqual(await next(), { ready: true });
    return { execution, async call(value: unknown) { execution.process.stdin.write(JSON.stringify(value) + '\n'); return next(); } };
  }
  try {
    const rw = await start(), ro = await start(), hidden = await start(), unprivileged = await start('65532:65532');
    assert.deepEqual((await hidden.call({ op: 'security' })).result,
      { caps: 'CapEff:\t0000000000000000', fuse: false, management: false, source: false, shared: [] });
    const id = randomUUID();
    const writable = await rw.execution.nativeSources!.mount({ id, revision: 1, root: sender, access: 'edit' });
    const readonly = await ro.execution.nativeSources!.mount({ id, revision: 1, root: sender, access: 'read' });
    const userWritable = await unprivileged.execution.nativeSources!.mount({ id, revision: 1, root: sender, access: 'edit' });
    assert.equal((await unprivileged.call({ op: 'write', path: userWritable + '/report.txt', text: 'unprivileged update' })).result, true);
    assert.equal((await rw.call({ op: 'read', path: writable + '/report.txt' })).result, 'unprivileged update');
    assert.equal((await rw.call({ op: 'write', path: writable + '/report.txt', text: 'receiver changed original' })).result, true);
    assert.equal(await readFile(join(sender, 'report.txt'), 'utf8'), 'receiver changed original');
    assert.ok((await ro.call({ op: 'write', path: readonly + '/report.txt', text: 'forbidden' })).error);
    assert.equal((await ro.call({ op: 'read', path: readonly + '/report.txt' })).result, 'receiver changed original');
    assert.ok((await hidden.call({ op: 'read', path: writable + '/report.txt' })).error);
    const engine=resolveContainerEngine()!;
    const helperNames=await runContainerCommand(engine,['ps','--filter','label=io.pinory.file-source='+id,'--format','{{.Names}}'],5000);
    assert.equal(helperNames.code,0);const helpers=helperNames.stdout!.trim().split('\n').filter(Boolean);assert.equal(helpers.length,2);
    const paused=await runContainerCommand(engine,['pause',...helpers],5000);assert.equal(paused.code,0);
    // Expire rclone's one-second directory cache before probing an uncached name.
    await new Promise(done=>setTimeout(done,1200));
    let beats=0;const timer=setInterval(()=>beats++,10),failureStarted=performance.now();
    try {
      assert.ok((await rw.call({op:'read',path:writable+'/not-cached-offline.txt'})).error);
      assert.ok(performance.now()-failureStarted<10000);assert.ok(beats>5,'Remote I/O must not freeze Core');
      assert.equal((await hidden.call({op:'security'})).result.fuse,false,'Unrelated local execution remains usable');
      t.diagnostic(JSON.stringify({productionRemoteFailureMs:Math.round(performance.now()-failureStarted),coreHeartbeats:beats}));
    }finally{clearInterval(timer);assert.equal((await runContainerCommand(engine,['unpause',...helpers],5000)).code,0);}
    assert.equal((await rw.call({op:'read',path:writable+'/report.txt'})).result,'receiver changed original','Existing mount recovers after real transport stall');
    assert.equal(rw.execution.nativeSources!.reference(writable + '/report.txt'), 'pinory-share://' + id + '/report.txt');
    const fileId = randomUUID();
    const single = await rw.execution.nativeSources!.mount({ id: fileId, revision: 1, root: sender, fileName: 'report.txt', access: 'edit' });
    assert.equal((await rw.call({ op: 'read', path: single })).result, 'receiver changed original');
    assert.ok((await rw.call({ op: 'read', path: single.replace('/report.txt', '/private.txt') })).error, 'Single-file publication must not expose siblings');
    assert.equal((await rw.call({ op: 'open', path: writable + '/report.txt' })).result, true);
    await revokeNativeFileSource(id);
    assert.notEqual(rw.execution.process.exitCode, null, 'Revocation stops the real owner holding the open fd');
    assert.notEqual(ro.execution.process.exitCode, null);
    assert.equal((await hidden.call({ op: 'security' })).result.fuse, false, 'Unrelated execution survives');
    assert.ok(hidden.execution.nativeSources instanceof DockerNativeSources);
    const unusedOwner=hidden.execution.nativeSources.id;
    await hidden.execution.terminate();
    const unusedView=await runContainerCommand(engine,['exec','--user','0:0',projectContainerName(receiver),
      containerNodeRuntime().target,'-e',"if(require('node:fs').existsSync(process.argv[1]))process.exit(1)",'/tmp/pinory-native-owners/'+unusedOwner],5000);
    assert.equal(unusedView.code,0,'An unused native owner directory is removed by the normal task cleanup');
    t.diagnostic('original read/write, separate read-only, hidden source, single-file export, real fd owner revocation and unrelated execution survival passed');
    const plane = controlPlane(), senderId = randomUUID(), receiverId = randomUUID();
    plane.projects.create({ id: senderId, name: 'Sender', path: sender, summary: '', executionMode: 'host-unrestricted' });
    plane.projects.create({ id: receiverId, name: 'Receiver', path: receiver, summary: '', executionMode: 'project-isolated' });
    await mkdir(dirname(globalSettingsFile), { recursive: true }); await writeFile(globalSettingsFile, '{}');
    writeProjectRuntimeSettings(receiver, { executionMode: 'project-isolated', approvalMode: 'trusted' });
    const packagePath = join(receiver, '.pi/extensions/native-fixture'), entry = join(packagePath, 'runtime.mjs');
    await mkdir(packagePath, { recursive: true });
    await writeFile(join(packagePath, 'plugin.json'), JSON.stringify({ id: 'native-fixture', name: 'Native fixture', version: '1.0.0' }));
    await writeFile(join(receiver, '.pi/settings.json'), JSON.stringify({ plugins: { entries: { 'native-fixture': { enabled: true } } } }));
    await writeFile(entry, `import fs from 'node:fs';export async function run({context,body:args}){
      const {paths:[path]}=await context.pinory.files.path({direction:'native',paths:[args.path]});
      if(args.text)fs.writeFileSync(path,args.text);
      const {paths:[reference]}=await context.pinory.files.path({direction:'reference',paths:[path]});
      return {text:fs.readFileSync(path,'utf8'),reference};}`);
    let shared = await workspaceAccess.save(sender, { name: 'Originals', path: sender, participants: [
      { projectId: senderId, projectPath: sender, access: 'edit' }, { projectId: receiverId, projectPath: receiver, access: 'edit' }
    ] });
    const reference = 'pinory-share://' + shared.id + '/report.txt';
    const call = (text?: string) => callExtensionModuleJson({ projectDir: receiver, packagePath, entry, extensionId: 'native-fixture',
      extensionKind: 'plugin', handler: 'run', mode: 'json', context: { projectDir: receiver } }, { path: reference, text });
    await assert.rejects(call(), /无权|失效|accepted/);
    await workspaceAccess.respond(receiver, shared.id, shared.revision, 'accepted');
    shared = plane.shares.find(shared.id)!.resource;
    assert.deepEqual(await call('actual worker changed original'), { text: 'actual worker changed original', reference });
    assert.equal(await readFile(join(sender, 'report.txt'), 'utf8'), 'actual worker changed original');
    await withExtensionExecutionPolicyChange(receiver, packagePath, async () => {},
      () => setSourcePermission(receiver, {kind:'plugin',id:'native-fixture'}, 'files-read', 'deny'));
    assert.equal(extensionModuleStatus(packagePath, receiver).instances.length, 0, 'Policy transition drains the actual native owner');
    await assert.rejects(call(), /拒绝|阻止|denied|not allowed|已禁用/i);
    await withExtensionExecutionPolicyChange(receiver, packagePath, async () => {},
      () => setSourcePermission(receiver, {kind:'plugin',id:'native-fixture'}, 'files-read', 'allow'));
    assert.deepEqual(await call(), {text:'actual worker changed original',reference});
    const broker=getSecurityRuntime(receiver).broker;
    const grant=broker.addGrant({effect:'allow',scope:'project',projectId:receiverId,principalId:'native-fixture',capability:'fs.read'});
    await call();
    broker.revokeGrant(grant.id);
    const revokedDeadline=Date.now()+10000;
    while(extensionModuleStatus(packagePath,receiver).instances.length){assert.ok(Date.now()<revokedDeadline);await new Promise(done=>setTimeout(done,30));}
    assert.deepEqual(await call(), {text:'actual worker changed original',reference}, 'New work can authorize without retaining the revoked lease');
    const expiry=Date.now()+2500;
    broker.addGrant({effect:'allow',scope:'project',projectId:receiverId,principalId:'native-fixture',capability:'fs.read',expiresAt:new Date(expiry).toISOString()});
    await call();
    while(extensionModuleStatus(packagePath,receiver).instances.length){assert.ok(Date.now()<expiry+10000);await new Promise(done=>setTimeout(done,30));}
    assert.deepEqual(await call(), {text:'actual worker changed original',reference});
    await changeFileSource(receiver, { action: 'decline', id: shared.id, revision: shared.revision });
    await assert.rejects(call(), /无权|失效|accepted/);
    t.diagnostic('real bound plugin Worker: pending denied, accepted native write/read, stable reference roundtrip, permission deny drains owner, grant revoke/expiry drains owner, allow reconnects, decline revokes and next call denied');
    await disposeExtensionModules();
    const idleDeadline=Date.now()+30000;
    while(Object.values(nativeFileSourceResourceCounts()).some(Boolean)) {
      assert.ok(Date.now()<idleDeadline,JSON.stringify(nativeFileSourceResourceCounts()));
      await new Promise(done=>setTimeout(done,100));
    }
    assert.deepEqual(nativeFileSourceResourceCounts(),{managers:0,publishers:0,owners:0});
    t.diagnostic('Default 20-second natural idle: actual native managers, publishers and owner records all reclaimed without forced service close');
  } finally {
    await disposeExtensionModules();
    await Promise.allSettled(executions.map(execution => execution.terminate()));
    await closeNativeFileSources();
    for(const project of [receiver,receiverUser])await projectContainers.removeProject(project);
    closeControlPlane(); await rm(root, { recursive: true, force: true });
  }
});
