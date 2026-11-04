import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { collaborationManager, cooperationDecision } from "../../collaboration.ts";
import { listProjects } from "../../project-store.ts";
import { canonicalPath } from "../../security/resources.ts";
import { workspaceFiles } from "../../workspace-files.ts";
import type { ExecutionRequest } from "../../execution-policy.ts";
import { userInputs } from "../../user-input.ts";
import { currentSecurityContext } from "../../security/context.ts";
import { randomUUID } from "node:crypto";
import type { CollaborationSelection } from "../../../shared/collaboration.ts";
import { findExtensionResource } from "../../extension-index.ts";
import { agentDir } from "../../paths.ts";
import { estimateTextTokens } from "@earendil-works/pi-ai/utils/estimate";
import { isAbsolute } from 'node:path';

export function workspaceReadPage(result: unknown, offset = 0) {
  if (result && typeof result==='object' && 'entries' in result && Array.isArray(result.entries)) {
    if(!Number.isSafeInteger(offset)||offset<0||offset>result.entries.length)throw new Error('目录分页位置无效');
    const entries:unknown[]=[];let used=0;
    for(const entry of result.entries.slice(offset,offset+100)) {
      const tokens=estimateTextTokens(JSON.stringify(entry));if(used+tokens>3800)break;
      entries.push(entry);used+=tokens;
    }
    if(!entries.length&&offset<result.entries.length)throw new Error('目录项路径过长，请从更近的位置浏览');
    return {...result,entries,offset,nextOffset:offset+entries.length,complete:offset+entries.length===result.entries.length};
  }
  if (!result || typeof result !== "object" || !("text" in result) || typeof result.text !== "string") return result;
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > result.text.length) throw new Error("文件分页位置无效");
  const source = result.text;
  let low=0,high=Math.min(source.length-offset,24_000);
  while(low<high){const middle=Math.ceil((low+high)/2);if(estimateTextTokens(source.slice(offset,offset+middle))<=4000)low=middle;else high=middle-1;}
  if(low>0&&/[\uD800-\uDBFF]/.test(source[offset+low-1]!))low--;
  return {...result,text:source.slice(offset,offset+low),offset,nextOffset:offset+low,complete:offset+low===source.length};
}

export function assertCooperationFilePath(path?:string) {if(path!==undefined&&currentSecurityContext()?.collaborationTaskId&&!isAbsolute(path))throw new Error('合作中的文件操作必须使用绝对路径。先读取 workspace_read.locations；共同原件由发起方通过 assignments.resources 交付，不要新建同名替代品。');}

function workspaceIdentity(): Partial<ExecutionRequest> {
  const owner=[...(currentSecurityContext()?.chain??[])].reverse().find(ref=>ref.kind==='app'||ref.kind==='plugin'||ref.kind==='skill');
  const source: ExecutionRequest["source"] = owner?.kind==='skill'?'pi':owner?.kind==='app'||owner?.kind==='plugin'?owner.kind:'pi';
  return owner?{source,extensionId:owner.id,extensionKind:owner.kind as 'app'|'plugin'|'skill'}:{source:'pi'};
}

/** Static schemas preserve each native Pi session's cache prefix. Task IDs live in messages. */
export default function collaborationTools(pi: ExtensionAPI) {
  pi.registerTool({ name:"collaborate",label:"Agent 合作",description:"Coordinate registered Agents; Agent invitations need no permission prompt. App/plugin callers still require cooperation permission. Members and read/edit purposes are fixed per task. dispatch automatically reuses one session per participant. Use dependsOn when one result needs another; independent work can run in parallel. Create a file with workspace_commit or a folder with workspace_create_folder, then pass its original path in assignments.resources. The host grants that exact file or folder to the selected participant for this task; it is not copied, and neighboring paths stay private. Never substitute same-named local resources. Stable keys make retries idempotent. continueBranchId optionally identifies an earlier session in this task. read/list/artifact/cancel do not invoke a model. No history broadcast or nested delegation; bounded results and paged artifacts.",
    parameters:Type.Object({action:Type.Union([Type.Literal("request"),Type.Literal("list"),Type.Literal("read"),Type.Literal("dispatch"),Type.Literal("artifact"),Type.Literal("cancel")]),taskId:Type.Optional(Type.String()),branchId:Type.Optional(Type.String()),offset:Type.Optional(Type.Number()),instruction:Type.Optional(Type.String()),projects:Type.Optional(Type.Array(Type.Object({projectId:Type.String(),purpose:Type.Union([Type.Literal("read"),Type.Literal("edit")])}),{maxItems:8})),assignments:Type.Optional(Type.Array(Type.Object({key:Type.String(),projectId:Type.String(),instruction:Type.String(),dependsOn:Type.Optional(Type.Array(Type.String())),continueBranchId:Type.Optional(Type.String()),resources:Type.Optional(Type.Array(Type.String(),{maxItems:16}))}),{maxItems:8}))}),
    async execute(_id,args,signal,_update,context){
      const project=listProjects().find(p=>canonicalPath(p.path)===canonicalPath(context.cwd));if(!project)throw new Error("项目不存在");
      const origin=[...(currentSecurityContext()?.chain??[])].reverse().find(p=>p.kind==='app'||p.kind==='plugin');
      const resource=origin?findExtensionResource({cwd:project.path,agentDir,kind:origin.kind as 'app'|'plugin',id:origin.id}):undefined;
      if(origin&&!resource)throw new Error("协作来源已停用");
      const caller={projectId:project.id,sessionId:context.sessionManager.getSessionId(),source:origin?{kind:origin.kind as 'app'|'plugin',id:origin.id}:{kind:"agent" as const,id:"project-agent"},installation:resource?.path};
      let value:unknown;
      if(args.action==="request"){
        const selection:CollaborationSelection={projects:args.projects??[]};
        const permission=cooperationDecision(caller);
        if(permission.effect==='deny')throw new Error('此来源已被禁止使用 Agent 合作');
        if((selection.projects.length&&permission.effect==='allow')||currentSecurityContext()?.background)value=await collaborationManager.create(caller,selection,randomUUID(),args.instruction??"Agent 合作");
        else{const values=await userInputs.request({projectId:project.id,projectDir:project.path,sessionId:caller.sessionId,extensionId:"项目 Agent",extensionKind:"plugin"},{title:"添加合作",fields:[{id:"selection",label:"参与 Agent",maxLength:16000}],timeoutMs:null},{signal,collaboration:selection});value=await collaborationManager.create(caller,JSON.parse(values.selection!) as CollaborationSelection,randomUUID(),args.instruction??"Agent 合作",true);}
      }
      else if(args.action==="list")value={tasks:collaborationManager.list(project.id).filter(t=>t.sourceSessionId===caller.sessionId&&t.source.kind===caller.source.kind&&t.source.id===caller.source.id).slice(0,16).map(t=>({id:t.id,title:t.title,status:t.status,members:t.members})),agents:listProjects().filter(p=>p.id!==project.id).slice(0,64).map(p=>({projectId:p.id,name:p.name})),permission:cooperationDecision(caller).effect};
      else{const task=collaborationManager.read(args.taskId??"");collaborationManager.assertCaller(task,caller);
        value=args.action==="dispatch"?await collaborationManager.dispatch(task.id,caller,args.assignments??[],signal):args.action==="cancel"?collaborationManager.cancel(task.id,args.branchId):args.action==="artifact"?collaborationManager.artifact(task.id,args.branchId??"",args.offset):collaborationManager.summary(task.id,args.offset);}
      if(args.action==="request"){const task=value as import("../../../shared/collaboration.ts").CollaborationTask;value={taskId:task.id,status:task.status,members:task.members};}
      return{content:[{type:"text",text:JSON.stringify(value)}],details:{}};
    }
  });
  pi.registerTool({name:"workspace_read",label:"工作资源",description:"List approved shared locations, list files, or read a bounded text page and version. Use the exact original path returned by workspace_read.locations/list; collaboration paths must be absolute. Use nextOffset for more text. A shared resource grants no access to neighbors. Use workspace_commit with the returned version to update an original without overwriting another writer.",parameters:Type.Object({action:Type.Union([Type.Literal("locations"),Type.Literal("list"),Type.Literal("read")]),path:Type.Optional(Type.String()),offset:Type.Optional(Type.Integer({minimum:0}))}),async execute(_id,args,_signal,_update,context){assertCooperationFilePath(args.path);const result=workspaceReadPage(await workspaceFiles(context.cwd,args,undefined,workspaceIdentity()),args.offset);return{content:[{type:"text",text:JSON.stringify(result)}],details:{}};}});
  pi.registerTool({name:"workspace_commit",label:"提交原件",description:"Save UTF-8 text to an original with optimistic version checking. Omit expectedVersion only when creating a new file. A conflict preserves the original; keep your draft, read the latest version and merge before retrying.",parameters:Type.Object({path:Type.String(),text:Type.String(),expectedVersion:Type.Optional(Type.String())}),async execute(_id,args,_signal,_update,context){assertCooperationFilePath(args.path);const result=await workspaceFiles(context.cwd,{action:"commit",...args},undefined,workspaceIdentity());return{content:[{type:"text",text:JSON.stringify(result)}],details:{}};}});
  pi.registerTool({name:"workspace_create_folder",label:"创建文件夹",description:"Create one folder in the current project or an editable shared folder. This does not grant sharing by itself; pass the resulting path in collaborate.dispatch assignments.resources to give a selected Agent access for that task.",parameters:Type.Object({path:Type.String()}),async execute(_id,args,_signal,_update,context){assertCooperationFilePath(args.path);const result=await workspaceFiles(context.cwd,{action:"mkdir",path:args.path},undefined,workspaceIdentity());return{content:[{type:"text",text:JSON.stringify(result)}],details:{}};}});
}
