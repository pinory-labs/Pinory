<template>
  <Teleport to="body"><div v-if="request" class="platform-shade" @keydown.esc.stop="finish({status:'cancelled'})" @click.self="finish({status:'cancelled'})">
    <section class="platform-file-dialog" role="dialog" aria-modal="true" :aria-label="request.mode === 'open' ? '打开文件' : '保存文件'">
      <header><strong>{{ request.mode === 'open' ? '打开文件' : '保存文件' }}</strong><button aria-label="关闭" :disabled="busy" @click="finish({status:'cancelled'})">×</button></header>
      <p v-if="request.mode === 'open'">选择服务器原文件，或从当前设备导入内容。设备导入的内容无法直接写回设备原文件。</p><p v-else>另存到服务器，或下载到当前设备。每个文件最多 15 MB。</p>
      <div class="platform-file-actions"><label v-if="request.mode === 'open'" class="platform-file-button">从本机选择<input type="file" :accept="request.accept" :disabled="busy" @change="importFile"></label><button v-else :disabled="busy" @click="download">下载到本机</button><button :disabled="busy" @click="void list('')">浏览项目文件</button></div>
      <div class="platform-file-actions"><button v-for="location in locations" :key="location.id" :disabled="busy" @click="location.type==='folder'?void list(location.path):void select(location.path)">{{ location.name }}</button></div>
      <details><summary>前往服务器路径</summary><form class="platform-file-actions" @submit.prevent="void list(directoryInput)"><input v-model="directoryInput" aria-label="服务器目录" placeholder="项目相对目录或服务器绝对目录"><button :disabled="busy">前往目录</button></form></details>
      <div v-if="listing" class="platform-file-list"><button v-if="folder" :disabled="busy" @click="void list(parentPath(folder))">← 上一级</button><small>{{ folder || '项目根目录' }}</small>
        <button v-for="entry in entries" :key="entry.path" :disabled="busy" @click="entry.directory ? void list(entry.path) : select(entry.path)">{{ entry.directory ? '▸ ' : '' }}{{ entry.name }}</button><small v-if="truncated">文件较多，仅列出前 1000 项，请进入具体目录。</small>
      </div>
      <label v-if="request.mode === 'save'">服务器文件路径<input v-model="path" placeholder="相对项目的路径，或服务器绝对路径" :disabled="busy"></label>
      <p v-if="error" class="platform-file-error" role="alert">{{ error }}</p>
      <footer><button :disabled="busy" @click="finish({status:'cancelled'})">取消</button><button v-if="request.mode === 'save'" :disabled="busy || !path.trim()" @click="void save()">{{ busy ? '正在保存…' : '保存文件' }}</button></footer>
    </section>
  </div></Teleport>
</template>
<script setup lang="ts">
import { ref, watch } from "vue";
import type { PlatformFile } from "../../../resources/extension-runtime/platform-contract";
export type FileDialogRequest = { mode:"open"|"save"; file?:PlatformFile; accept?:string; resolve:(value:unknown)=>void };
const props = defineProps<{ request?: FileDialogRequest; api:(body:Record<string,unknown>)=>Promise<any> }>();
const busy=ref(false), error=ref(''), path=ref(''), folder=ref(''), listing=ref(false), truncated=ref(false), entries=ref<{name:string;path:string;directory:boolean}[]>([]);
const directoryInput=ref('');
const locations=ref<Array<{id:string;name:string;path:string;type:string}>>([]);
let revision=0;
function parentPath(path:string) { const value=path.replace(/\\/g,'/'), prefix=/^(?:[a-z]:\/|\/\/[^/]+\/[^/]+\/?|\/)/i.exec(value)?.[0]??''; const parts=value.slice(prefix.length).split('/').filter(Boolean);parts.pop();return prefix+parts.join('/'); }
watch(()=>props.request, value=>{const version=++revision;path.value=value?.file?.path ?? value?.file?.name ?? '';error.value='';listing.value=false;locations.value=[];if(value)void props.api({operation:'locations'}).then(result=>{if(version===revision)locations.value=result.locations;}).catch(e=>{if(version===revision)error.value=String(e);});});
function finish(value:unknown) { if (busy.value) return; props.request?.resolve(value); }
async function list(value:string) { busy.value=true;error.value='';try {const result=await props.api({operation:'list',path:value});entries.value=result.entries;truncated.value=result.truncated;folder.value=value;listing.value=true;}catch(e){error.value=String(e instanceof Error?e.message:e);}finally{busy.value=false;} }
async function select(value:string) { if(props.request?.mode==='save'){path.value=value;return;}busy.value=true;error.value='';try{const result=await props.api({operation:'read',path:value});props.request?.resolve({cancelled:false,file:result.file});}catch(e){error.value=String(e instanceof Error?e.message:e);}finally{busy.value=false;} }
async function importFile(event:Event) { const file=(event.target as HTMLInputElement).files?.[0];if(!file)return;busy.value=true;try{if(file.size>15*1024*1024)throw new Error('文件不能超过 15 MB');const bytes=new Uint8Array(await file.arrayBuffer());let binary='';for(let n=0;n<bytes.length;n+=0x8000)binary+=String.fromCharCode(...bytes.subarray(n,n+0x8000));props.request?.resolve({cancelled:false,file:{name:file.name,mimeType:file.type||'application/octet-stream',size:file.size,contentBase64:btoa(binary)}});}catch(e){error.value=String(e instanceof Error?e.message:e);}finally{busy.value=false;} }
async function save() {const file=props.request?.file;if(!file)return;busy.value=true;error.value='';try{
  let expectedVersion:string|undefined;
  // A new destination must never overwrite silently. Existing files require a version and explicit confirmation.
  if(expectedVersion===undefined){let existing:PlatformFile|undefined;try{existing=(await props.api({operation:'read',path:path.value})).file;}catch{/* Exclusive creation below still rejects existing or inaccessible files. */}if(existing){if(!window.confirm('此文件已存在，要替换它吗？'))return;expectedVersion=existing.version;}}
  props.request?.resolve(await props.api({operation:'save',path:path.value,contentBase64:file.contentBase64,expectedVersion}));
}catch(e){error.value=String(e instanceof Error?e.message:e);}finally{busy.value=false;} }
function download() {const file=props.request?.file;if(!file)return;try{if(file.size>15*1024*1024)throw new Error('文件不能超过 15 MB');const bytes=Uint8Array.from(atob(file.contentBase64),c=>c.charCodeAt(0));const url=URL.createObjectURL(new Blob([bytes],{type:file.mimeType}));const a=document.createElement('a');a.href=url;a.download=file.name.replace(/[\\/]/g,'_');a.click();setTimeout(()=>URL.revokeObjectURL(url),60000);finish({status:'download-started',name:file.name});}catch(e){error.value=String(e instanceof Error?e.message:e);} }
</script>
<style scoped>
.platform-shade{position:fixed;inset:0;z-index:250;background:#0006;display:grid;place-items:center;padding:20px;color:var(--ui-text,#1e293b)}
.platform-file-dialog{width:min(520px,100%);max-height:85dvh;overflow:auto;border-radius:16px;background:var(--ui-surface,#fff);padding:22px;box-shadow:0 20px 80px #0004;display:grid;gap:16px}
header,footer,.platform-file-actions{display:flex;align-items:center;gap:10px}header{justify-content:space-between}footer{justify-content:flex-end}p{margin:0;line-height:1.6;color:var(--ui-text-muted,#64748b);font-size:14px}button,.platform-file-button{font:inherit;padding:9px 12px;border:1px solid var(--ui-border,#cbd5e1);border-radius:8px;background:transparent;color:inherit;cursor:pointer}.platform-file-button input{display:none}label{display:grid;gap:8px}input{padding:10px;border:1px solid #94a3b8;border-radius:8px;background:transparent;color:inherit}.platform-file-list{display:grid;gap:4px;max-height:35vh;overflow:auto}.platform-file-list button{text-align:left;border:0}.platform-file-error{color:#dc2626}
</style>
