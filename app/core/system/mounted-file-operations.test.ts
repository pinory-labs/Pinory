import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp,mkdir,writeFile,readFile,rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { MountedFileOperations } from './mounted-file-operations.ts';

test('mounted operations paginate without rescanning, enforce access and preserve version conflicts',async t=>{
  const root=await mkdtemp(join(tmpdir(),'pinory-mounted-files-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const files=new MountedFileOperations(),signal=new AbortController().signal; t.after(()=>files.release('owner'));
  await mkdir(join(root,'.pi'));for(let i=0;i<9;i++)await writeFile(join(root,'report-'+i+'.txt'),String(i));
  const names:string[]=[];let cursor:string|undefined;
  do{const page=await files.request('owner',root,'read',{action:'list',path:'',cursor,limit:2},signal);names.push(...page.entries.map((entry:any)=>entry.name));cursor=page.nextCursor;}while(cursor);
  assert.equal(names.length,9);assert.equal(new Set(names).size,9);
  const hints=await files.request('owner',root,'edit',{action:'list',path:'',limit:1},signal);
  assert.deepEqual(hints.operations,{createFile:false,upload:false,search:false,recursiveDelete:false});
  await assert.rejects(files.request('owner',root,'read',{action:'commit',path:'report-0.txt',text:'bad'},signal),/只读/);
  await assert.rejects(files.request('owner',root,'edit',{action:'read',path:'../outside'},signal),/无效|超出/);
  await assert.rejects(files.request('owner',root,'edit',{action:'delete',path:''},signal),/根目录/);
  const before=await files.request('owner',root,'edit',{action:'read',path:'report-0.txt'},signal);
  await assert.rejects(files.request('owner',root,'edit',{action:'commit',path:'report-0.txt',text:'bad',expectedVersion:'stale'},signal),/已被修改/);
  await files.request('owner',root,'edit',{action:'commit',path:'report-0.txt',text:'new',expectedVersion:before.version},signal);assert.equal(await readFile(join(root,'report-0.txt'),'utf8'),'new');
  await assert.rejects(files.request('owner',root,'edit',{action:'commit',path:'new-file.txt',text:'no unsafe rename'},signal),{code:'SOURCE_UNSUPPORTED'});
  await writeFile(join(root,'large.txt'),Buffer.alloc(512*1024+1));
  await assert.rejects(files.request('owner',root,'read',{action:'readBinary',path:'large.txt'},signal),/512 KiB/);
  await files.request('owner',root,'edit',{action:'mkdir',path:'empty'},signal);await files.request('owner',root,'edit',{action:'delete',path:'empty'},signal);
  const page=await files.request('owner',root,'edit',{action:'list',path:'',limit:1},signal);
  await assert.rejects(files.request('other',root,'edit',{action:'list',path:'',limit:1,cursor:page.nextCursor},signal),/游标/);
});
