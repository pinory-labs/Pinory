import { constants, closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileVersion, replaceFileAtomic, serverFilePath } from "../../resources/extension-runtime/server-files.ts";
import { acquireExtensionLock, releaseExtensionLock } from "./extension-resource-locks.ts";
import { enforceExecutionAsync, evaluateExecutionRequest, resolveExecutionContext, ExecutionPolicyError, type ExecutionRequest } from "./execution-policy.ts";
import { readProjectRuntimeSettings } from "./project-settings.ts";
import { workspaceAccess, type WorkspaceFileIdentity, type WorkspaceFileReferenceContext } from "./workspace-access.ts";
import { currentSecurityContext } from "./security/context.ts";
import { resolveExtensionDataDirectories } from "../../resources/extension-runtime/extension-data.ts";
import { agentDir, resourcesDir } from "./paths.ts";
import { pathInside } from "./security/resources.ts";
import { notifyExtensionDataChanged } from "./extension-data-events.ts";
import type { WorkspaceFileRequest } from "../../resources/extension-runtime/workspace-contract.ts";
export type { WorkspaceFileRequest } from "../../resources/extension-runtime/workspace-contract.ts";

type Authorize = (request: ExecutionRequest) => Promise<unknown>;
const maxBytes = 15 * 1024 * 1024;
const workspaceReference = (references: WorkspaceFileReferenceContext, path: string) => references.reference(path);
const resolveWorkspacePath = (projectDir: string, value: string, references: WorkspaceFileReferenceContext, allowMissing = false) =>
  serverFilePath(projectDir, references.resolve(value, allowMissing), allowMissing);

/** Short host-wide commit lock also coordinates overlapping shared folders and path aliases.
 * Generation, browsing and permission prompts never hold this lock. */
export async function commitWorkspaceFile(request: ExecutionRequest, bytes: Uint8Array, expectedVersion?: string, authorize: Authorize = enforceExecutionAsync,
  references = workspaceAccess.fileReferenceContext(request.projectDir, request)) {
  if (bytes.byteLength > maxBytes) throw new Error("文件超过 15 MB");
  const path = serverFilePath(request.projectDir, references.resolve(request.resource!, true), true);
  const write: ExecutionRequest = { ...request, capability: "file-write", resourceKind: "path", resource: path };
  await authorize(write);
  const lease = await acquireExtensionLock("pinory.workspace.files", "commit", request.signal ?? currentSecurityContext()?.signal);
  try {
    request.signal?.throwIfAborted();
    const settings = readProjectRuntimeSettings(request.projectDir);
    const check = resolveExecutionContext(write, settings);
    const decision = evaluateExecutionRequest(check, settings);
    if (decision.effect === "deny") throw new ExecutionPolicyError(decision, write);
    if (serverFilePath(request.projectDir, request.resource, true) !== path) throw new Error("文件位置已变化，请重新打开");
    replaceFileAtomic(path, bytes, expectedVersion);
    notifyWorkspaceFiles(request.projectDir,path);
    return { status: "saved" as const, path: workspaceReference(references, path), version: fileVersion(bytes) };
  } finally { releaseExtensionLock(lease); }
}
function notifyWorkspaceFiles(projectDir:string,path:string){const projects=new Set([projectDir]);for(const resource of workspaceAccess.list())if(pathInside(resource.path,path)||pathInside(path,resource.path))for(const participant of resource.participants)projects.add(participant.projectPath);for(const projectDir of projects)notifyExtensionDataChanged({projectDir,extensionId:"workspace",extensionKind:"plugin",sharedFiles:true});}

export async function workspaceFiles(projectDir: string, input: WorkspaceFileRequest, authorize: Authorize = enforceExecutionAsync, identity: Partial<ExecutionRequest> = {}) {
  const references = workspaceAccess.fileReferenceContext(projectDir, identity as WorkspaceFileIdentity);
  if (input.action === "inspect") {
    const paths=input.paths??[input.path??""];
    if(!Array.isArray(paths)||paths.length>500||paths.some(p=>typeof p!=="string"))throw new Error("文件列表无效");
    const settings=readProjectRuntimeSettings(projectDir);
    return {entries:paths.map(value=>{
      try {
        const path=resolveWorkspacePath(projectDir,value,references);
        const request={...identity,projectDir,source:identity.source??"pi",resourceKind:"path" as const,resource:path,operation:"workspace.inspect"};
        const allowed=(capability:"file-read"|"file-write",operation=request.operation)=>evaluateExecutionRequest(resolveExecutionContext({...request,capability,operation},settings),settings).effect!=="deny";
        const canRead=allowed("file-read"),canWrite=canRead&&allowed("file-write");
        return {path:value,canRead,canWrite,canDelete:canWrite&&path!==resolve(projectDir)&&dirname(path)!==path&&allowed("file-write","workspace.delete")};
      }catch{return {path:value,canRead:false,canWrite:false,canDelete:false};}
    })};
  }
  if (input.action === "locations") {
    // The same authorizer filters the project and shared roots for a project-scoped source.
    const data=identity.extensionId ? resolveExtensionDataDirectories({projectDir,id:identity.extensionId,kind:identity.extensionKind,agentDir:identity.extensionAgentDir??agentDir,resourcesDir,dataScopes:identity.extensionDataScopes,installationScope:identity.extensionInstallationScope}) : {};
    const roots = [...Object.entries(data).filter(([key,path])=>key!=="default"&&existsSync(path)).map(([key,path])=>({id:`data-${key}`,name:key==="project"?"App 自有数据":key==="global"?"App 全局数据":"App 默认数据",path,type:"folder",access:key==="system"||key.endsWith("Defaults")?"read":"edit"})),{ id: "project", name: "当前项目", path: projectDir, type: "folder", access: "edit" },
      ...workspaceAccess.list(projectDir).map(r=>({ id:r.id,name:r.name,path:r.path,type:r.type,access:workspaceAccess.sharedAccess(projectDir,r.path)==="write"?"edit":"read" }))];
    const locations=[],settings=readProjectRuntimeSettings(projectDir);
    for (const root of roots) { try { const request={ ...identity, projectDir, source:identity.source??"pi", capability:"file-read" as const,resourceKind:"path" as const,resource:root.path,operation:"workspace.locations" };await authorize(request);const writable=evaluateExecutionRequest(resolveExecutionContext({...request,capability:"file-write"},settings),settings).effect!=="deny";locations.push({...root,access:writable?"edit":"read"}); } catch { /* Unavailable locations do not grant access. */ } }
    return { locations: locations.map(location => ({ ...location, path: workspaceReference(references, location.path) })) };
  }
  if (["mkdir","move","delete"].includes(input.action)) return mutateWorkspaceFiles(projectDir,input,authorize,identity,references);
  if (!["list","read","commit"].includes(input.action)) throw new Error("不支持的文件操作");
  const path = resolveWorkspacePath(projectDir,input.path ?? "",references,input.action==="commit");
  const request:ExecutionRequest={...identity,signal:currentSecurityContext()?.signal,projectDir,source:identity.source??"pi",capability:input.action==="commit"?"file-write":"file-read",resourceKind:"path",resource:path,operation:"workspace."+input.action};
  if(input.action==="commit") {
    if(typeof input.text!=="string" && typeof input.contentBase64!=="string")throw new Error("缺少文件内容");
    if(input.contentBase64!==undefined && (input.contentBase64.length>maxBytes*1.4 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(input.contentBase64)))throw new Error("文件内容无效");
    if(input.expectedVersion!==undefined && typeof input.expectedVersion!=="string")throw new Error("文件版本无效");
    return commitWorkspaceFile(request,Buffer.from(input.text??input.contentBase64!,input.text!==undefined?"utf8":"base64"),input.expectedVersion,authorize,references);
  }
  await authorize(request);
  if(resolveWorkspacePath(projectDir,input.path??"",references)!==path)throw new Error("文件位置已变化，请重试");
  if(input.action==="list") {
    const entries=[];let truncated=false;
    for(const item of readdirSync(path,{withFileTypes:true}).sort((a,b)=>Number(b.isDirectory())-Number(a.isDirectory())||a.name.localeCompare(b.name))) {
      if(item.isSymbolicLink())continue;
      if(entries.length===1000){truncated=true;break;}
      entries.push({name:item.name,directory:item.isDirectory(),path:workspaceReference(references,join(path,item.name)),absolutePath:join(path,item.name)});
    }
    return {path:workspaceReference(references,path),absolutePath:path,entries,truncated};
  }
  const fd=openSync(path,constants.O_RDONLY|(constants.O_NOFOLLOW??0));
  try{const stat=fstatSync(fd);if(!stat.isFile()||stat.size>maxBytes)throw new Error("请选择不超过 15 MB 的普通文件");const bytes=readFileSync(fd);if(bytes.length>maxBytes)throw new Error("文件超过 15 MB");return {name:basename(path),path:workspaceReference(references,path),absolutePath:path,text:bytes.toString("utf8"),version:fileVersion(bytes)};}
  finally{closeSync(fd);}
}

async function mutateWorkspaceFiles(projectDir:string,input:WorkspaceFileRequest,authorize:Authorize,identity:Partial<ExecutionRequest>,references:WorkspaceFileReferenceContext) {
  const values=input.paths??[input.path??""];
  if(!Array.isArray(values)||!values.length||values.length>100||values.some(p=>typeof p!=="string"||!p))throw new Error("请选择 1 至 100 个文件");
  const paths=[...new Set(values.map(p=>resolveWorkspacePath(projectDir,p,references,input.action==="mkdir")))];
  if(paths.some(p=>p===resolve(projectDir)||dirname(p)===p))throw new Error("不能移动或删除根目录");
  if(input.name!==undefined&&(!input.name.trim()||/[\\/\x00-\x1f<>:"|?*]/.test(input.name)||[".",".."].includes(input.name)))throw new Error("文件名称无效");
  const destination=input.action==="move"?resolveWorkspacePath(projectDir,input.destination??"",references,true):undefined;
  const moves=input.action==="move"?paths.map(path=>({source:path,target:serverFilePath(projectDir,join(destination!,input.name??basename(path)),true)})):[];
  if(input.name&&paths.length!==1)throw new Error("重命名一次只能处理一个文件");
  const requests=[...paths,...moves.map(m=>m.target)].map(resource=>({...identity,projectDir,source:identity.source??"pi",capability:"file-write" as const,resourceKind:"path" as const,resource,operation:"workspace."+input.action,signal:currentSecurityContext()?.signal}));
  for(const request of requests)await authorize(request);
  const lease=await acquireExtensionLock("pinory.workspace.files","commit",currentSecurityContext()?.signal);
  try {
    currentSecurityContext()?.signal?.throwIfAborted();
    const settings=readProjectRuntimeSettings(projectDir);
    const check=(path:string)=>{serverFilePath(projectDir,path,true);const request={...requests[0]!,resource:path};const decision=evaluateExecutionRequest(resolveExecutionContext(request,settings),settings);if(decision.effect==="deny")throw new ExecutionPolicyError(decision,request);};
    for(const request of requests)check(request.resource!);
    // Check every descendant against the project/share boundary, including links.
    let count=0;
    const tree=(path:string)=>{check(path);if(!statSync(path).isDirectory())return;for(const item of readdirSync(path,{withFileTypes:true})){if(++count>50_000)throw new Error("目录过大，请分批操作");if(item.isSymbolicLink())throw new Error("目录包含链接，请先单独处理");tree(join(path,item.name));}};
    if(input.action!=="mkdir")for(const path of paths)tree(path);
    if(input.action==="mkdir"){for(const path of paths){mkdirSync(path);notifyWorkspaceFiles(projectDir,path);}return{paths:paths.map(p=>workspaceReference(references,p))};}
    if(input.action==="delete"){const roots=paths.filter(p=>!paths.some(other=>other!==p&&pathInside(other,p)));for(const path of roots){rmSync(path,{recursive:true});notifyWorkspaceFiles(projectDir,path);}return{paths:roots.map(p=>workspaceReference(references,p))};}
    if(new Set(moves.map(m=>m.target)).size!==moves.length)throw new Error("目标文件名重复");
    for(const move of moves){if(move.target===move.source)continue;if(pathInside(move.source,move.target))throw new Error("不能把文件夹移到自身里面");if(existsSync(move.target))throw new Error("目标已经存在");if(statSync(move.source).dev!==statSync(dirname(move.target)).dev)throw new Error("跨磁盘移动请先复制并确认，再删除原件");}
    const done:typeof moves=[];
    try{for(const move of moves)if(move.target!==move.source){renameSync(move.source,move.target);done.push(move);}}catch(error){for(const move of done.reverse())try{renameSync(move.target,move.source);}catch{/* Report the original failure; never delete a surviving copy. */}throw error;}
    for(const move of moves){notifyWorkspaceFiles(projectDir,move.source);notifyWorkspaceFiles(projectDir,move.target);}return{paths:moves.map(m=>workspaceReference(references,m.target))};
  }finally{releaseExtensionLock(lease);}
}
