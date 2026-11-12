import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { collaborationManager, cooperationDecision } from "../../collaboration.ts";
import { listProjects } from "../../project-store.ts";
import { canonicalPath } from "../../security/resources.ts";
import { workspaceFiles } from "../../workspace-files.ts";
import type { ExecutionRequest } from "../../execution-policy.ts";
import { enforceExecutionAsync } from "../../execution-policy.ts";
import { currentSecurityContext } from "../../security/context.ts";
import { findExtensionResource } from "../../extension-index.ts";
import { agentDir } from "../../paths.ts";
import { estimateTextTokens } from "@earendil-works/pi-ai/utils/estimate";

import { listProjectAgents } from "../../project-agents.ts";
import { currentProjectAgent } from "../../agent-context.ts";
import { installCollaborationLifecycle, type CollaborationReceipt } from "./lifecycle.ts";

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



function workspaceIdentity(): Partial<ExecutionRequest> {
  const owner=[...(currentSecurityContext()?.chain??[])].reverse().find(ref=>ref.kind==='app'||ref.kind==='plugin'||ref.kind==='skill');
  const source: ExecutionRequest["source"] = owner?.kind==='skill'?'pi':owner?.kind==='app'||owner?.kind==='plugin'?owner.kind:'pi';
  return owner?{source,extensionId:owner.id,extensionKind:owner.kind as 'app'|'plugin'|'skill'}:{source:'pi'};
}

/** Static schemas preserve each native Pi session's cache prefix. Task IDs live in messages. */
export default function collaborationTools(pi: ExtensionAPI) {
  installCollaborationLifecycle(pi);
  pi.registerTool({ name:"collaborate",label:"Agent 合作",description:"Delegate work to registered Agents in this project directly from conversation or a Skill; no manual participant selection is needed. list returns currentAgent and other agents. Use currentAgent.agentId to open a separate temporary work session with your own configuration. All members share the project root; resources are optional relative file references, never copies or temporary shares. dispatch accepts work and returns immediately so you can continue independent steps; wait only when a following step needs results. Pi collects outstanding results before this run settles; do not poll read/list. dispatch creates a task when taskId is omitted; omit assignment.agentId to use currentAgent. Always use returned taskId for follow-ups. Use agents and agentId, not target projects. Independent assignments run in parallel, dependencies wait without a model slot; follow-ups reuse a dedicated work session. Stable keys are idempotent. read/list/artifact/cancel do not invoke models. No nested delegation. App/plugin provenance and read-only constraints remain enforced.",
    parameters:Type.Object({action:Type.Union([Type.Literal("list"),Type.Literal("read"),Type.Literal("dispatch"),Type.Literal("wait"),Type.Literal("artifact"),Type.Literal("cancel")]),taskId:Type.Optional(Type.String()),branchId:Type.Optional(Type.String()),offset:Type.Optional(Type.Number()),instruction:Type.Optional(Type.String()),assignments:Type.Optional(Type.Array(Type.Object({key:Type.String(),agentId:Type.Optional(Type.String()),instruction:Type.String(),dependsOn:Type.Optional(Type.Array(Type.String())),continueBranchId:Type.Optional(Type.String()),resources:Type.Optional(Type.Array(Type.String(),{maxItems:16}))}),{maxItems:8}))}),
    async execute(_id,args,signal,_update,context){
      const project=listProjects().find(p=>canonicalPath(p.path)===canonicalPath(context.cwd));if(!project)throw new Error("项目不存在");
      const origin=[...(currentSecurityContext()?.chain??[])].reverse().find(p=>p.kind==='app'||p.kind==='plugin');
      const resource=origin?findExtensionResource({cwd:project.path,agentDir,kind:origin.kind as 'app'|'plugin',id:origin.id}):undefined;
      if(origin&&!resource)throw new Error("协作来源已停用");
      const caller={projectId:project.id,agentId:currentProjectAgent(project.path)?.agentId,sessionId:context.sessionManager.getSessionId(),source:origin?{kind:origin.kind as 'app'|'plugin',id:origin.id}:{kind:"agent" as const,id:"project-agent"},installation:resource?.path};
      let value:unknown, receipt: CollaborationReceipt | undefined;
      const self = caller.agentId ?? currentProjectAgent(project.path)?.agentId;
      if (!self) throw new Error("当前 Agent 身份不可用");
      if(args.action==="list"){const agents=listProjectAgents(project.path),self=agents.find(agent=>agent.id===(caller.agentId??currentProjectAgent(project.path)?.agentId));value={tasks:collaborationManager.list(project.id).filter(t=>t.sourceSessionId===caller.sessionId&&t.source.kind===caller.source.kind&&t.source.id===caller.source.id).slice(0,16).map(t=>({id:t.id,title:t.title,status:t.status,members:t.members})),currentAgent:self?{agentId:self.id,name:self.name}:undefined,agents:agents.filter(a=>a.id!==self?.id).map(a=>({agentId:a.id,name:a.name,description:a.description})),permission:cooperationDecision(caller).effect};}
      else {
        const assignments = (args.assignments ?? []).map(assignment => ({...assignment,agentId:assignment.agentId ?? self}));
        if (args.action === "dispatch" && !assignments.length) throw new Error("dispatch 需要 assignments（key、instruction，可选 agentId）；未指定 agentId 时使用当前 Agent");
        const task = args.action === "dispatch" && !args.taskId
          ? await collaborationManager.create(caller,{agents:[...new Set(assignments.map(a=>a.agentId))].map(agentId=>({agentId}))},_id,args.instruction??assignments[0]!.instruction)
          : collaborationManager.read(args.taskId ?? "",project.id);
        collaborationManager.assertCaller(task,caller);
        if (args.action === "dispatch") {
          const accepted = await collaborationManager.dispatch(task.id,caller,assignments,signal);
          value = accepted; receipt = { taskId: task.id, sessionId: caller.sessionId, accepted: accepted.branches.map(branch => branch.branchId) };
        } else if (args.action === "wait") {
          const result = await collaborationManager.wait(task.id,caller,args.branchId ? [args.branchId] : undefined,signal);
          value = result; receipt = { taskId: task.id, sessionId: caller.sessionId, delivered: result.results.map(branch => branch.branchId) };
        } else if (args.action === "read") {
          const result = collaborationManager.summary(task.id,args.offset); value = result;
          receipt = { taskId: task.id, sessionId: caller.sessionId, delivered: result.branches.filter(branch => !["queued","running"].includes(branch.status)).map(branch => branch.id) };
        } else value=args.action==="cancel"?collaborationManager.cancel(task.id,args.branchId):collaborationManager.artifact(task.id,args.branchId??"",args.offset);
      }
      return{content:[{type:"text",text:JSON.stringify(value)}],details:receipt?{collaboration:receipt}:{}};
    }
  });
  pi.registerTool({name:"workspace_read",label:"工作资源",description:"List approved shared locations, list files, or read a bounded text page and version. Project paths are relative to the current project root. For shared originals preserve the pinory-share:// reference returned by locations/list; never substitute a same-named local file. Use nextOffset for more text. A shared resource grants no access to neighbors. Use workspace_commit with the returned version to update an original without overwriting another writer.",parameters:Type.Object({action:Type.Union([Type.Literal("locations"),Type.Literal("list"),Type.Literal("read")]),path:Type.Optional(Type.String()),offset:Type.Optional(Type.Integer({minimum:0}))}),async execute(_id,args,_signal,_update,context){const result=workspaceReadPage(await workspaceFiles(context.cwd,args,undefined,workspaceIdentity()),args.offset);return{content:[{type:"text",text:JSON.stringify(result)}],details:{}};}});
  pi.registerTool({name:"workspace_commit",label:"提交原件",description:"Save UTF-8 text to an original with optimistic version checking. Omit expectedVersion only when creating a new file. A conflict preserves the original; keep your draft, read the latest version and merge before retrying.",parameters:Type.Object({path:Type.String(),text:Type.String(),expectedVersion:Type.Optional(Type.String())}),async execute(_id,args,_signal,_update,context){const result=await workspaceFiles(context.cwd,{action:"commit",...args},undefined,workspaceIdentity());return{content:[{type:"text",text:JSON.stringify(result)}],details:{}};}});
  pi.registerTool({name:"workspace_create_folder",label:"创建文件夹",description:"Create one folder in the current project or an editable shared folder. Project Agents already share the project root; no cooperation sharing grant is required.",parameters:Type.Object({path:Type.String()}),async execute(_id,args,_signal,_update,context){const result=await workspaceFiles(context.cwd,{action:"mkdir",path:args.path},undefined,workspaceIdentity());return{content:[{type:"text",text:JSON.stringify(result)}],details:{}};}});
  pi.registerTool({
    name:"workspace_share",label:"管理文件共享",
    description:"Manage original files shared between projects on this Pinory. list returns one page of source metadata without probing sources; recipients searches authorized recipient identities (bound accounts in managed deployments). save creates or updates an owned share using a project-relative path and recipients with read/edit access; remove revokes only the sharing relation. Incoming shares cannot be reshared or modified as grants. Same-project Agents already share the whole project; they do not need a share. No file copies or container rebuilds. Permission grants may only be changed by a direct project Agent, never by an App/plugin through an Agent.",
    parameters:Type.Object({
      action:Type.Union([Type.Literal("list"),Type.Literal("save"),Type.Literal("remove"),Type.Literal("accept"),Type.Literal("decline"),Type.Literal("reinvite"),Type.Literal("recipients"),Type.Literal("browse")]),
      id:Type.Optional(Type.String()),revision:Type.Optional(Type.Integer()),
      recipientId:Type.Optional(Type.String()),query:Type.Optional(Type.String()),cursor:Type.Optional(Type.String()),limit:Type.Optional(Type.Integer({minimum:1,maximum:100})),
      name:Type.Optional(Type.String()),path:Type.Optional(Type.String()),
      recipients:Type.Optional(Type.Array(Type.Object({id:Type.String(),access:Type.Union([Type.Literal("read"),Type.Literal("edit")])})))
    }),
    async execute(_id,args,signal,_update,context){
      signal?.throwIfAborted();
      const {manageFileSources,manageAuthorizedFileSources}=await import("../../file-source-management.ts");
      const extensionOrigin=currentSecurityContext()?.chain?.some(source=>source.kind==="app"||source.kind==="plugin"||source.kind==="mcp-server");
      if(!["list","recipients","browse"].includes(args.action)&&extensionOrigin)
        throw new Error("扩展不能通过 Agent 修改文件共享授权，请通过受权的 files.sources 接口管理");
      const input=args as import("../../../../resources/extension-runtime/file-source-management.ts").FileSourceManagementRequest;
      const result=extensionOrigin?await manageAuthorizedFileSources(context.cwd,input,enforceExecutionAsync,{...workspaceIdentity(),signal}):await manageFileSources(context.cwd,input);
      return {content:[{type:"text",text:JSON.stringify(result)}],details:{}};
    }
  });

}
