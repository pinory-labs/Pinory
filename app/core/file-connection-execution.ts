import { findFileConnection, fileConnectionCredential, fileConnectionCredentialGeneration, type FileConnection } from './file-connections.ts';
import { createSharedFileReference, parseSharedFileReference } from '../../resources/extension-runtime/file-references.mjs';
import type { WorkspaceFileRequest } from '../../resources/extension-runtime/workspace-contract.ts';
import type { ExecutionRequest } from './execution-policy.ts';
import { evaluateExecutionRequest, resolveExecutionContext } from './execution-policy.ts';
import { readProjectRuntimeSettings } from './project-settings.ts';
import type { NativeExecutionSources, NativeSourceBinding } from './system/native-source-view.ts';
import { revokeNativeFileSource } from './system/docker-native-sources.ts';

type Options={projectDir:string;sources?:NativeExecutionSources;signal:AbortSignal;identity?:Partial<ExecutionRequest>;authorize(request:any,signal?:AbortSignal):Promise<unknown>;bindGrant(value:any):void};
const unavailable=()=>Object.assign(new Error('此执行环境未绑定原生服务器连接，请在隔离项目中使用受管执行'),{code:'SOURCE_UNSUPPORTED'});
function fresh(options:Options,source:FileConnection){const current=findFileConnection(options.projectDir,source.id);
  if(!current||current.revision!==source.revision){void revokeNativeFileSource(source.id).catch(()=>{});throw new Error('服务器连接已改变或已经断开');}options.signal.throwIfAborted();}
async function binding(options:Options,source:FileConnection,write=false):Promise<NativeSourceBinding>{
  if(!options.sources)throw unavailable();
  if(write&&source.access!=='edit')throw new Error('共享目录只读');
  const resource=createSharedFileReference(source.id,'');
  for(const capability of ['file-read',...(source.access==='edit'?['file-write']:[])] as const){
    const grant=await options.authorize({capability:capability as 'file-read'|'file-write',resourceKind:'generic',resource,operation:'files.connection.native'},options.signal);options.bindGrant(grant);
  }
  const network=await options.authorize({capability:'network-access',resourceKind:'network',resource:source.url,networkHost:source.url,operation:'files.connection.connect'},options.signal);options.bindGrant(network);
  if(source.credentialRef){const grant=await options.authorize({capability:'credential-use',resourceKind:'generic',resource:source.credentialRef.provider+':'+source.credentialRef.id,operation:'files.connection.credential'},options.signal);options.bindGrant(grant);}
  const provider=source.credentialRef?.provider,generation=provider?fileConnectionCredentialGeneration(provider):0;
  const assertCurrent=()=>{fresh(options,source);if(provider&&fileConnectionCredentialGeneration(provider)!==generation)throw new Error('共享凭据已失效，请重新连接');};
  const credential=options.sources.contains?.(source.id,source.revision)?undefined:await fileConnectionCredential(options.projectDir,source,options.signal);assertCurrent();
  return {id:source.id,revision:source.revision,root:'',access:source.access,protocol:{url:source.url,hostKey:source.hostKey,assertCurrent,...(provider?{credentialProvider:provider,credentialGeneration:generation}:{}),...(credential?{credential}:{})}};
}
/** Undefined means a different domain owns this reference. No probing is done. */
export async function connectionNativePath(options:Options,path:string):Promise<string|undefined>{
  const parsed=parseSharedFileReference(path);if(!parsed)return undefined;
  const source=findFileConnection(options.projectDir,path);if(!source)return undefined;
  const sourceBinding=await binding(options,source),root=await options.sources!.mount(sourceBinding,options.signal);fresh(options,source);
  return parsed.relativePath?root+'/'+parsed.relativePath:root;
}
export async function connectionFileRequest(options:Options,input:WorkspaceFileRequest):Promise<{result:unknown}|undefined>{
  const paths=input.paths??[input.path??''];if(!Array.isArray(paths)||paths.length>500)throw new Error('文件列表无效');
  const source=paths.map(path=>parseSharedFileReference(path)?findFileConnection(options.projectDir,path):undefined).find(Boolean);if(!source)return undefined;
  const child=(path:string)=>{const value=parseSharedFileReference(path);if(!value||value.id!==source.id)throw new Error('跨来源移动请先复制文件；本次操作需要同一来源');return value.relativePath;};
  if(input.action==='inspect'){
    const settings=readProjectRuntimeSettings(options.projectDir);
    const check=(capability:'file-read'|'file-write')=>evaluateExecutionRequest(resolveExecutionContext({...options.identity,projectDir:options.projectDir,source:options.identity?.source??'app',capability,resourceKind:'generic',resource:createSharedFileReference(source.id,''),operation:'files.connection.inspect'},settings),settings).effect!=='deny';
    const canRead=check('file-read'),canWrite=canRead&&source.access==='edit'&&check('file-write');
    return {result:{entries:paths.map(path=>({path,canRead,canWrite,canDelete:canWrite&&Boolean(child(path))}))}};
  }
  const request={...input,...(input.path!==undefined?{path:child(input.path)}:{}),...(input.paths?{paths:input.paths.map(child)}:{}),...(input.destination!==undefined?{destination:child(input.destination)}:{})};
  if(!options.sources?.request)throw unavailable();
  const sourceBinding=await binding(options,source,['commit','mkdir','move','delete'].includes(input.action));
  const result=await options.sources.request(sourceBinding,request,options.signal) as any;fresh(options,source);
  const ref=(path:string)=>createSharedFileReference(source.id,path);
  if(result?.entries)result.entries=result.entries.map((entry:any)=>({...entry,path:ref(entry.path)}));
  if(typeof result?.path==='string')result.path=ref(result.path);
  return {result};
}
