import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import testnet from 'hyperdht/testnet.js';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { chunkSize, MarketCache } from '../../app/core/platform/market-cache.ts';
import { DownloadSpaceError, installStorageError } from '../../app/core/platform/package-space.ts';
import { MarketPeers } from '../../app/core/platform/market-peers.ts';
test('changing host authority drops old leases and suspends personal cache settings',async()=>{
  const {root,remove}=await scratch();let scope='personal';const cache=new MarketCache(root,()=>scope);
  try{cache.set(true,12345);cache.db.prepare('INSERT INTO seeds VALUES(?,?,?,?)').run('market','release','digest','lease');
    scope=undefined;cache.syncSeeds();assert.deepEqual(cache.settings(),{optOut:true,capacity:0,used:0});assert.equal(cache.db.prepare('SELECT count(*) n FROM seeds').get().n,0);assert.throws(()=>cache.set(false,400));
    scope='managed';assert.equal(cache.settings().capacity,2**31);cache.set(false,56789);
    const peers=new MarketPeers(cache);peers.remember({market:'previous',release:'r',digest:'d',lease:'old'},'personal');assert.equal(cache.db.prepare('SELECT count(*) n FROM seeds').get().n,0);await peers.close();
    scope='personal';assert.deepEqual(cache.settings(),{optOut:true,capacity:12345,used:0});
  }finally{await cache.close();await remove();}
});
import { readMarketRange } from '../../app/core/platform/http.ts';

test('origin throttling respects the requested wait, cancellation and authorization failures', async()=>{
  const throttled=(seconds='0')=>new Response(null,{status:429,headers:{'retry-after':seconds}});
  const signal=new AbortController().signal;
  let calls=0;
  const body=await readMarketRange(async()=>++calls===1?throttled():new Response('chunk',{status:206}),signal);
  assert.equal(await new Response(body).text(),'chunk');assert.equal(calls,2);
  calls=0;await assert.rejects(readMarketRange(async()=>{calls++;return throttled();},signal),/HTTP 429/);assert.equal(calls,2);
  calls=0;await assert.rejects(readMarketRange(async()=>{calls++;return new Response(null,{status:403});},signal),/HTTP 403/);assert.equal(calls,1);
  const cancel=new AbortController();calls=0;
  const waiting=readMarketRange(async()=>{calls++;return throttled('60');},cancel.signal);
  await delay(5);cancel.abort();await assert.rejects(waiting,{name:'AbortError'});assert.equal(calls,1);
});

const hash = data => createHash('sha256').update(data).digest('hex');
function fixture(count) {
  const bytes = randomBytes((count - 1) * chunkSize + 137);
  const chunks = Array.from({length: count}, (_, i) => hash(bytes.subarray(i * chunkSize, (i + 1) * chunkSize)));
  return { bytes, artifact: { size: bytes.length, digest: hash(bytes), chunks } };
}
async function scratch() {
  const root = await mkdtemp(join(tmpdir(), 'pinory-transfer-test-'));
  return { root, async remove() {
    assert.equal(dirname(root), resolve(tmpdir()));
    await rm(root, {recursive:true, force:true, maxRetries:5, retryDelay:100});
  }};
}
const install = expected => async file => assert.equal(hash(await readFile(file)), expected);

test('downloads need only the missing bytes, not the cache limit or a free-space floor', async t => {
  const {root,remove}=await scratch(),cache=new MarketCache(root),{artifact,bytes}=fixture(1);
  t.after(async()=>{await cache.close();await remove();});
  let free=artifact.size-1,requests=0;
  t.mock.method(cache,'freeBytes',async()=>free);
  const run=()=>cache.use(artifact,AbortSignal.timeout(5000),async()=>{requests++;return [bytes];},install(artifact.digest));
  await assert.rejects(run(),error=>{
    assert.ok(error instanceof DownloadSpaceError);
    assert.match(installStorageError(error,'zh-CN').message,/需要 137 B.*可用 136 B.*再腾出 1 B/);
    assert.match(installStorageError(error,'en').message,/137 B.*136 B.*Free 1 B/);
    return true;
  });
  assert.equal(requests,0);
  assert.equal(cache.settings().used,0);
  free=artifact.size;
  await run();
  free=0;
  await run();
  assert.equal(requests,1,'a verified cache hit needs no new reservation');
});

test('a transfer cannot use bytes already reserved by another download', async t=>{
  const {root,remove}=await scratch(),cache=new MarketCache(root),a=fixture(1),b=fixture(1);
  const started=Promise.withResolvers(),release=Promise.withResolvers();
  t.after(async()=>{release.resolve();await cache.close();await remove();});
  t.mock.method(cache,'freeBytes',async()=>a.artifact.size);
  const first=cache.use(a.artifact,AbortSignal.timeout(5000),async()=>{
    started.resolve();await release.promise;return [a.bytes];
  },install(a.artifact.digest));
  await Promise.race([first,started.promise]);
  const second=()=>cache.use(b.artifact,AbortSignal.timeout(5000),async()=>[b.bytes],install(b.artifact.digest));
  await assert.rejects(second(),{available:0,required:b.artifact.size});
  release.resolve();await first;
  await second();
});

test('installation distinguishes disk exhaustion, quota and unrelated errors',()=>{
  assert.match(installStorageError({code:'ENOSPC'},'zh-CN').message,/磁盘空间不足/);
  assert.match(installStorageError({code:'ERR_SQLITE_ERROR',errcode:13},'en').message,/disk filled up/);
  assert.match(installStorageError({code:'EDQUOT'},'zh-CN').message,/配额/);
  assert.equal(installStorageError({code:'EACCES',errcode:13},'en'),undefined);
});

test('two independent hosts supply authenticated chunks to a download-only host', {timeout:45000}, async t => {
  const {root,remove} = await scratch(), network = await testnet(3);
  const { publicKey, privateKey } = await generateKeyPair('EdDSA');
  const key = {...await exportJWK(publicKey), kid:'fixture', alg:'EdDSA'};
  const online = new Set();
  let delayedNode;
  const arrived=Promise.withResolvers(),deliver=Promise.withResolvers(),events=[];
  const registry = createServer(async (req,res) => {
    res.setHeader('content-type','application/json');
    if (req.url === '/.well-known/pinory-market-jwks.json') return res.end(JSON.stringify({keys:[key]}));
    if (req.url !== '/api/peer-presence') { res.statusCode=404; return res.end('{}'); }
    const parts=[]; for await (const part of req) parts.push(part);
    const presence=JSON.parse(Buffer.concat(parts));
    if(presence.online && presence.node===delayedNode){arrived.resolve();await deliver.promise;}
    events.push([presence.node,presence.online]);
    if (presence.online) online.add(presence.node); else online.delete(presence.node);
    res.end('{}');
  });
  await new Promise(resolve => registry.listen(0,'127.0.0.1',resolve));
  const market=`http://127.0.0.1:${registry.address().port}`, release=randomUUID();
  const caches=['seed-a','seed-b','receiver'].map(n=>new MarketCache(join(root,n)));
  const peers=caches.map(c=>new MarketPeers(c,{bootstrap:network.bootstrap,host:'127.0.0.1',firewalled:false}));
  t.after(async()=>{
    deliver.resolve();
    try { await Promise.all(peers.map(p=>p.close())); }
    finally { await network.destroy(); registry.closeAllConnections(); await new Promise(resolve=>registry.close(resolve));
      for (const c of caches) c.db.close(); await remove(); }
  });
  assert.equal(new Set(peers.map(p=>p.receiver)).size,3);
  const {artifact,bytes}=fixture(16), signal=AbortSignal.timeout(35000);
  for (let i=0;i<2;i++) {
    await caches[i].use(artifact,signal,async(a,b)=>[bytes.subarray(a,b+1)],install(artifact.digest));
    peers[i].remember({market,release,digest:artifact.digest,lease:`lease-${i}`},'standalone');
  }
  while(online.size<2){signal.throwIfAborted();await delay(20);}
  const receiver=peers[2]; caches[2].set(true,2**27);
  const grant=await new SignJWT({receiver:receiver.receiver,release,sha256:artifact.digest})
    .setProtectedHeader({alg:'EdDSA',kid:'fixture',typ:'pinory-artifact+jwt'})
    .setIssuer(market).setAudience('pinory-market-peer').setIssuedAt().setExpirationTime('2m').sign(privateKey);
  let origin=0, next=0; const received=[0,0];
  await caches[2].use(artifact,signal,async(a,b)=>{origin+=b-a+1;return [bytes.subarray(a,b+1)];},install(artifact.digest),{
    available:()=>true,read:async(i,s)=>{const n=next++%2;const chunk=await receiver.chunk(peers[n].receiver,i,grant,s);received[n]+=chunk.length;return chunk;}
  });
  assert.ok(origin>0 && received.every(n=>n>0),JSON.stringify({origin,received}));
  assert.equal(origin+received[0]+received[1],bytes.length);
  assert.equal(online.has(receiver.receiver),false);
  await peers[0].pulse();
  delayedNode=peers[0].receiver;
  const pending=peers[0].pulse();
  await arrived.promise;
  caches[0].set(false,0);
  const offline=peers[0].stop();
  try{
    const refused=await receiver.chunk(delayedNode,0,grant,signal).catch(()=>null);
    assert.ok(!refused?.length,'capacity zero must immediately stop serving bytes');
  }finally{deliver.resolve();}
  await Promise.all([pending,offline]);
  assert.deepEqual(events.filter(([node])=>node===delayedNode).slice(-2),[[delayedNode,true],[delayedNode,false]]);
  assert.equal(online.has(delayedNode),false);
  t.diagnostic(JSON.stringify({archiveBytes:bytes.length,originBytes:origin,seedBytes:received}));
});

test('no peers: one origin range; interrupted transfer reopens and repairs only unverified chunks', async t=>{
  const {root,remove}=await scratch(), {artifact,bytes}=fixture(12), calls=[];
  let cache=new MarketCache(root);
  t.after(async()=>{cache.db.close();await remove();});
  await assert.rejects(cache.use(artifact,new AbortController().signal,async(a,b)=>{
    calls.push([a,b]);return (async function*(){yield bytes.subarray(0,2*chunkSize);throw Error('connection lost');})();
  },install(artifact.digest),{available:()=>false,read:()=>assert.fail('no peer was advertised')}),/connection lost/);
  assert.deepEqual(calls,[[0,bytes.length-1]]);
  assert.equal(cache.settings().used,2*chunkSize,'interrupted downloads count only received chunks');
  cache.db.close(); cache=new MarketCache(root);calls.length=0;
  assert.equal(cache.settings().used,2*chunkSize);
  let free=bytes.length-2*chunkSize-1;
  t.mock.method(cache,'freeBytes',async()=>free);
  await assert.rejects(cache.use(artifact,AbortSignal.timeout(5000),async()=>assert.fail('must not download'),
    install(artifact.digest)),{required:bytes.length-2*chunkSize,available:free});
  assert.equal(cache.settings().used,2*chunkSize);
  free++;
  const corrupt=[];
  await cache.use(artifact,new AbortController().signal,async(a,b)=>{calls.push([a,b]);return [bytes.subarray(a,b+1)];},install(artifact.digest),{
    available:()=>true,read:async i=>{corrupt.push(i);return Buffer.alloc(Math.min(chunkSize,bytes.length-i*chunkSize));}
  });
  assert.ok(corrupt.length>0);assert.ok(calls.every(([a])=>a>=2*chunkSize));
  assert.equal(calls.reduce((n,[a,b])=>n+b-a+1,0),bytes.length-2*chunkSize);
  cache.set(true,0);await cache.prune();assert.equal(cache.settings().used,0);
});

test('one cancellation preserves a shared download; closing waits for the remaining installer',async t=>{
  const {root,remove}=await scratch(),cache=new MarketCache(root),{artifact,bytes}=fixture(3);
  const started=Promise.withResolvers(),resume=Promise.withResolvers(),reading=Promise.withResolvers(),release=Promise.withResolvers();
  const cancelled=new AbortController();
  t.after(async()=>{resume.resolve();release.resolve();await cache.close();await remove();});
  let requests=0;
  const fill=async(a,b,signal)=>{requests++;started.resolve();await resume.promise;signal.throwIfAborted();return [bytes.subarray(a,b+1)];};
  const first=cache.use(artifact,cancelled.signal,fill,()=>assert.fail('cancelled installer ran'));
  await started.promise;
  const second=cache.use(artifact,new AbortController().signal,fill,async file=>{
    reading.resolve();await release.promise;await install(artifact.digest)(file);
  });
  cancelled.abort();await assert.rejects(first,{name:'AbortError'});resume.resolve();
  await reading.promise;
  const closing=cache.close();await assert.rejects(cache.use(artifact,new AbortController().signal,fill,()=>{}),/closing/);
  const pending=Symbol();assert.equal(await Promise.race([closing,Promise.resolve(pending)]),pending);
  release.resolve();await second;await closing;assert.equal(requests,1);
});
