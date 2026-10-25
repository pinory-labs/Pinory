<template>
  <div v-if="!selectorOnly && sessionTasks.length" class="collaboration-summary" aria-label="当前会话 Agent 合作">
    <button v-for="task in sessionTasks.slice(0,3)" :key="task.id" type="button" @click="openTask(task)"><span class="status-dot" :class="task.status" />{{ task.title }}<small>{{ statusLabel(task.status) }} · {{ progress(task) }}</small></button>
    <button v-if="sessionTasks.length>3" type="button" @click="emit('view','tasks')">查看全部 {{ sessionTasks.length }} 项</button>
  </div>
  <!-- Use the shell's modal layer so standalone navigation and App containers cannot cover the dialog. -->
  <Teleport v-if="view" to=".app-shell">
  <DialogFrame ref="dialog" :title="view==='select'?'添加合作':detail?'Agent 合作详情':'Agent 合作'" :subtitle="view==='select'?'选择参与的 Agent，添加到消息后由发送按钮发起。':'每个 Agent 独立处理，由发起 Agent 汇总。'" :class="{'collaboration-list-backdrop':view==='tasks'&&!detail}" :style="listPosition" :panel-class="view==='tasks' ? (detail ? 'collaboration-dialog collaboration-drawer' : 'collaboration-dialog collaboration-list') : 'collaboration-dialog'" @close="close">
    <p v-if="error" class="collaboration-error" role="alert">{{ error }}</p>
    <template v-if="view==='select'">
      <input v-model="search" class="collaboration-search" type="search" placeholder="搜索 Agent" aria-label="搜索合作 Agent" />
      <div class="collaboration-projects">
        <label v-for="project in candidates" :key="project.id" class="collaboration-project"><input type="checkbox" :checked="Boolean(chosen[project.id])" :disabled="!chosen[project.id] && Object.keys(chosen).length>=8" @change="toggleProject(project.id)" /><span><strong>{{ project.name }} Agent</strong><small>{{ project.model || '使用该 Agent 配置的模型' }}</small></span><select v-if="chosen[project.id]" v-model="chosen[project.id]" :aria-label="project.name+' Agent 的合作用途'"><option value="edit">允许处理</option><option value="read">只读合作</option></select></label>
      </div>
      <p class="collaboration-note">只读合作可查资料、回答问题；允许处理可修改目标 Agent 获准的业务资料。会交付任务所需资料并产生模型用量，文件访问和凭据权限仍分别判断。</p>
      <p class="collaboration-note">Agent 可互相邀请，添加阶段不会发送消息或调用模型。</p>
    </template>
    <template v-else-if="detail">
      <button class="collaboration-back" type="button" @click="detailRevision++;detail=null">‹ 返回合作列表</button>
      <h3>{{ detail.title }}</h3>
      <p class="collaboration-note">{{ projectName(detail.sourceProjectId) }} 发起 · {{ statusLabel(detail.status) }}</p>
      <p v-if="!detail.branches.length" class="collaboration-note">已添加 {{ detail.members.map(m=>m.projectName).join('、') }}，等待主 Agent 安排分工。</p>
      <article v-for="branch in detail.branches" :key="branch.id" class="collaboration-branch"><header><strong>{{ branch.projectName }}</strong><small>{{ statusLabel(branch.status) }} · {{ branch.purpose==='read'?'只读':'允许处理' }}</small></header><p>{{ branch.instruction }}</p><p v-if="branch.error" class="collaboration-error">{{ branch.error }}</p><pre v-if="branch.result">{{ branch.result }}</pre><small v-if="branch.usage.requests">{{ branch.usage.requests }} 次请求 · 输入 {{ (branch.usage.input+branch.usage.cacheRead+branch.usage.cacheWrite).toLocaleString() }} · 缓存读取 {{ branch.usage.cacheRead.toLocaleString() }} · 输出 {{ branch.usage.output.toLocaleString() }}</small><button v-if="detail.sourceProjectId===projectId && ['queued','running'].includes(branch.status)" type="button" :disabled="busy" @click="cancel(branch.id)">停止这个分工</button></article>
      <div class="collaboration-detail-actions"><button v-if="detail.source.kind==='agent'" type="button" @click="emit('origin',detail.sourceProjectId,detail.sourceSessionId);close()">回到来源会话</button><button v-else-if="detail.source.kind==='app'" type="button" @click="emit('appOrigin',detail.sourceProjectId,detail.source.id);close()">打开来源应用</button><small v-else>来源：{{ detail.source.id }}</small><button v-if="detail.source.kind==='agent'&&detail.status==='needs_attention'" type="button" @click="emit('continue',detail.sourceProjectId,detail.sourceSessionId,detail.id);close()">继续处理…</button><button v-if="detail.sourceProjectId===projectId && !['completed','cancelled'].includes(detail.status)" type="button" :disabled="busy" @click="cancel()">停止全部</button></div>
      <div v-if="detail.sourceProjectId===projectId" class="collaboration-delete">
        <template v-if="confirmDelete"><p>删除这项合作及它创建的工作会话，停止未完成分工。来源聊天和原文件保留；合作中的原件交付随之撤销。</p><button type="button" :disabled="busy" @click="remove">{{ busy?'正在删除…':'确认删除合作及工作会话' }}</button><button type="button" :disabled="busy" @click="confirmDelete=false">取消</button></template>
        <button v-else type="button" @click="confirmDelete=true">删除合作…</button>
      </div>
    </template>
    <template v-else>
      <div class="collaboration-filters"><button type="button" :class="{active:!all}" @click="all=false;refresh()">当前项目</button><button type="button" :class="{active:all}" @click="all=true;refresh()">全部项目</button></div>
      <p v-if="!tasks.length" class="collaboration-note">还没有合作任务。可在消息输入框中添加 Agent。</p>
      <button v-for="task in activeTasks" :key="task.id" type="button" class="collaboration-task" @click="openTask(task)"><strong>{{ task.title }}</strong><span>{{ projectName(task.sourceProjectId) }} · {{ task.members.map(m=>m.projectName).join('、') }}</span><small>{{ statusLabel(task.status) }} · {{ progress(task) }}</small></button>
      <details v-if="finishedTasks.length" class="collaboration-finished"><summary>已结束的合作 · {{ finishedTasks.length }}</summary><button v-for="task in finishedTasks" :key="task.id" type="button" class="collaboration-task" @click="openTask(task)"><strong>{{ task.title }}</strong><span>{{ projectName(task.sourceProjectId) }}</span><small>{{ statusLabel(task.status) }} · {{ progress(task) }}</small></button></details>
    </template>
    <template v-if="view==='select'" #footer><button type="button" @click="close">取消</button><button class="primary" type="button" :disabled="!Object.keys(chosen).length" @click="apply">{{ selectorOnly?'确定参与 Agent':'添加到消息' }}</button></template>
  </DialogFrame>
  </Teleport>
</template>
<script setup lang="ts">
import { computed,nextTick,onBeforeUnmount,onMounted,ref,watch } from "vue";
import DialogFrame from "./DialogFrame.vue";
import type { CollaborationSelection,CollaborationTask } from "../../shared/collaboration";
const props=defineProps<{projectId:string;sessionId:string;view:"select"|"tasks"|null;selection:CollaborationSelection|null;selectorOnly?:boolean;agentRunning?:boolean;anchor?:HTMLElement|null}>();
const dialog=ref<InstanceType<typeof DialogFrame>>();
const emit=defineEmits<{view:[value:"select"|"tasks"|null];selection:[value:CollaborationSelection|null];origin:[projectId:string,sessionId:string];appOrigin:[projectId:string,packageId:string];continue:[projectId:string,sessionId:string,taskId:string];pending:[count:number];deleted:[sessionIds:string[]]}>();
type TaskSummary=Omit<CollaborationTask,"branches"|"instruction"|"fingerprint"> & {branchCount:number;completedBranchCount:number};
const tasks=ref<TaskSummary[]>([]),detail=ref<CollaborationTask|null>(null),projects=ref<Array<{id:string;name:string;model?:string}>>([]),chosen=ref<Record<string,"read"|"edit">>({}),confirmDelete=ref(false),search=ref(""),error=ref(""),all=ref(false),busy=ref(false);
const listPosition=ref<Record<string,string>>({});
function positionList(){
  if(props.view!=='tasks'||detail.value||!props.anchor)return;
  const rect=props.anchor.getBoundingClientRect(),width=Math.min(400,window.innerWidth-24);
  const left=Math.max(12,Math.min(rect.left,window.innerWidth-width-12));
  const top=Math.max(12,Math.min(rect.bottom+8,window.innerHeight-160));
  listPosition.value={'--collaboration-list-left':`${left}px`,'--collaboration-list-top':`${top}px`};
}
watch(()=>[props.view,detail.value,props.anchor],()=>{void nextTick(positionList);});
const candidates=computed(()=>projects.value.filter(p=>p.id!==props.projectId&&p.name.toLowerCase().includes(search.value.toLowerCase())));
const isFinished=(task:TaskSummary)=>['completed','failed','cancelled'].includes(task.status);
const activeTasks=computed(()=>tasks.value.filter(t=>!isFinished(t)));
const finishedTasks=computed(()=>tasks.value.filter(isFinished));
const sessionTasks=computed(()=>[...activeTasks.value,...finishedTasks.value].filter(t=>t.sourceProjectId===props.projectId&&t.sourceSessionId===props.sessionId));
function progress(task:TaskSummary){return task.branchCount?`已完成 ${task.completedBranchCount} / ${task.branchCount} 个分工`:`${task.members.length} 个 Agent`;}
watch(()=>activeTasks.value.filter(t=>t.sourceProjectId===props.projectId||t.members.some(m=>m.projectId===props.projectId)).length,count=>emit('pending',count),{immediate:true});
let timer:ReturnType<typeof setTimeout>|undefined,revision=0,controller:AbortController|undefined;
function statusLabel(status:string){return ({preparing:"等待分工",queued:"排队中",running:"处理中",completed:"已完成",failed:"未完成",cancelled:"已停止",needs_attention:"需要处理"} as Record<string,string>)[status]??status;}
function projectName(id:string){return projects.value.find(p=>p.id===id)?.name??"项目";}
function close(){detailRevision++;detail.value=null;emit("view",null);}
function toggleProject(id:string){const next={...chosen.value};if(next[id])delete next[id];else next[id]="edit";chosen.value=next;}
function apply(){emit("selection",{projects:Object.entries(chosen.value).map(([projectId,purpose])=>({projectId,purpose}))});close();}
async function json(url:string,init?:RequestInit){const res=await fetch(url,init),body=await res.json();if(!res.ok||body.error)throw new Error(body.error??"读取合作记录失败");return body;}
async function refresh(){
  if(props.selectorOnly)return;
  clearTimeout(timer);controller?.abort();if(!props.projectId||document.hidden)return;const token=++revision;controller=new AbortController();
  try{const body=await json(`/api/workspace/tasks?projectId=${encodeURIComponent(props.projectId)}${all.value&&props.view==='tasks'?'&all=1':''}`,{signal:controller.signal});if(token!==revision)return;tasks.value=body.tasks;
    if(detail.value){const id=detail.value.id,detailToken=detailRevision;const d=await json(`/api/workspace/tasks?projectId=${encodeURIComponent(detail.value.sourceProjectId)}&id=${id}`,{signal:controller.signal});if(token===revision&&detailToken===detailRevision&&detail.value?.id===id)detail.value=d.task;}}
  catch(e){if(token===revision&&!(e instanceof DOMException&&e.name==="AbortError"))error.value=e instanceof Error?e.message:String(e);}
  finally{if(token===revision&&(props.view||props.agentRunning||tasks.value.some(t=>["preparing","queued","running"].includes(t.status))))timer=setTimeout(refresh,5000);}
}
let projectRevision=0,detailRevision=0,disposed=false;
async function loadProjects(){if(!props.projectId)return;const id=props.projectId,token=++projectRevision;try{const body=await json(`/api/workspace?projectId=${encodeURIComponent(id)}`);if(!disposed&&token===projectRevision&&id===props.projectId)projects.value=body.projects;}catch(e){if(!disposed&&token===projectRevision)error.value=e instanceof Error?e.message:String(e);}}
async function openTask(task:TaskSummary){const token=++detailRevision;error.value="";emit("view","tasks");try{const body=await json(`/api/workspace/tasks?projectId=${encodeURIComponent(task.sourceProjectId)}&id=${task.id}`);if(disposed||token!==detailRevision)return;detail.value=body.task;await refresh();}catch(e){if(!disposed&&token===detailRevision)error.value=String(e);}}
async function cancel(branchId?:string){if(!detail.value)return;busy.value=true;const id=detail.value.id,token=detailRevision;try{const body=await json("/api/workspace/tasks",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({projectId:detail.value.sourceProjectId,action:"cancel",id,branchId})});if(!disposed&&token===detailRevision&&detail.value?.id===id)detail.value=body.task;await refresh();}catch(e){if(!disposed&&token===detailRevision)error.value=String(e);}finally{busy.value=false;}}
async function remove(){if(!detail.value||busy.value)return;busy.value=true;const id=detail.value.id,sessions=[...new Set(detail.value.branches.map(b=>b.sessionId))],token=++detailRevision;controller?.abort();clearTimeout(timer);revision++;try{await json('/api/workspace/tasks',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({projectId:props.projectId,action:'delete',id})});if(!disposed&&token===detailRevision){detail.value=null;confirmDelete.value=false;emit('deleted',sessions);}await refresh();}catch(e){if(!disposed&&token===detailRevision)error.value=String(e);}finally{busy.value=false;}}
watch(()=>detail.value?.id,async()=>{confirmDelete.value=false;await nextTick();const root=dialog.value?.$el as HTMLElement|undefined;root?.querySelector<HTMLElement>('.dialog')?.focus();});
watch(()=>props.view,view=>{error.value="";if(!view)detailRevision++;if(view==='select'){chosen.value=Object.fromEntries(props.selection?.projects.map(p=>[p.projectId,p.purpose])??[]);search.value="";}if(view){void loadProjects();void refresh();}},{immediate:true});
watch(()=>props.projectId,()=>{detailRevision++;projectRevision++;detail.value=null;tasks.value=[];all.value=false;if(!props.selectorOnly||props.view)void loadProjects();void refresh();});
watch(()=>props.sessionId,()=>{void refresh();});
watch(()=>props.agentRunning,()=>{void refresh();});
function visible(){if(!document.hidden)void refresh();else{clearTimeout(timer);controller?.abort();}}
onMounted(()=>{document.addEventListener("visibilitychange",visible);window.addEventListener("resize",positionList);if(!props.selectorOnly){void loadProjects();void refresh();}});
onBeforeUnmount(()=>{disposed=true;revision++;detailRevision++;projectRevision++;clearTimeout(timer);controller?.abort();document.removeEventListener("visibilitychange",visible);window.removeEventListener("resize",positionList);});
</script>
<style scoped>
.collaboration-summary{display:flex;gap:6px;padding:4px 12px;overflow:auto;min-width:0}.collaboration-summary button{display:flex;align-items:center;gap:6px;max-width:260px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;background:var(--ui-hover);color:var(--ui-text);border-radius:6px;padding:5px 8px;font-size:12px}.collaboration-summary small{color:var(--ui-text-muted)}.status-dot{width:6px;height:6px;border-radius:50%;background:var(--ui-text-muted);flex-shrink:0}.status-dot.running{background:var(--ui-accent)}.collaboration-search{box-sizing:border-box;width:100%;padding:9px 12px}.collaboration-projects{max-height:45vh;overflow:auto;margin:10px 0}.collaboration-project{display:flex;align-items:center;gap:10px;padding:12px 0;border-bottom:1px solid var(--ui-border)}.collaboration-project>span{flex:1;min-width:0}.collaboration-project strong,.collaboration-project small{display:block}.collaboration-project small,.collaboration-note,.collaboration-branch small{font-size:12px;color:var(--ui-text-muted);line-height:1.65}.collaboration-project select{max-width:110px}.collaboration-note{margin:10px 0}.collaboration-error{color:#d95a50;font-size:13px;white-space:pre-wrap}.collaboration-task{display:grid;grid-template-columns:1fr auto;width:100%;text-align:left;padding:14px 0;border-bottom:1px solid var(--ui-border);background:transparent;color:var(--ui-text);gap:6px}.collaboration-task strong{grid-column:1/-1}.collaboration-task span,.collaboration-task small{font-size:12px;color:var(--ui-text-muted)}.collaboration-filters,.collaboration-detail-actions{display:flex;gap:8px;margin:12px 0}.collaboration-filters button,.collaboration-detail-actions button,.collaboration-back,.collaboration-branch button{padding:7px 10px;border-radius:6px;background:var(--ui-hover);color:var(--ui-text)}.collaboration-filters button.active{color:var(--ui-accent)}.collaboration-branch{padding:16px 0;border-bottom:1px solid var(--ui-border)}.collaboration-branch header{display:flex;justify-content:space-between;gap:8px}.collaboration-branch p{font-size:13px;white-space:pre-wrap;overflow-wrap:anywhere}.collaboration-branch pre{font:inherit;font-size:13px;white-space:pre-wrap;overflow-wrap:anywhere}.collaboration-detail-actions{justify-content:space-between}.collaboration-back{font-size:12px}:deep(.collaboration-dialog){width:min(520px,calc(100vw - 24px));max-height:calc(100dvh - 24px)}
.collaboration-finished{margin-top:16px}.collaboration-finished summary{cursor:pointer;color:var(--ui-text-muted);font-size:12px;padding:10px 0}.collaboration-task span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.collaboration-list-backdrop{background:transparent}
:deep(.collaboration-dialog>.dialog-body){display:block;overflow-y:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;min-height:0}
.collaboration-delete{border-top:1px solid var(--ui-border);padding-top:14px;margin-top:12px}.collaboration-delete p{font-size:12px;line-height:1.7;margin-bottom:10px}.collaboration-delete button{padding:7px 10px;border-radius:6px;background:var(--ui-hover);color:var(--ui-text-muted);margin:0 8px 8px 0}.collaboration-detail-actions{flex-wrap:wrap}
:deep(.collaboration-list){position:fixed;left:var(--collaboration-list-left,12px);top:var(--collaboration-list-top,44px);width:min(400px,calc(100vw - 24px));max-height:calc(100dvh - var(--collaboration-list-top,44px) - 12px);margin:0}
:deep(.collaboration-drawer){position:fixed;top:12px;right:12px;bottom:12px;max-height:none;margin:0}
@media(max-width:736px){:deep(.collaboration-dialog){width:100vw;max-height:100dvh;border-radius:0}:deep(.collaboration-list),:deep(.collaboration-drawer){inset:0;width:100vw;max-height:100dvh;padding:var(--ui-safe-top) var(--ui-safe-right) var(--ui-safe-bottom) var(--ui-safe-left)}.collaboration-summary{padding-inline:8px}.collaboration-project{gap:6px}}
</style>
