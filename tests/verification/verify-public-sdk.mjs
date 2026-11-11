import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, cpSync, symlinkSync, writeFileSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { createExtensionHostHttp } from '../../app/core/security/extension-host-http.ts';
import { streamProjectFile } from '../../app/core/project-file-upload.ts';
import { currentSecurityContext } from '../../app/core/security/context.ts';
import { verificationTemp } from './context.mjs';

const source=resolve(import.meta.dirname,'../..'),root=mkdtempSync(join(verificationTemp(),'pinory-public-sdk-'));
const checks=[];let server,gateway;
async function run(args,cwd=root){
  const child=spawn(process.execPath,args,{cwd,windowsHide:true,stdio:['ignore','pipe','pipe']});let output='';
  child.stdout.on('data',chunk=>{output+=chunk;});child.stderr.on('data',chunk=>{output+=chunk;});
  const [code]=await once(child,'exit');assert.equal(code,0,output);return output;
}
try{
  cpSync(join(source,'resources/extension-runtime'),join(root,'sdk'),{recursive:true});
  symlinkSync(join(source,'node_modules'),join(root,'node_modules'),process.platform==='win32'?'junction':'dir');
  writeFileSync(join(root,'package.json'),JSON.stringify({type:'module'}));
  writeFileSync(join(root,'consumer.ts'),[
    'import {getPinoryHostApi,type SecurityExecutionRequest} from "./sdk/pinory-host.ts";',
    'import type {UiTool} from "./sdk/app-client.ts";',
    'const capability:SecurityExecutionRequest["capability"]="file-sharing";void capability;',
    'const tool:UiTool={name:"test",description:"test",inputSchema:{type:"object",properties:{name:{type:"string"}}},execute:()=>({})};void tool;',
    'const api=getPinoryHostApi("fixture",".","app");void api.files.sources({action:"list",limit:10});',
    'void api.files.upload({path:"result.bin",body:{async *[Symbol.asyncIterator](){yield new Uint8Array([1]);}}});'
  ].join('\n'));
  await run([join(source,'node_modules/typescript/bin/tsc'),'--noEmit','--module','NodeNext','--moduleResolution','NodeNext','--target','ES2022','--allowImportingTsExtensions','--strict','--skipLibCheck','consumer.ts']);
  assert.equal(existsSync(join(root,'app')),false);checks.push('Standalone frontend/backend consumer typechecks without Core source');
  const storage=join(root,'project');mkdirSync(storage);
  const api={cwd:storage,extensionId:'fixture',extensionKind:'app',files:{
    async sources(input){assert.equal(currentSecurityContext()?.extensionCallId,'bound');assert.deepEqual(input,{action:'list',limit:10});return {kind:'sources',sources:[]};},
    async upload(input){assert.equal(currentSecurityContext()?.extensionCallId,'bound');assert.equal(input.path,'result.bin');const result=await streamProjectFile(storage,join(storage,input.path),input.body,{signal:input.signal,contentLength:input.contentLength});return {path:input.path,...result};}
  }};
  gateway=createExtensionHostHttp({api,token:'fixture-token',context:()=>({projectDir:storage,extensionCallId:'bound'})});
  server=createServer((request,response)=>{void gateway.handle(request,response);});server.listen(0,'127.0.0.1');await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  writeFileSync(join(root,'runtime.mjs'),[
    'import assert from "node:assert/strict";',
    'import {getPinoryHostApi} from "./sdk/pinory-host.ts";',
    'const origin='+JSON.stringify(origin)+';',
    'const headers={authorization:"Bearer fixture-token","x-pinory-context":"bound"};',
    'globalThis.__pinoryExtensionHostApi={get(identity){assert.deepEqual(identity,{extensionId:"fixture",cwd:".",extensionKind:"app"});return {files:{',
    'sources:async input=>(await (await fetch(origin+"/v1/call/files.sources",{method:"POST",headers:{...headers,"content-type":"application/json"},body:JSON.stringify(input)})).json()).result,',
    'upload:async input=>{const iterator=input.body[Symbol.asyncIterator]();const body=new ReadableStream({async pull(controller){const item=await iterator.next();if(item.done)controller.close();else controller.enqueue(item.value);},async cancel(){await iterator.return?.();}});return (await (await fetch(origin+"/v1/files/upload?path="+encodeURIComponent(input.path),{method:"POST",headers,body,duplex:"half"})).json()).result;}',
    '}};}};',
    'const api=getPinoryHostApi("fixture",".","app");assert.deepEqual(await api.files.sources({action:"list",limit:10}),{kind:"sources",sources:[]});',
    'const result=await api.files.upload({path:"result.bin",body:{async *[Symbol.asyncIterator](){for(let i=0;i<32;i++)yield new Uint8Array(65536).fill(7);}}});assert.equal(result.bytes,2*1024*1024);console.log("runtime-ok");'
  ].join('\n'));
  assert.match(await run(['runtime.mjs']),/runtime-ok/);assert.equal(readFileSync(join(storage,'result.bin')).length,2*1024*1024);
  checks.push('Independent SDK consumer uses bound real HTTP transport and commits 2 MiB streamed file');
  const report={checks,scope:'Public SDK packaging/type/runtime with injected Host registry and real HTTP gateway; not external protocol or independent production dependencies'};
  if(process.env.PINORY_VERIFY_OUTPUT){mkdirSync(process.env.PINORY_VERIFY_OUTPUT,{recursive:true});writeFileSync(join(process.env.PINORY_VERIFY_OUTPUT,'sdk-result.json'),JSON.stringify(report,null,2));}
  console.log(JSON.stringify(report));
}finally{await gateway?.stop();if(server){server.closeAllConnections();await new Promise(done=>server.close(done));}rmSync(root,{recursive:true,force:true,maxRetries:6,retryDelay:100});}
