import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';
import { verificationTemp } from './context.mjs';

const option = name => { const at=process.argv.indexOf(name); return at<0 ? undefined : process.argv[at+1]; };
const release=option('--runtime-root');
if (!release) throw new Error('Pass --runtime-root with an already built disposable release');
const root=mkdtempSync(join(verificationTemp(),'pinory-source-resources-'));
const sourceRoot=resolve(import.meta.dirname,'../..');
const { openControlPlane }=await import(pathToFileURL(join(resolve(release),'build/server/control-plane.js')).href);
const { NativeFilesystem }=await import(pathToFileURL(join(sourceRoot,'app/core/security/native-filesystem.ts')).href);
const { AppDirectoryPages }=await import(pathToFileURL(join(sourceRoot,'resources/apps/pinory-files/runtime/directory-pages.ts')).href);
const plane=openControlPlane(join(root,'control.sqlite')), pages=new NativeFilesystem({idleMs:100}), appPages=new AppDirectoryPages(8,100);
const report={platform:process.platform,node:process.version,scope:'Local compiled SQLite metadata and current native directory adapters; not remote protocols or long-duration acceptance'};
const summary=times=>{const values=[...times].sort((a,b)=>a-b);return {count:values.length,p50Ms:values[Math.floor(values.length*.5)],p95Ms:values[Math.min(values.length-1,Math.floor(values.length*.95))]};};
const memory=()=>{const {rss,heapUsed,external}=process.memoryUsage();return {rss,heapUsed,external};};
try {
  const receiver=join(root,'receiver');
  plane.projects.create({id:'receiver',path:receiver,name:'Receiver',summary:'',executionMode:'project-isolated'});
  const started=performance.now();
  for(let origin=0;origin<300;origin++) {
    const ownerId='origin-'+origin, ownerPath=join(root,ownerId);
    plane.projects.create({id:ownerId,path:ownerPath,name:ownerId,summary:'',executionMode:'project-isolated'});
    for(let n=0;n<8;n++) {
      const id=`00000000-0000-4000-8000-${String(origin*8+n).padStart(12,'0')}`;
      plane.shares.mutate(ownerPath,id,()=>({id,name:'Folder '+n,path:join(ownerPath,'offline-'+n),type:'folder',rootIdentity:'offline-original',revision:1,updatedAt:Date.now(),participants:[
        {projectId:ownerId,projectPath:ownerPath,access:'edit',state:'accepted'},
        {projectId:'receiver',projectPath:receiver,access:'read',state:'accepted'}
      ]}));
    }
  }
  const latencies=[],seen=new Set();
  for(let offset=0;offset<2400;offset+=100) {
    const start=performance.now(), items=plane.shares.list(receiver,{offset,limit:100});
    latencies.push(performance.now()-start); assert.equal(items.length,100);
    for(const item of items){assert.equal(seen.has(item.id),false);seen.add(item.id);}
  }
  assert.equal(seen.size,2400);
  report.metadata={origins:300,sources:2400,physicalSourceDirectoriesCreated:0,prepareAndReadMs:performance.now()-started,pages:summary(latencies)};
  const directory=join(root,'directory');mkdirSync(directory);
  for(let i=0;i<1024;i++)writeFileSync(join(directory,'entry-'+i+'.txt'),String(i));
  const samples=[{stage:'baseline',...memory(),...pages.status()}], durations=[];const cpuStart=process.cpuUsage();
  for(let cycle=0;cycle<32;cycle++){
    const start=performance.now();let cursor;const names=new Set();
    do {const page=await pages.read({owner:'resource-test',source:'local',path:directory,local:true,limit:128,cursor});for(const item of page.entries){assert.equal(names.has(item.name),false);names.add(item.name);}cursor=page.nextCursor;}while(cursor);
    assert.equal(names.size,1024);durations.push(performance.now()-start);
    if((cycle+1)%8===0)samples.push({stage:'cycle-'+(cycle+1),...memory(),...pages.status()});
  }
  const first=await pages.read({owner:'resource-test',source:'local',path:directory,local:true,limit:1});assert.ok(first.nextCursor);
  await new Promise(done=>setTimeout(done,500));
  assert.equal(pages.status().cursors,0);
  await pages.close();assert.deepEqual(pages.status(),{workers:0,busy:0,cursors:0,retiring:0});
  samples.push({stage:'closed',...memory(),...pages.status()});
  report.native={cycles:32,entriesPerCycle:1024,latency:summary(durations),cpuMicros:process.cpuUsage(cpuStart),samples};
  const appStart=performance.now();let cursor,appCount=0;
  do {const page=appPages.read('app',directory,{cursor,limit:128});appCount+=page.entries.length;cursor=page.nextCursor;}while(cursor);
  assert.equal(appCount,1024);appPages.close();report.app={entries:appCount,elapsedMs:performance.now()-appStart};
  const output=option('--output');if(output)writeFileSync(resolve(output),JSON.stringify(report,null,2)+'\n');
  console.log(JSON.stringify(report,null,2));
} finally {
  appPages.close();await pages.close();plane.database.close();rmSync(root,{recursive:true,force:true});
}
