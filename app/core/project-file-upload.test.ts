import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { PassThrough, Readable } from 'node:stream';
import { streamProjectFile } from './project-file-upload.ts';
import { prepareProjectStorage, setProjectStoragePolicyProvider, type ProjectStoragePolicy } from './project-storage-policy.ts';

test('uploads stream without a local size cap, commit atomically and never overwrite', async t => {
  const root = await mkdtemp(join(tmpdir(),'pinory-stream-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  const bytes = 32 * 1024 * 1024;
  async function* body() { for(let i=0;i<bytes/65536;i++) yield Buffer.alloc(65536,23); }
  assert.equal((await streamProjectFile(root,join(root,'large.bin'),body(),{contentLength:bytes})).bytes,bytes);
  assert.equal((await stat(join(root,'large.bin'))).size,bytes);
  await assert.rejects(streamProjectFile(root,join(root,'large.bin'),Readable.from(['replacement'])),{code:'EEXIST'});
  assert.deepEqual(await readdir(root),['large.bin']);
});

test('aborting a stalled upload releases its stage without destroying the caller-owned input', { timeout: 5_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'pinory-stalled-upload-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = new PassThrough();
  t.after(() => { source.destroy(); });
  const controller = new AbortController();
  const receiving = new Promise<void>(resolve => source.once('resume', resolve));
  source.write(Buffer.from('partial'));
  const writing = streamProjectFile(root, join(root, 'unfinished'), source, { signal: controller.signal });
  const aborted = assert.rejects(writing, { name: 'AbortError' });
  await receiving;
  controller.abort();
  await aborted;
  assert.equal(source.destroyed, false);
  assert.deepEqual(await readdir(root), []);
});

test('trusted upload limit counts actual bytes, cleans cancellation and never scans for project capacity', async t => {
  const root=await mkdtemp(join(tmpdir(),'pinory-quota-'));
  let policy: ProjectStoragePolicy = {maxUploadBytes:4,maxProjectBytes:100};
  t.after(async()=>{policy={};await prepareProjectStorage(root);setProjectStoragePolicyProvider(undefined);await rm(root,{recursive:true,force:true});});
  let prepares=0;
  setProjectStoragePolicyProvider({policy:()=>policy,quota:{async ensure(){prepares++;}}});
  await Promise.all([prepareProjectStorage(root),prepareProjectStorage(root)]);assert.equal(prepares,1);
  await assert.rejects(streamProjectFile(root,join(root,'too-large'),Readable.from(['12345'])),/上传文件/);
  await assert.rejects(streamProjectFile(root,join(root,'declared'),Readable.from(['1']),{contentLength:5}),/上传文件/);
  await streamProjectFile(root,join(root,'ok'),Readable.from(['1234']));
  assert.equal(await readFile(join(root,'ok'),'utf8'),'1234');
  const controller=new AbortController();
  async function* body(){yield Buffer.from('1');controller.abort();yield Buffer.from('2');}
  await assert.rejects(streamProjectFile(root,join(root,'cancelled'),body(),{signal:controller.signal}),/abort/i);
  assert.deepEqual(await readdir(root),['ok']);
});

test('project limits change serially, removal reaches the OS and failed application is retried', async t => {
  const root=await mkdtemp(join(tmpdir(),'pinory-quota-order-'));
  let policy:ProjectStoragePolicy={maxProjectBytes:100};
  let release!:()=>void, started!:()=>void;
  const blocked=new Promise<void>(done=>{release=done;}), entered=new Promise<void>(done=>{started=done;});
  const changes:Array<number|undefined>=[];
  setProjectStoragePolicyProvider({policy:()=>policy,quota:{async ensure(_path,limit){
    changes.push(limit);if(changes.length===1){started();await blocked;}
    if(limit===300&&changes.filter(value=>value===300).length===1)throw new Error('adapter failed');
  }}});
  t.after(async()=>{release();policy={};await prepareProjectStorage(root);setProjectStoragePolicyProvider(undefined);await rm(root,{recursive:true,force:true});});
  const first=prepareProjectStorage(root);await entered;
  assert.throws(()=>setProjectStoragePolicyProvider(undefined),/finish storage preparation/);
  policy={maxProjectBytes:200};const second=prepareProjectStorage(root);
  release();await Promise.all([first,second]);assert.deepEqual(changes,[100,200]);
  policy={maxProjectBytes:300};await assert.rejects(prepareProjectStorage(root),/adapter failed/);
  assert.throws(()=>setProjectStoragePolicyProvider(undefined),/Remove native project limits/);
  await prepareProjectStorage(root);assert.deepEqual(changes,[100,200,300,300]);
  policy={};await prepareProjectStorage(root);assert.deepEqual(changes,[100,200,300,300,undefined]);
  await prepareProjectStorage(root);assert.equal(changes.length,5,'unchanged policy does not repeat native preparation');
});

test('a total-capacity policy fails closed without a native adapter', async()=>{
  setProjectStoragePolicyProvider({policy:()=>({maxProjectBytes:100})});
  try { await assert.rejects(prepareProjectStorage(tmpdir()),/native filesystem quota adapter/); }
  finally { setProjectStoragePolicyProvider(undefined); }
});
