import type { IncomingMessage, ServerResponse } from "node:http";
import { readJsonBody, sendJson } from "./http.ts";
import { findProject, listProjects } from "../core/project-store.ts";
import { workspaceAccess } from "../core/workspace-access.ts";
import { discoverExtensionResources } from "../core/extension-discovery.ts";
import { findExtensionResource } from "../core/extension-index.ts";
import { agentDir } from "../core/paths.ts";
import { readDefaultChatModel } from "../core/model-config.ts";
import { readSettingsRecord } from "../core/extension-settings.ts";
import { join } from "node:path";
import { dirname } from "node:path";
import { readdirSync } from "node:fs";
import { serverFilePath } from "../../resources/extension-runtime/server-files.ts";
import type { WorkspaceSource } from "../shared/workspace-access.ts";
import { getSecurityRuntime } from "../core/security/runtime.ts";
import { setSourcePermission, setPermissionSetting } from "../core/security/permission-settings.ts";
import { permissionCategories, permissionCategory, permissionCategoryLabel, permissionDescriptions, permissionSourceKey, permissionSourceOwner, type PermissionCategory, type SourcePermissionChoice } from "../shared/permission-categories.ts";
import { invalidateBrowserViewers } from "../builtin-apps/browser/panel.ts";
import { permissionSetting, permissionSettings } from "../shared/permission-settings.ts";
import { evaluateCapabilityRequest } from "../core/security/policy.ts";
import { createSystemPrincipal } from "../core/security/broker.ts";
import { isBundledInstallation, markBuiltin } from "../core/builtin-trust.ts";
import type { Capability } from "../core/security/types.ts";
import { withExtensionExecutionPolicyChange } from "../core/extension-module-host.ts";
import { stopProjectExtensionServices, scheduleProjectEntryServices } from "./plugin-supervisor.ts";

/** Called only after host authentication and opaque-frame checks. No authority-setting
 * operation is exported through an extension's business or Host API. */
export async function handleWorkspaceApi(request: IncomingMessage,response: ServerResponse,url: URL) {
  try {
    if(request.method!=="GET" && (request.headers["sec-fetch-site"]==="cross-site" || request.headers.origin && new URL(request.headers.origin).host!==request.headers.host))throw new Error("请从 Pinory 工作台设置权限");
    const body=request.method==="POST"?await readJsonBody(request):{};
    const projectId=String(body.projectId??url.searchParams.get("projectId")??"");
    const project=findProject(projectId);if(!project)throw new Error("项目不存在");
    if(url.pathname==="/api/workspace/browse") {
      if(request.method!=="GET")throw new Error("不支持的请求");
      const path=serverFilePath(project.path,url.searchParams.get("path")??project.path);
      if(path.split(/[\\/]/).some(part=>[".pi",".git"].includes(part.toLowerCase())))throw new Error("不能选择内部目录");
      const entries=readdirSync(path,{withFileTypes:true}).filter(e=>!e.isSymbolicLink()&&![".pi",".git"].includes(e.name.toLowerCase())).sort((a,b)=>Number(b.isDirectory())-Number(a.isDirectory())||a.name.localeCompare(b.name)).slice(0,1000).map(e=>({name:e.name,path:join(path,e.name),directory:e.isDirectory()}));
      sendJson(response,200,{path,parent:dirname(path)===path?"":dirname(path),entries});return;
    }
    if(url.pathname==="/api/workspace/tasks") {
      const {collaborationManager:manager}=await import("../core/collaboration.ts");
      if(request.method==="GET") {
        const id=url.searchParams.get("id");
        if(id){const task=manager.read(id);if(task.sourceProjectId!==projectId && !task.members.some(m=>m.projectId===projectId))throw new Error("协作不属于本项目");sendJson(response,200,{task});}
        else sendJson(response,200,{tasks:manager.list(url.searchParams.get("all")==="1"?undefined:projectId).map(({branches,instruction,fingerprint,...task})=>({...task,branchCount:branches.length,completedBranchCount:branches.filter(b=>b.status==='completed').length,usage:branches.reduce((u,b)=>({input:u.input+b.usage.input,output:u.output+b.usage.output,cacheRead:u.cacheRead+b.usage.cacheRead,cacheWrite:u.cacheWrite+b.usage.cacheWrite,cost:u.cost+b.usage.cost,requests:u.requests+b.usage.requests}),{input:0,output:0,cacheRead:0,cacheWrite:0,cost:0,requests:0})}))});
      } else if(request.method==="POST" && (body.action==="cancel"||body.action==="delete")) {
        const task=manager.read(String(body.id));if(task.sourceProjectId!==projectId)throw new Error("请在发起 Agent 所属项目管理这项合作");
        if(body.action==='delete'){const {archiveCooperationSession}=await import('../core/session-deletion.ts');await manager.remove(task.id,async(sessionId,taskId,branchProjectId)=>{const branchProject=findProject(branchProjectId);if(!branchProject)throw new Error("协作项目不存在");await archiveCooperationSession(sessionId,taskId,branchProject.path);});sendJson(response,200,{success:true});}
        else sendJson(response,200,{task:manager.cancel(task.id,typeof body.branchId==="string"?body.branchId:undefined)});
      }
      else throw new Error("不支持的协作操作");
      return;
    }
    const installationFor=(s:WorkspaceSource)=>s.kind==='agent'?undefined:findExtensionResource({cwd:project.path,agentDir,kind:s.kind,id:s.id,includeDisabled:true});
    const source=(value:unknown):WorkspaceSource=>{const s=value as WorkspaceSource;if(s?.kind==="agent"&&s.id==="project-agent")return s;if(!s||!["app","plugin"].includes(s.kind)||!installationFor(s))throw new Error("权限来源不存在");return {kind:s.kind,id:s.id};};
    const changePermission = async (owner: WorkspaceSource, apply: () => void) => {
      if (owner.kind !== "app" && owner.kind !== "plugin") { apply(); return; }
      const extensionKind = owner.kind;
      const installation = installationFor(owner);
      if (!installation) throw new Error("权限来源不存在");
      await withExtensionExecutionPolicyChange(project.path, installation.path,
        () => stopProjectExtensionServices(project.path, owner.id, extensionKind, "permission-change"), apply);
      scheduleProjectEntryServices(project, "reload");
    };
    if(request.method==="GET") {
      const resources=discoverExtensionResources({cwd:project.path,agentDir,includeDisabled:true,tolerateInvalid:true});
      const runtime=getSecurityRuntime(project.path),policy=runtime.broker.getPolicy(),grants=runtime.broker.listGrants().filter(g=>!g.revokedAt&&(!g.expiresAt||Date.parse(g.expiresAt)>Date.now()));
      // Inspect installed metadata only: opening permissions must not start/unlock providers.
      const hasCredentials=resources.some(r=>r.scope==='system'&&r.enabled&&!r.error&&r.manifest.secretProvider);
      const categories=[...new Set<PermissionCategory>(permissionSettings.flatMap(setting=>[...setting.categories]))];
      const permissions=(s:WorkspaceSource)=>{
        const key=permissionSourceKey(permissionSourceOwner(s)),saved=policy.sourcePermissions?.[key]??{};
        const owned=grants.filter(g=>g.owner&&permissionSourceKey(g.owner)===key);
        const installation=resources.find(r=>r.kind===s.kind&&r.manifest.id===s.id);
        return categories.filter(category=>s.kind!=='agent'||category!=='project-config').map(category=>{
          const entries=owned.filter(g=>(g.category??permissionCategory(g.capability))===category);
          const capabilities=Object.entries(permissionCategories).filter(([,c])=>c===category).map(([c])=>c as Capability);
          const allowed=capabilities.every(capability=>{
            const request={capability,operation:'permissions.inspect',approvalRequired:capability==='agent.collaborate'||capability==='secret.use',principal:createSystemPrincipal({projectId:project.path,projectPath:project.path,chain:[{kind:'project',id:project.path},s.kind==='agent'?{kind:'runtime',id:'pinory-runtime'}:{kind:s.kind,id:s.id}]})};
            return evaluateCapabilityRequest(installation&&isBundledInstallation(s.kind,s.id,installation.path)?markBuiltin(request):request,{policy,grants:owned.filter(g=>['project','installation','permanent'].includes(g.scope)&&!g.operation&&!g.resourcePattern&&!g.resourceFingerprint)}).effect==='allow';
          });
          return {category,label:permissionCategoryLabel(category),description:permissionDescriptions[category],choice:saved[category]??'default',remembered:entries.length,allowed,
            unavailable:category==='credentials'&&!hasCredentials,
            blocked:capabilities.every(c=>policy.hardDeny.some(p=>p==='*'||p===c||p.endsWith('.*')&&c.startsWith(p.slice(0,-1))))};
        });
      };
        const sources=[{source:{kind:'agent' as const,id:'project-agent'},name:'当前 Agent',permissions:permissions({kind:'agent',id:'project-agent'})},...resources.map(r=>{const s={kind:r.kind as 'app'|'plugin',id:r.manifest.id};return{source:s,name:r.manifest.name??r.manifest.id,permissions:permissions(s)};})];
      sendJson(response,200,{backgroundAttention:await (await import("../core/extension-background.ts")).extensionBackgroundAttention(project.path),shares:workspaceAccess.list(project.path),sources,projects:listProjects().map(p=>{const settings=readSettingsRecord(join(p.path,".pi","settings.json"));const model=typeof settings.defaultModel==="string"?`${settings.defaultProvider??""}/${settings.defaultModel}`:Object.values(readDefaultChatModel()??{}).join("/");return{id:p.id,name:p.name,model};})});return;
    }
    if(request.method!=="POST")throw new Error("不支持的请求");
    switch(body.action){
      case "backgroundRetry":await (await import("../core/extension-background.ts")).resumeExtensionPermissions(project.path,String(body.executionId),body.confirm!==true);break;
      case "permission":{
        if(typeof body.category!=='string'||!permissionSetting(body.category))throw new Error('权限选项无效');
        const owner = source(body.source);
        await changePermission(owner, () => setSourcePermission(project.path,owner,body.category as PermissionCategory,body.choice as SourcePermissionChoice));
        if(body.category==='browser')invalidateBrowserViewers(project.path);
        break;
      }
      case "permissionSetting":{
        const s=source(body.source),setting=permissionSettings.find(item=>item.id===body.setting);
        const allowed = body.allowed;
        if(!setting||typeof allowed!=='boolean')throw new Error('权限设置无效');
        await changePermission(s, () => setPermissionSetting(project.path,s,setting,allowed));
        if((setting.categories as readonly string[]).includes('browser'))invalidateBrowserViewers(project.path);
        break;
      }
      case "collaborationGrant":{
        const s=source(body.source);if(s.kind==="agent")throw new Error("聊天协作随消息一起提交");
        const installation=installationFor(s)!.path;
        const manager=(await import("../core/collaboration.ts")).collaborationManager;
        sendJson(response,200,manager.prepare({projectId:project.id,sessionId:`extension:${s.id}`,source:s,installation},body.selection as import("../shared/collaboration.ts").CollaborationSelection));return;
      }
      case "share":{
        if(!Array.isArray(body.participants))throw new Error("请选择参与项目");
        const participants=body.participants.map(v=>{const p=v as {projectId:string;access:"read"|"edit"};const target=findProject(p.projectId);if(!target)throw new Error("参与项目已不存在");return{projectId:target.id,projectPath:target.path,access:p.access};});
        if(!participants.some(p=>p.projectId===projectId))throw new Error("当前项目必须加入共享");
        await workspaceAccess.save(project.path,{id:typeof body.id==="string"?body.id:undefined,revision:body.revision as number|undefined,name:String(body.name??""),path:String(body.path??""),participants});break;
      }
      case "unshare":await workspaceAccess.remove(project.path,String(body.id??""),Number(body.revision));break;
      default:throw new Error("不支持的权限操作");
    }
    sendJson(response,200,{success:true});
  }catch(error){sendJson(response,400,{error:error instanceof Error?error.message:"操作失败"});}
}
