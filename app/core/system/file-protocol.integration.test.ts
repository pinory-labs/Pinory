import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer, connect } from 'node:net';
import { once } from 'node:events';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { LinuxFileProtocols, createProtocolCredential } from './file-protocol.ts';

const execute=promisify(execFile), enabled=process.platform==='linux'&&process.env.PINORY_TEST_FILE_PROTOCOL==='1';
const rclone=process.env.PINORY_TEST_RCLONE??'rclone';
async function port(){const socket=createServer();socket.listen(0,'127.0.0.1');await once(socket,'listening');const value=(socket.address() as {port:number}).port;await new Promise<void>((done,fail)=>socket.close(error=>error?fail(error):done()));return value;}
test('real WebDAV publisher/receiver: native original, server and mount read-only, owners, revoke, idle and remote failure', {skip:!enabled,timeout:90_000},async()=>{
  const root=await mkdtemp(join(tmpdir(),'pinory-protocol-contract-')),origin=join(root,'origin'),credential=createProtocolCredential();
  const publisher=new LinuxFileProtocols({rclone,root}),receiver=new LinuxFileProtocols({rclone,root,capacity:2,idleMs:80,credentials:async reference=>{assert.equal(reference,'vault:test');return credential;}});
  const badReceiver=new LinuxFileProtocols({rclone,root,credentials:async()=>({...credential,password:'incorrect'})});
  const leases:Array<{release():Promise<void>}>=[];
  let silent=false;
  const sockets=new Set<import('node:net').Socket>();
  let upstream=0;
  const gateway=createServer(socket=>{
    sockets.add(socket);socket.on('error',()=>{});socket.once('close',()=>sockets.delete(socket));
    if(silent)return;
    const target=connect(upstream,'127.0.0.1');sockets.add(target);target.on('error',()=>socket.destroy());target.once('close',()=>{sockets.delete(target);socket.destroy();});
    socket.pipe(target);target.pipe(socket);
  });
  try{
    await mkdir(origin);await writeFile(join(origin,'original.txt'),'original');await writeFile(join(root,'private.txt'),'private');
    await symlink(join(root,'private.txt'),join(origin,'escape.txt'));
    const listen=await port(),publication=await publisher.publish(origin,{port:listen,credential,access:'edit'});
    upstream=listen;gateway.listen(0,'127.0.0.1');await once(gateway,'listening');
    const source={id:'8615f709-fd7c-4a05-ac72-7064c29935ff',revision:1,url:`http://127.0.0.1:${(gateway.address() as {port:number}).port}/`,credentialRef:'vault:test',access:'edit' as const};
    await assert.rejects(badReceiver.acquire(source,{stop:async()=>{}}),{code:'SOURCE_UNAUTHORIZED'});
    let stopped=0;
    const owner={stop:async()=>{stopped++;}},[first,second]=await Promise.all([receiver.acquire(source,owner),receiver.acquire(source,owner)]);
    leases.push(first,second);assert.equal(first.path,second.path);assert.equal(receiver.resourceCounts.mounts,1);
    assert.equal(await readFile(join(first.path,'original.txt'),'utf8'),'original');
    await writeFile(join(first.path,'original.txt'),'changed');assert.equal(await readFile(join(origin,'original.txt'),'utf8'),'changed');
    await assert.rejects(readFile(join(first.path,'escape.txt')));
    const readonly=await receiver.acquire({...source,access:'read'},{stop:async()=>{stopped++;}});leases.push(readonly);
    await assert.rejects(writeFile(join(readonly.path,'forbidden.txt'),'no'),{code:'EROFS'});
    assert.equal(receiver.resourceCounts.mounts,2);
    await assert.rejects(receiver.acquire({...source,id:'9615f709-fd7c-4a05-ac72-7064c29935ff'},{stop:async()=>{}}),{code:'SOURCE_BUSY'});
    await receiver.revoke(source.id);assert.equal(stopped,2,'One stop per real owner, even with duplicate leases');
    assert.equal(receiver.resourceCounts.mounts,0);await Promise.all(leases.splice(0).map(lease=>lease.release()));
    const idle=await receiver.acquire(source,{stop:async()=>{throw new Error('Idle owners must not be stopped');}});await idle.release();
    const deadline=Date.now()+5000;while(receiver.resourceCounts.mounts){assert.ok(Date.now()<deadline);await new Promise(done=>setTimeout(done,25));}
    const readonlyPort=await port(),readonlyPublication=await publisher.publish(origin,{port:readonlyPort,credential,access:'read'});
    const write=await fetch(`http://127.0.0.1:${readonlyPort}/server-forbidden.txt`,{method:'PUT',body:'no',headers:{authorization:'Basic '+Buffer.from(credential.username+':'+credential.password).toString('base64')}});
    await write.body?.cancel();assert.equal(write.ok,false);await readonlyPublication.close();
    const remote=await receiver.acquire(source,{stop:async()=>{}});leases.push(remote);
    silent=true;for(const socket of sockets)socket.destroy();
    await publication.close();
    const started=Date.now();let heartbeats=0;const beat=setInterval(()=>{heartbeats++;},10);
    try{await assert.rejects(execute('cat',[join(remote.path,'missing-after-offline.txt')],{timeout:12_000}));}
    finally{clearInterval(beat);}
    assert.ok(Date.now()-started<12_000,'Remote failure is bounded');assert.ok(heartbeats>5,'Remote I/O does not block the host event loop');
    assert.equal(await readFile(join(origin,'original.txt'),'utf8'),'changed');
    console.log(JSON.stringify({nativeReadWrite:true,readOnlyMount:true,readOnlyPublisher:true,symlinkEscapeDenied:true,capacity:2,revokeOwners:stopped,idleReclaimed:true,remoteFailureMs:Date.now()-started,heartbeats}));
  }finally{
    await Promise.all(leases.map(lease=>lease.release()));await Promise.all([receiver.close(),badReceiver.close(),publisher.close()]);for(const socket of sockets)socket.destroy();await new Promise<void>(done=>gateway.close(()=>done()));await rm(root,{recursive:true,force:true});
  }
});

test('a real silent remote times out; cancellation and closing during credential resolution leave no process or mount', {skip:!enabled,timeout:15_000},async()=>{
  const root=await mkdtemp(join(tmpdir(),'pinory-protocol-hung-')),sockets=new Set<import('node:net').Socket>();
  const server=createServer(socket=>{sockets.add(socket);socket.once('close',()=>sockets.delete(socket));});server.listen(0,'127.0.0.1');await once(server,'listening');
  const receiver=new LinuxFileProtocols({rclone,root,connectMs:250});
  const source={id:'8615f709-fd7c-4a05-ac72-7064c29935ff',revision:1,url:`http://127.0.0.1:${(server.address() as {port:number}).port}/`,access:'read' as const};
  try{
    const started=Date.now();await assert.rejects(receiver.acquire(source,{stop:async()=>{}}));assert.ok(Date.now()-started<2000);assert.equal(receiver.resourceCounts.mounts,0);
    const credentialReceiver=new LinuxFileProtocols({rclone,root,credentials:async()=>new Promise(()=>{})});
    const pending=credentialReceiver.acquire({...source,credentialRef:'vault:pending'},{stop:async()=>{}});const rejected=assert.rejects(pending);
    await credentialReceiver.close();await rejected;assert.equal(credentialReceiver.resourceCounts.mounts,0);
  }finally{await receiver.close();for(const socket of sockets)socket.destroy();await new Promise<void>(done=>server.close(()=>done()));await rm(root,{recursive:true,force:true});}
});
