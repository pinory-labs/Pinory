<template>
  <section class="workspace-access-settings">
    <p v-if="error && !editing" class="access-error" role="alert">{{ error }}</p>
    <template v-if="!sharesOnly">
    <PermissionSettingsPanel :sources="sources" :busy="busy" :source-only="sourceOnly" @change="setPermissionSetting" />
    <div v-if="!sourceOnly && attention.length"><h3>后台需要处理</h3><p>先在下方准备所需权限。安全步骤可接续；其他工作重新运行前请核对是否已经产生改动。</p><div v-for="work in attention" :key="work.id" class="access-share"><div><strong>{{ work.plan.extensionId }} · {{ work.plan.serviceId }}</strong><small>{{ work.error.replace('PERMISSION_REQUIRED:','') }}</small></div><button type="button" :disabled="busy" @click="retry(work)">继续</button></div></div>
    </template>
    <template v-if="!sourceOnly">
    <div class="access-shares-heading"><h3>共享文件与文件夹</h3><button type="button" @click="editShare()">添加共享</button></div>
    <p>多个项目使用同一个原件。跟随项目 Agent 的 App 和插件一并使用，不必逐个授权。</p>
    <p v-if="!shares.length">当前项目尚未加入共享。</p>
    <div v-for="share in shares" :key="share.id" class="access-share"><div><strong>{{ share.name }}</strong><small>{{ share.participants.map(p=>`${projectName(p.projectId)} · ${p.access==='read'?'查看':'协作编辑'}`).join('、') }}</small></div><button type="button" @click="editShare(share)">管理</button></div>
    <DialogFrame v-if="editing" :title="editing.id?'管理共享':'添加共享'" subtitle="共享服务器上的原件，不会复制文件或开放相邻目录。" @close="editing=null">
      <div class="access-share-form"><label>名称<input v-model="editing.name" maxlength="100" /></label><label>服务器上的文件或文件夹<input v-model="editing.path" :readonly="Boolean(editing.id)" placeholder="选择位置，或输入服务器路径" /></label><button v-if="!editing.id" type="button" @click="browse(editing.path||undefined)">选择服务器位置</button><div v-if="browser" class="access-browser"><div><button type="button" :disabled="!browser.parent" @click="browse(browser.parent)">上一级</button><button type="button" @click="editing.path=browser.path;browser=null">使用此文件夹</button></div><code>{{ browser.path }}</code><button v-for="entry in browser.entries" :key="entry.path" type="button" @click="entry.directory?browse(entry.path):(editing.path=entry.path,browser=null)">{{ entry.directory?'▸':'·' }} {{ entry.name }}</button></div><fieldset><legend>参与项目与用途</legend><label v-for="project in projects" :key="project.id" class="access-share-participant"><input type="checkbox" :checked="Boolean(participants[project.id])" :disabled="project.id===projectId" @change="toggleParticipant(project.id)" /><span>{{ project.name }}</span><select v-if="participants[project.id]" v-model="participants[project.id]"><option value="read">查看</option><option value="edit">协作编辑</option></select></label></fieldset><p>普通选择文件不会更改授权。退出共享只撤销这条关系；项目原有的项目外访问权限仍然有效。</p><p v-if="error" class="access-error" role="alert">{{ error }}</p></div>
      <template #footer><button v-if="editing.id" type="button" :disabled="busy" @click="change({action:'unshare',id:editing.id,revision:editing.revision},true)">停止共享</button><button type="button" @click="editing=null">取消</button><button type="button" class="primary" :disabled="busy||!editing.name.trim()||!editing.path.trim()" @click="saveShare">确定</button></template>
    </DialogFrame>
    </template>
  </section>
</template>
<script setup lang="ts">
import {ref,watch,onBeforeUnmount} from "vue";
import DialogFrame from "./DialogFrame.vue";
import {type WorkspaceSource,type SharedWorkspaceResource} from "../../shared/workspace-access";
import PermissionSettingsPanel from "./PermissionSettingsPanel.vue";
import type {PermissionCategory,SourcePermissionChoice} from "../../shared/permission-categories";
import {permissionChanges} from "../app/permission-changes";
const props=defineProps<{projectId:string;sharesOnly?:boolean;initialPath?:string;sourceOnly?:WorkspaceSource}>();
type PermissionRow={category:PermissionCategory;label:string;description:string;choice:SourcePermissionChoice;remembered:number;unavailable:boolean;blocked:boolean;allowed:boolean};
const sources=ref<Array<{source:WorkspaceSource;name:string;mode:string;permissions:PermissionRow[]}>>([]),shares=ref<SharedWorkspaceResource[]>([]),projects=ref<Array<{id:string;name:string}>>([]),error=ref(""),busy=ref(false);
const editing=ref<{id?:string;revision?:number;name:string;path:string}|null>(null),participants=ref<Record<string,"read"|"edit">>({});
const browser=ref<{path:string;parent:string;entries:Array<{name:string;path:string;directory:boolean}>}|null>(null);
const attention=ref<Array<{id:string;plan:{extensionId:string;serviceId:string;retry:string;registration?:boolean};error:string}>>([]);
function retry(work:typeof attention.value[number]){if(work.plan.retry!=="safe"&&!work.plan.registration&&!window.confirm("这项任务可能已经完成部分操作。请先核对记录，确认重新运行不会重复提交、发送或付款。仍要继续吗？"))return;void change({action:"backgroundRetry",executionId:work.id,confirm:true});}
let generation=0,browseRevision=0,disposed=false,controller:AbortController|undefined,browseController:AbortController|undefined;
function projectName(id:string){return projects.value.find(p=>p.id===id)?.name??"已移除的项目";}
async function json(url:string,init?:RequestInit){const response=await fetch(url,init),data=await response.json();if(!response.ok||data.error)throw new Error(data.error??"操作失败");return data;}
async function load(){controller?.abort();controller=new AbortController();const token=++generation;if(!props.projectId)return;try{const state=await json(`/api/workspace?projectId=${encodeURIComponent(props.projectId)}`,{signal:controller.signal});if(token!==generation)return;sources.value=state.sources;attention.value=state.backgroundAttention??[];shares.value=state.shares;projects.value=state.projects;}catch(e){if(token===generation&&!(e instanceof DOMException&&e.name==='AbortError'))error.value=String(e);}}
async function change(value:Record<string,unknown>,close=false){if(busy.value)return;busy.value=true;error.value="";const projectId=props.projectId;try{await json('/api/workspace',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({projectId,...value})});if(disposed||projectId!==props.projectId)return;if(close){editing.value=null;browser.value=null;browseRevision++;browseController?.abort();}await load();}catch(e){if(!disposed&&projectId===props.projectId)error.value=e instanceof Error?e.message:String(e);}finally{busy.value=false;}}
function setPermissionSetting(source:WorkspaceSource,setting:string,allowed:boolean){void change({action:'permissionSetting',source,setting,allowed});}
function editShare(share?:SharedWorkspaceResource){browseRevision++;browseController?.abort();error.value="";browser.value=null;editing.value=share?{id:share.id,revision:share.revision,name:share.name,path:share.path}:{name:props.initialPath?.split(/[\\/]/).pop()??"",path:props.initialPath??""};participants.value=Object.fromEntries(share?.participants.map(p=>[p.projectId,p.access])??[[props.projectId,"read"]]);}
function toggleParticipant(id:string){if(participants.value[id])delete participants.value[id];else participants.value[id]='read';}
async function browse(path?:string){browseController?.abort();browseController=new AbortController();const token=++browseRevision,editor=editing.value;try{const result=await json(`/api/workspace/browse?projectId=${encodeURIComponent(props.projectId)}${path?'&path='+encodeURIComponent(path):''}`,{signal:browseController.signal});if(!disposed&&token===browseRevision&&editing.value===editor)browser.value=result;}catch(e){if(!disposed&&token===browseRevision&&!(e instanceof DOMException&&e.name==='AbortError'))error.value=String(e);}}
function saveShare(){if(editing.value)void change({action:'share',...editing.value,participants:Object.entries(participants.value).map(([projectId,access])=>({projectId,access}))},true);}
watch([()=>props.projectId,()=>props.sourceOnly?.kind,()=>props.sourceOnly?.id],()=>{browseRevision++;browseController?.abort();editing.value=null;browser.value=null;sources.value=[];shares.value=[];projects.value=[];attention.value=[];error.value="";void load();},{immediate:true});
watch(permissionChanges,value=>{if(value.projectId===props.projectId)void load();});
watch(()=>projects.value,()=>{if(props.initialPath&&!editing.value)editShare(shares.value.find(s=>s.path.replaceAll('\\','/')===props.initialPath!.replaceAll('\\','/')));},{once:true});
onBeforeUnmount(()=>{disposed=true;generation++;browseRevision++;controller?.abort();browseController?.abort();});
</script>
<style scoped>
.workspace-access-settings{padding:20px 0;border-top:1px solid var(--ui-border)}h3{font-size:14px;margin:0 0 8px}p{font-size:12px;color:var(--ui-text-muted);line-height:1.7;margin:8px 0}.access-shares-heading,.access-share{display:flex;align-items:center;justify-content:space-between;gap:12px}.access-share strong{font-size:13px}.access-share small{font-size:12px;color:var(--ui-text-muted)}.access-shares-heading{margin-top:24px}.access-shares-heading h3{margin:0}.access-share{padding:12px 0;border-bottom:1px solid var(--ui-border)}.access-share small{display:block;margin-top:5px}button{border-radius:6px;padding:6px 9px;background:var(--ui-hover);color:var(--ui-text)}select,input{max-width:100%;padding:6px}.access-error{color:#d95a50}.access-share-form>label{display:grid;gap:6px;margin:12px 0;font-size:13px}.access-share-form fieldset{border:0;padding:12px 0}.access-share-participant{display:flex;align-items:center;gap:8px;padding:7px 0}.access-share-participant span{flex:1}.access-browser{max-height:260px;overflow:auto;padding:8px 0}.access-browser>button{display:block;width:100%;text-align:left;margin:2px 0}.access-browser code{display:block;overflow-wrap:anywhere;font-size:11px;margin:8px 0}
</style>
