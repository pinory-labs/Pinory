import { controlPlane } from './control-plane/index.ts';
import { connectionLocations } from './file-connections.ts';
import { streamProjectFile } from './project-file-upload.ts';
import { projectPiWriteIssue } from "./project-pi-layout.ts";
import type { FileUploadRequest, FileUploadResult } from '../../resources/extension-runtime/workspace-contract.ts';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileVersion, replaceFileAtomic } from "../../resources/extension-runtime/server-files.ts";
import { acquireExtensionLock, releaseExtensionLock } from "./extension-resource-locks.ts";
import { enforceExecutionAsync, evaluateExecutionRequest, inspectExecutionFiles, resolveExecutionContext, ExecutionPolicyError, type ExecutionRequest } from "./execution-policy.ts";
import { readProjectRuntimeSettings } from "./project-settings.ts";
import { workspaceAccess, type WorkspaceFileIdentity, type WorkspaceFileReferenceContext } from "./workspace-access.ts";
import { currentSecurityContext } from "./security/context.ts";
import { resolveExtensionDataDirectories } from "../../resources/extension-runtime/extension-data.ts";
import { agentDir, resourcesDir } from "./paths.ts";
import { pathInside } from "./security/resources.ts";
import { notifyExtensionDataChanged } from "./extension-data-events.ts";
import { createSharedFileReference } from "../../resources/extension-runtime/file-references.mjs";
import { isSameOrInsideDirectory, pathKey } from "./path-utils.ts";
import type { WorkspaceFileRequest, WorkspaceFileStat } from "../../resources/extension-runtime/workspace-contract.ts";
import { nativeFilesystem } from './security/native-filesystem.ts';
import { parseSharedFileReference } from '../../resources/extension-runtime/file-references.mjs';
export type { WorkspaceFileRequest } from "../../resources/extension-runtime/workspace-contract.ts";

type Authorize = (request: ExecutionRequest) => Promise<unknown>;
const maxBytes = 15 * 1024 * 1024;
const workspaceReference = (references: WorkspaceFileReferenceContext, path: string) => references.reference(path);
const resolveWorkspacePath = (value: string, references: WorkspaceFileReferenceContext, allowMissing = false) =>
  references.resolve(value, allowMissing);

/** Short host-wide commit lock also coordinates overlapping shared folders and path aliases.
 * Generation, browsing and permission prompts never hold this lock. */
export async function commitWorkspaceFile(request: ExecutionRequest, bytes: Uint8Array, expectedVersion?: string, authorize: Authorize = enforceExecutionAsync,
  references = workspaceAccess.fileReferenceContext(request.projectDir, request), resourceReference = request.resource!) {
  if (bytes.byteLength > maxBytes) throw new Error("文件超过 15 MB");
  const path = references.resolve(resourceReference, true);
  const write: ExecutionRequest = { ...request, capability: "file-write", resourceKind: "path", resource: path };
  await authorize(write);
  const lease = await acquireExtensionLock("pinory.workspace.files", "commit", request.signal ?? currentSecurityContext()?.signal);
  try {
    request.signal?.throwIfAborted();
    const settings = readProjectRuntimeSettings(request.projectDir);
    const check = resolveExecutionContext(write, settings);
    const decision = evaluateExecutionRequest(check, settings);
    if (decision.effect === "deny") throw new ExecutionPolicyError(decision, write);
    const currentReferences = workspaceAccess.fileReferenceContext(request.projectDir, request);
    if (currentReferences.resolve(resourceReference, true) !== path) throw new Error("文件位置已变化或共享权限已撤销，请重新打开");
    replaceFileAtomic(path, bytes, expectedVersion);
    notifyWorkspaceFiles(request.projectDir,path);
    return { status: "saved" as const, path: workspaceReference(references, path), version: fileVersion(bytes) };
  } finally { releaseExtensionLock(lease); }
}
export function notifyWorkspaceFiles(projectDir:string,path:string){const projects=new Set([projectDir]);for(const resource of workspaceAccess.list(projectDir))if(isSameOrInsideDirectory(resource.path,path)||isSameOrInsideDirectory(path,resource.path))for(const participant of resource.participants)if(participant.state==='accepted')projects.add(participant.projectPath);for(const projectDir of projects)notifyExtensionDataChanged({projectDir,extensionId:"workspace",extensionKind:"plugin",sharedFiles:true});}

export async function workspaceFiles(projectDir: string, input: WorkspaceFileRequest, authorize: Authorize = enforceExecutionAsync, identity: Partial<ExecutionRequest> = {}) {
  const references = workspaceAccess.fileReferenceContext(projectDir, identity as WorkspaceFileIdentity);
  if (input.action === "inspect") {
    const paths=input.paths??[input.path??""];
    if(!Array.isArray(paths)||paths.length>500||paths.some(p=>typeof p!=="string"))throw new Error("文件列表无效");
    const settings=readProjectRuntimeSettings(projectDir);
    const requests = paths.map(value => {
      try {
        return { ...identity, projectDir, source: identity.source ?? "pi", capability: "file-read" as const,
          resourceKind: "path" as const, resource: resolveWorkspacePath(value, references), operation: "workspace.inspect" };
      } catch { return undefined; }
    });
    return { entries: inspectExecutionFiles(requests, settings).map((entry, index) => ({ path: paths[index]!, ...entry })) };
  }
  if (input.action === "locations") {
    // The same authorizer filters the project and shared roots for a project-scoped source.
    const data=identity.extensionId ? resolveExtensionDataDirectories({projectDir,id:identity.extensionId,kind:identity.extensionKind,agentDir:identity.extensionAgentDir??agentDir,resourcesDir,dataScopes:identity.extensionDataScopes,installationScope:identity.extensionInstallationScope}) : {};
    const roots = [...Object.entries(data).filter(([key,path])=>key!=="default"&&existsSync(path)).map(([key,path])=>({id:`data-${key}`,name:key==="project"?"App 自有数据":key==="global"?"App 全局数据":"App 默认数据",path,type:"folder",access:key==="system"||key.endsWith("Defaults")?"read":"edit"})),{ id: "project", name: "当前项目", path: projectDir, type: "folder", access: "edit" },
      ];
    const locations=[],settings=readProjectRuntimeSettings(projectDir);
    for (const root of roots) { try { const request={ ...identity, projectDir, source:identity.source??"pi", capability:"file-read" as const,resourceKind:"path" as const,resource:root.path,operation:"workspace.locations" };await authorize(request);const writable=evaluateExecutionRequest(resolveExecutionContext({...request,capability:"file-write"},settings),settings).effect!=="deny";locations.push({...root,access:writable?"edit":"read"}); } catch { /* Unavailable locations do not grant access. */ } }
    const projectKey = pathKey(resolve(projectDir));
    // Registry enumeration never probes a source. Availability and current
    // permissions are checked only when the selected location is opened.
    const originNames=new Map<string,string>();
    const shared = workspaceAccess.list(projectDir).flatMap(resource => {
      const originId=resource.ownerProjectId??'';
      let originName=originNames.get(originId);
      if(!originName){originName=controlPlane().projects.find(originId)?.name??'来源项目';originNames.set(originId,originName);}
      const member = resource.participants.find(member => pathKey(resolve(member.projectPath)) === projectKey);
      return member?.state === 'accepted' ? [{ id: resource.id, name: resource.name, path: createSharedFileReference(resource.id, ""), type: resource.type, access: member.access, originId, originName, availability: "unchecked" as const }] : [];
    });
    return { locations: [...locations.map(location => ({ ...location, path: workspaceReference(references, location.path) })), ...shared, ...connectionLocations(projectDir)] };
  }
  if (["mkdir","move","delete"].includes(input.action)) return mutateWorkspaceFiles(projectDir,input,authorize,identity,references);
  if (!["stat","list","search","read","readBinary","commit"].includes(input.action)) throw new Error("不支持的文件操作");
  const path = resolveWorkspacePath(input.path ?? "",references,input.action==="commit");
  const request:ExecutionRequest={...identity,signal:currentSecurityContext()?.signal,projectDir,source:identity.source??"pi",capability:input.action==="commit"?"file-write":"file-read",resourceKind:"path",resource:path,operation:"workspace."+input.action};
  let settings=readProjectRuntimeSettings(projectDir);
  const canRead=(resource:string,operation="workspace."+input.action)=>evaluateExecutionRequest(
    resolveExecutionContext({...request,capability:"file-read",resource,operation},settings),settings).effect!=="deny";
  const writeHints = (resource: string, operation = 'workspace.' + input.action) => {
    const allowed = (operation: string) => evaluateExecutionRequest(resolveExecutionContext({ ...request, resource, capability: 'file-write', operation }, settings), settings).effect !== 'deny';
    const canWrite = allowed(operation);
    return { canWrite, canDelete: canWrite && resource !== resolve(projectDir) && dirname(resource) !== resource && allowed('workspace.delete') };
  };
  if(input.action==="commit") {
    if(typeof input.text!=="string" && typeof input.contentBase64!=="string")throw new Error("缺少文件内容");
    if(input.contentBase64!==undefined && (input.contentBase64.length>maxBytes*1.4 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(input.contentBase64)))throw new Error("文件内容无效");
    if(input.expectedVersion!==undefined && typeof input.expectedVersion!=="string")throw new Error("文件版本无效");
    return commitWorkspaceFile(request,Buffer.from(input.text??input.contentBase64!,input.text!==undefined?"utf8":"base64"),input.expectedVersion,authorize,references,input.path??"");
  }
  await authorize(request);
  if(resolveWorkspacePath(input.path??"",references)!==path)throw new Error("文件位置已变化，请重试");
  if (input.action === 'stat') {
    const local = isSameOrInsideDirectory(projectDir, path), shared = parseSharedFileReference(input.path ?? '');
    const context = currentSecurityContext();
    const entry = await nativeFilesystem.inspect({ path, local, signal: request.signal,
      owner: JSON.stringify([pathKey(projectDir), identity.source ?? 'pi', identity.extensionKind, identity.extensionId, identity.sessionId ?? context?.sessionId, context?.appConnectionId, identity.chain ?? context?.chain]),
      source: shared ? 'share:' + shared.id : local ? 'project:' + pathKey(projectDir) : 'directory:' + pathKey(dirname(path)) });
    request.signal?.throwIfAborted();
    if (resolveWorkspacePath(input.path ?? '', references) !== path) throw new Error('文件位置已变化，请重试');
    settings = readProjectRuntimeSettings(projectDir);
    const current = evaluateExecutionRequest(resolveExecutionContext(request, settings), settings);
    if (current.effect === 'deny') throw new ExecutionPolicyError(current, request);
    return { ...entry, path: workspaceReference(references, path), ...writeHints(path) };
  }
  if(input.action==="list") {
    const limit = boundedInteger(input.limit, 1, 500, 200);
    if (input.cursor !== undefined && typeof input.cursor !== 'string') throw new Error('目录游标无效');
    const local = isSameOrInsideDirectory(projectDir, path);
    const shared = parseSharedFileReference(input.path ?? '');
    const source = shared?.id ?? (!local ? workspaceAccess.list(projectDir).find(item => isSameOrInsideDirectory(item.path, path))?.id : undefined);
    const context = currentSecurityContext();
    const page = await nativeFilesystem.read({ path, cursor: input.cursor, limit, showHidden: input.showHidden,
      owner: JSON.stringify([pathKey(projectDir), identity.source ?? 'pi', identity.extensionKind, identity.extensionId, identity.sessionId ?? context?.sessionId, context?.appConnectionId, identity.chain ?? context?.chain]),
      source: source ? 'share:' + source : local ? 'project:' + pathKey(projectDir) : 'directory:' + pathKey(path), local, signal: request.signal });
    // The OS read yielded: an invitation or root can have changed meanwhile.
    // This resolves fresh grants; the cursor is never an authority cache.
    if (resolveWorkspacePath(input.path ?? '', references) !== path) throw new Error('文件位置已变化，请重新打开目录');
    settings = readProjectRuntimeSettings(projectDir);
    const current = evaluateExecutionRequest(resolveExecutionContext(request, settings), settings);
    if (current.effect === 'deny') throw new ExecutionPolicyError(current, request);
    const entries: WorkspaceFileStat[] = [];
    for (const item of page.entries.sort((a,b)=>Number(b.directory)-Number(a.directory)||a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }))) {
      const child=join(path,item.name);
      if(!canRead(child,"workspace.list"))continue;
      entries.push({...item,path:workspaceReference(references,child),...writeHints(child)});
    }
    return {path:workspaceReference(references,path),...writeHints(path),entries,...(page.nextCursor?{nextCursor:page.nextCursor}:{})};
  }
  if(input.action==="search") {
    if(typeof input.query!=="string") throw new Error("缺少搜索内容");
    const needle=input.query.trim().toLocaleLowerCase(),limit=boundedInteger(input.limit,1,200,200),started=Date.now();
    const pending=[path],entries:WorkspaceFileStat[]=[];
    let scanned=0,truncated=false,processingMs=0;
    const ignored=new Set([".git","node_modules","runtime","userdata","dist",".vite"]);
    const local = isSameOrInsideDirectory(projectDir, path), shared = parseSharedFileReference(input.path ?? '');
    const context = currentSecurityContext();
    await nativeFilesystem.withReader({ path, local, signal: request.signal,
      owner: JSON.stringify([pathKey(projectDir), identity.source ?? 'pi', identity.extensionKind, identity.extensionId, identity.sessionId ?? context?.sessionId, context?.appConnectionId, identity.chain ?? context?.chain]),
      source: shared ? 'share:' + shared.id : local ? 'project:' + pathKey(projectDir) : 'directory:' + pathKey(path) }, async read => {
      while (pending.length && !truncated) {
        const directory = pending.pop()!;
        if (!canRead(directory, 'workspace.search')) continue;
        let done = false;
        while (!done) {
          request.signal?.throwIfAborted();
          if (scanned >= 20_000 || processingMs >= 500 || Date.now() - started >= 5_000) { truncated = true; break; }
          const page = await read(directory, { limit: Math.min(200, 20_000 - scanned), showHidden: input.showHidden });
          const processingStarted = performance.now();
          // The OS read yielded. Results and any descent must use current authority.
          if (resolveWorkspacePath(input.path ?? '', references) !== path) throw new Error('文件位置已变化，请重新搜索');
          settings = readProjectRuntimeSettings(projectDir);
          const current = evaluateExecutionRequest(resolveExecutionContext(request, settings), settings);
          if (current.effect === 'deny') throw new ExecutionPolicyError(current, request);
          done = page.done;
          for (const item of page.entries) {
            if (processingMs + performance.now() - processingStarted >= 500) { truncated = true; break; }
            scanned++;
            const child = join(directory, item.name);
            if (!canRead(child, 'workspace.search')) continue;
            if (needle && item.name.toLocaleLowerCase().includes(needle)) entries.push({ ...item, path: workspaceReference(references, child), ...writeHints(child) });
            if (entries.length >= limit) { truncated = true; break; }
            if (item.directory && !ignored.has(item.name)) pending.push(child);
          }
          processingMs += performance.now() - processingStarted;
          if (truncated) break;
        }
      }
    });
    entries.sort((a,b)=>a.name.localeCompare(b.name,undefined,{numeric:true,sensitivity:'base'}));
    return {entries,scanned,truncated};
  }
  const local = isSameOrInsideDirectory(projectDir, path), shared = parseSharedFileReference(input.path ?? '');
  const context = currentSecurityContext();
  const result = await nativeFilesystem.readFile({ path, local, signal: request.signal,
    owner: JSON.stringify([pathKey(projectDir), identity.source ?? 'pi', identity.extensionKind, identity.extensionId, identity.sessionId ?? context?.sessionId, context?.appConnectionId, identity.chain ?? context?.chain]),
    source: shared ? 'share:' + shared.id : local ? 'project:' + pathKey(projectDir) : 'directory:' + pathKey(dirname(path)) });
  request.signal?.throwIfAborted();
  // Reads yield to Core. Never return bytes using authority from before that yield.
  if (resolveWorkspacePath(input.path ?? '', references) !== path) throw new Error('文件位置已变化或共享权限已撤销，请重新打开');
  settings = readProjectRuntimeSettings(projectDir);
  const current = evaluateExecutionRequest(resolveExecutionContext(request, settings), settings);
  if (current.effect === 'deny') throw new ExecutionPolicyError(current, request);
  const bytes = Buffer.from(result.bytes.buffer, result.bytes.byteOffset, result.bytes.byteLength);
  const metadata = { name: basename(path), path: workspaceReference(references, path), version: result.version };
  return input.action === 'readBinary'
    ? { ...metadata, size: bytes.length, contentBase64: bytes.toString('base64') }
    : { ...metadata, text: bytes.toString('utf8') };
}

async function mutateWorkspaceFiles(projectDir:string,input:WorkspaceFileRequest,authorize:Authorize,identity:Partial<ExecutionRequest>,references:WorkspaceFileReferenceContext) {
  const values=input.paths??[input.path??""];
  if(!Array.isArray(values)||!values.length||values.length>100||values.some(p=>typeof p!=="string"||!p))throw new Error("请选择 1 至 100 个文件");
  const paths=[...new Set(values.map(p=>resolveWorkspacePath(p,references,input.action==="mkdir")))];
  if(paths.some(p=>p===resolve(projectDir)||dirname(p)===p))throw new Error("不能移动或删除根目录");
  if(input.name!==undefined&&(!input.name.trim()||/[\\/\x00-\x1f<>:"|?*]/.test(input.name)||[".",".."].includes(input.name)))throw new Error("文件名称无效");
  const destination=input.action==="move"?resolveWorkspacePath(input.destination??"",references,true):undefined;
  const moves=input.action==="move"?paths.map(path=>({source:path,target:resolve(destination!,input.name??basename(path))})):[];
  if(input.name&&paths.length!==1)throw new Error("重命名一次只能处理一个文件");
  const requests=[...paths,...moves.map(m=>m.target)].map((resource,index)=>({...identity,projectDir,source:identity.source??"pi",capability:"file-write" as const,resourceKind:"path" as const,resource,operation:input.action==="move" && index<paths.length?"workspace.move.source":"workspace."+input.action,signal:currentSecurityContext()?.signal}));
  for(const request of requests)await authorize(request);
  const lease=await acquireExtensionLock("pinory.workspace.files","commit",currentSecurityContext()?.signal);
  try {
    currentSecurityContext()?.signal?.throwIfAborted();
    const settings=readProjectRuntimeSettings(projectDir);
    const check=(path:string,operation=requests[0]!.operation)=>{references.resolve(references.reference(path),true);const request={...requests[0]!,operation,resource:path};const decision=evaluateExecutionRequest(resolveExecutionContext(request,settings),settings);if(decision.effect==="deny")throw new ExecutionPolicyError(decision,request);};
    for(const request of requests)check(request.resource!, request.operation);
    // Check every descendant against the project/share boundary, including links.
    let count=0;
    const tree=(path:string,target?:string)=>{check(path);const dir=statSync(path).isDirectory();
      if(target){const issue=projectPiWriteIssue(projectDir,target,dir?"directory":"file");if(issue)throw new Error(issue);}
      if(!dir)return;for(const item of readdirSync(path,{withFileTypes:true})){if(++count>50_000)throw new Error("目录过大，请分批操作");if(item.isSymbolicLink())throw new Error("目录包含链接，请先单独处理");tree(join(path,item.name),target&&join(target,item.name));}};
    if(input.action!=="mkdir")for(const path of paths)tree(path,moves.find(m=>m.source===path)?.target);
    if(input.action==="mkdir"){for(const path of paths){mkdirSync(path);notifyWorkspaceFiles(projectDir,path);}return{paths:paths.map(p=>workspaceReference(references,p))};}
    if(input.action==="delete"){const roots=paths.filter(p=>!paths.some(other=>other!==p&&pathInside(other,p)));for(const path of roots){rmSync(path,{recursive:true});notifyWorkspaceFiles(projectDir,path);}return{paths:roots.map(p=>workspaceReference(references,p))};}
    if(new Set(moves.map(m=>m.target)).size!==moves.length)throw new Error("目标文件名重复");
    for(const move of moves){if(move.target===move.source)continue;if(pathInside(move.source,move.target))throw new Error("不能把文件夹移到自身里面");if(existsSync(move.target))throw new Error("目标已经存在");if(statSync(move.source).dev!==statSync(dirname(move.target)).dev)throw new Error("跨磁盘移动请先复制并确认，再删除原件");}
    const done:typeof moves=[];
    try{for(const move of moves)if(move.target!==move.source){renameSync(move.source,move.target);done.push(move);}}catch(error){for(const move of done.reverse())try{renameSync(move.target,move.source);}catch{/* Report the original failure; never delete a surviving copy. */}throw error;}
    for(const move of moves){notifyWorkspaceFiles(projectDir,move.source);notifyWorkspaceFiles(projectDir,move.target);}return{paths:moves.map(m=>workspaceReference(references,m.target))};
  }finally{releaseExtensionLock(lease);}
}

function boundedInteger(value:number|undefined,min:number,max:number,fallback:number):number {
  if(!Number.isFinite(value))return fallback;
  return Math.min(max,Math.max(min,Math.trunc(value!)));
}

/** Generic, authority-checked create stream; no file-manager UI or naming policy. */
export async function uploadWorkspaceFile(projectDir: string, input: FileUploadRequest, authorize: Authorize = enforceExecutionAsync, identity: Partial<ExecutionRequest> = {}): Promise<FileUploadResult> {
  if (!input || typeof input.path !== 'string' || !input.body?.[Symbol.asyncIterator]) throw new Error('Invalid file upload');
  const refs=workspaceAccess.fileReferenceContext(projectDir,identity);
  const path=refs.resolve(input.path,true);
  const request:ExecutionRequest={...identity,projectDir,source:identity.source??'pi',capability:'file-write',resourceKind:'path',resource:path,operation:'workspace.upload',signal:input.signal};
  await authorize(request);
  const result=await streamProjectFile(projectDir,path,input.body,{signal:input.signal,contentLength:input.contentLength,validate:async()=>{
    if(workspaceAccess.fileReferenceContext(projectDir,identity).resolve(input.path,true)!==path)throw new Error('共享已撤销或文件位置已变化');
    await authorize(request);
  }});
  notifyWorkspaceFiles(projectDir,path);
  return {...result,path:refs.reference(path)};
}
