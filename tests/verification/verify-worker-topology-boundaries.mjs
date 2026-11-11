// A0: actual extension Worker runtime in both topologies; temporary projects only.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { LocalExtensionWorker } from "../../app/core/extension-local-worker.ts";
import { WorkerRpc } from "../../app/core/security/worker-rpc.ts";

const root = mkdtempSync(join(tmpdir(), "pinory-topology-boundaries-"));
const report = { node: process.version, platform: process.platform, results: [] };
const hosts = [], workers = [], calls = [];
const nativeLibrary = createRequire(import.meta.url).resolve('lightningcss');
const source = `import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path'; import {spawn,execFileSync} from 'node:child_process';
import {createRequire} from 'node:module'; import {dependencyResource} from 'probe-dependency';
export async function serve({context,signal}) {
 const mode=context.url.pathname.slice(1), response=context.response;
 if(mode==='paths') {
  const {transform}=createRequire(import.meta.url)(${JSON.stringify(nativeLibrary)});
  const css=transform({filename:'probe.css',code:Buffer.from('a { color: red; }'),minify:true}).code.toString();
  const data=join(context.projectDir,'.pi','data',context.extensionId,'probe.txt');
  writeFileSync(data,context.extensionId);
  response.end(JSON.stringify({cwd:process.cwd(),dependency:dependencyResource,native:css,
    data:readFileSync(data,'utf8'),childCwd:execFileSync(process.execPath,['-e','process.stdout.write(process.cwd())'],{cwd:context.packageDir}).toString()}));return;
 }
 if(mode==='crash') { setTimeout(()=>{throw new Error('controlled Worker exception')},5); await new Promise(()=>{}); }
 if(mode==='slow') { await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true})); writeFileSync(join(context.projectDir,context.extensionId+'.cancelled'),'yes'); return; }
 if(mode==='spawn') { const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'}); child.unref(); response.end(String(child.pid));return; }
 await context.pinory.extensions.notifyDataChanged({scope:'project'});
 if(mode==='stream') { response.write('first:'); await new Promise(resolve=>setTimeout(resolve,50)); response.end('x'.repeat(1024*1024)); return; }
 response.end(JSON.stringify({id:context.extensionId,project:context.projectDir,resource:readFileSync(new URL('./resource.txt',import.meta.url),'utf8')}));
}`;
function project(name) {
 const directory=join(root,name);mkdirSync(directory);return directory;
}
function init(projectDir,id) {
 const pluginPath=join(projectDir,id),data=join(projectDir,'.pi','data',id);
 mkdirSync(pluginPath,{recursive:true});mkdirSync(data,{recursive:true});
 const dependency=join(pluginPath,'node_modules','probe-dependency');mkdirSync(dependency,{recursive:true});
 writeFileSync(join(dependency,'package.json'),JSON.stringify({type:'module',exports:'./index.mjs'}));
 writeFileSync(join(dependency,'resource.txt'),id);
 writeFileSync(join(dependency,'index.mjs'),"import {readFileSync} from 'node:fs';export const dependencyResource=readFileSync(new URL('./resource.txt',import.meta.url),'utf8');");
 writeFileSync(join(pluginPath,'api.mjs'),source);writeFileSync(join(pluginPath,'resource.txt'),id);
 return {projectDir,pluginPath,pluginId:id,extensionKind:'app',localModule:true,moduleRuntime:true,
   data:{project:data,default:data},resource:{kind:'app',manifest:{id,name:id}},config:{effective:{}}};
}
async function host(projectDir) {
 const child=spawn(process.execPath,['--experimental-strip-types',resolve(import.meta.dirname,'../fixtures/project-extension-worker-host.mjs')],{cwd:projectDir,stdio:['pipe','pipe','pipe'],windowsHide:true});
 let stderr='';child.stderr.on('data',chunk=>stderr+=chunk);
 const exited=once(child,'exit');
 const rpc=new WorkerRpc(child.stdout,child.stdin,async(method,{value,signal})=>{
   if(method==='project.worker.exited') return;
   assert.equal(method,'project.host');return dispatch(value.id,value.method,value.value,signal);
 });
 const value={child,rpc,exited,get stderr(){return stderr;}};hosts.push(value);return value;
}
async function dispatch(id,method,value,signal) {
 if(method==='extensions.notifyDataChanged') {
   calls.push({id,method,callId:value.callId});
   // Represent a delayed authority decision without dropping the bound caller.
   await new Promise(resolve=>setTimeout(resolve,3));signal.throwIfAborted();return;
 }
 if(method==='module.complete'||method==='resources.changed') return;
 throw new Error('Unexpected host operation '+method);
}
async function worker(topology,projectHost,projectDir,id) {
 let call,close;
 if(topology==='thread') {
   const actual=await LocalExtensionWorker.start((method,request)=>dispatch(id,method,request.value,request.signal));
   call=(method,value,options)=>actual.rpc.call(method,value,options);close=()=>actual.close();
 } else {
   await projectHost.rpc.call('project.worker.create',{id});
   call=(method,value,options)=>projectHost.rpc.call('project.worker.call',{id,method,value},options);
   close=()=>projectHost.rpc.call('project.worker.close',{id});
 }
 const item={call,close};workers.push(item);await call('extension.init',init(projectDir,id));return item;
}
async function request(worker,projectDir,id,mode,options) {
 await worker.call('extension.prepare',{id,operation:{mode:'http',entry:'api.mjs',handler:'serve',url:'http://fixture/'+mode,context:{projectDir,sessionId:id}}});
 return worker.call('extension.request',{id,input:{method:'GET',headers:[]}},options);
}
async function body(worker,id) {
 const chunks=[];let count=0;
 for(;;){const item=await worker.call('extension.response.pull',{id});if(item.done)break;count++;chunks.push(Buffer.from(item.data,'base64'));}
 return {text:Buffer.concat(chunks).toString(),chunks:count};
}
const alive=pid=>{try{process.kill(pid,0);return true;}catch{return false;}};
const wait=async check=>{const deadline=Date.now()+7000;while(!check()){assert.ok(Date.now()<deadline,'cleanup deadline');await new Promise(resolve=>setTimeout(resolve,25));}};
try {
 for(const topology of ['thread','project-process']) {
   calls.length=0;
   const one=project(topology+'-one'),two=project(topology+'-two');
   const a=topology==='project-process'?await host(one):null;
   const b=topology==='project-process'?await host(two):null;
   const at=performance.now();
   const [first,second,other]=await Promise.all([worker(topology,a,one,'first'),worker(topology,a,one,'second'),worker(topology,b,two,'other')]);
   const coldMs=performance.now()-at;
   await Promise.all([[first,one,'first'],[second,one,'second'],[other,two,'other']].map(async([target,dir,id])=>{
     await request(target,dir,id,'identity');const result=JSON.parse((await body(target,id)).text);
     assert.deepEqual(result,{id,project:dir,resource:id});
   }));
   assert.deepEqual(calls.splice(0).map(call=>call.id).sort(),['first','other','second']);
   for (const [target,dir,id] of [[first,one,'first'],[second,one,'second'],[other,two,'other']]) {
     await request(target,dir,'path-'+id,'paths'); const result=JSON.parse((await body(target,'path-'+id)).text);
     assert.deepEqual(result,{cwd:topology==='thread'?process.cwd():dir,dependency:id,native:'a{color:red}',data:id,childCwd:join(dir,id)});
   }
   const streaming=performance.now();await request(first,one,'large','stream');
   const initial=await first.call('extension.response.pull',{id:'large'});
   assert.equal(Buffer.from(initial.data,'base64').toString(),'first:');
   const remaining=await body(first,'large');assert.equal(remaining.text.length,1024*1024);assert.ok(remaining.chunks>1);
   const cancellation=new AbortController();const pending=request(first,one,'cancel','slow',{signal:cancellation.signal});
   await new Promise(resolve=>setTimeout(resolve,35));cancellation.abort();
   await assert.rejects(pending,/aborted/);await first.call('extension.cancel',{id:'cancel'});
   await wait(()=>existsSync(join(one,'first.cancelled')));
   await request(first,one,'child','spawn');const childPid=Number((await body(first,'child')).text);assert.ok(alive(childPid));
   await first.close();await wait(()=>!alive(childPid));
   const replacement=await worker(topology,a,one,'first');await request(replacement,one,'replacement','identity');
   assert.equal(JSON.parse((await body(replacement,'replacement')).text).id,'first');
   const crash=request(second,one,'crash','crash');await assert.rejects(crash,/exited|closed|exception/i);
   await request(other,two,'surviving','identity');assert.equal(JSON.parse((await body(other,'surviving')).text).id,'other');
   let projectCrashIsolated=null;
   if(a){await assert.rejects(a.rpc.call('project.crash'));await a.exited;assert.equal(a.child.exitCode,86);
     await request(other,two,'after-project-crash','identity');await body(other,'after-project-crash');projectCrashIsolated=true;}
   await other.close();if(!a)await replacement.close();
   if(b){await b.rpc.call('project.dispose');b.rpc.close();b.child.kill();await b.exited;assert.equal(alive(b.child.pid),false);}
   report.results.push({topology,coldMs,streamMs:performance.now()-streaming,largeBytes:remaining.text.length,largeChunks:remaining.chunks,
     concurrentIdentities:true,bidirectionalApi:true,packageResource:true,streamBeforeCompletion:true,cancelled:true,
     childReaped:true,workerReload:true,workerCrashIsolated:true,projectCrashIsolated,emptyProjectReaped:true});
 }
 report.passed=true;
 const output=process.argv[2];if(output)writeFileSync(output,JSON.stringify(report,null,2));
 console.log(JSON.stringify(report,null,2));
}finally{
 await Promise.allSettled(workers.map(item=>item.close()));
 for(const item of hosts){item.rpc.close();if(item.child.exitCode===null)item.child.kill();}
 await Promise.allSettled(hosts.map(item=>item.exited));
 rmSync(root,{recursive:true,force:true,maxRetries:10,retryDelay:100});
}
