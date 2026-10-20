<template>
  <Teleport to="body">
    <div v-if="launchDialog" class="platform-center-shade" :class="{dark}" @click.self="launchDialog=undefined">
      <section class="platform-center platform-launch" role="dialog" aria-modal="true" :aria-label="launchDialog.action === 'install' ? '添加到主屏幕' : '分享应用链接'" @keydown.esc.stop="launchDialog=undefined">
        <header><strong>{{ launchDialog.action === 'install' ? '添加到主屏幕' : '分享应用链接' }}</strong><button aria-label="关闭" @click="launchDialog=undefined">×</button></header>
        <div class="launch-title"><img :src="launchDialog.launch.url+'icon'" width="48" height="48" alt=""><strong>{{ launchDialog.launch.name }}</strong></div>
        <p>此地址会直接打开这个项目中的应用。需要登录时，登录后会继续打开。</p>
        <input ref="launchAddress" readonly :value="launchUrl" aria-label="应用地址" @focus="($event.target as HTMLInputElement).select()">
        <template v-if="launchDialog.action === 'install'">
          <p v-if="ios">用 Safari 打开此地址，点击“分享”，选择“添加到主屏幕”。如果当前已在 Web App 中，请先复制地址到 Safari。保留“作为 Web App 打开”选项。</p>
          <p v-else>复制此地址，在浏览器中打开后，从浏览器菜单选择“安装应用”或“添加到主屏幕”。</p>
        </template>
        <div class="activity-actions"><button @click="void copy()">复制链接</button></div>
        <p v-if="launchMessage" role="status">{{ launchMessage }}</p>
      </section>
    </div>
  </Teleport>
</template>
<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { currentLaunchId, launchDialog, updateBadge } from "../app/app-platform";
defineProps<{dark:boolean}>();
type ActivityRow = { key: string; unread: boolean; remindersEnabled: boolean; projectId: string; packageId: string };
const items=ref<ActivityRow[]>([]), launchMessage=ref('');
const launchAddress=ref<HTMLInputElement>();
const launchUrl=computed(()=>launchDialog.value?new URL(launchDialog.value.launch.url,location.origin).href:'');
const ios=/iPad|iPhone|iPod/.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
let loading=false, stopped=false, timer:ReturnType<typeof setInterval>|undefined;
const controller=new AbortController();
async function api(body:Record<string,unknown>){const response=await fetch('/api/apps/activity',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:controller.signal});const value=await response.json();if(!response.ok)throw new Error(value.error??'无法读取工作记录');return value;}
async function refresh(){if(loading||stopped||document.visibilityState==='hidden')return;loading=true;try{items.value=(await api({action:'list'})).items;await syncBadge();}catch{}finally{loading=false;}}
async function syncBadge(){
  const id=currentLaunchId();let scope: {projectId:string;packageId:string}|undefined;
  if(id){const response=await fetch(`/api/apps/launch-resolve?id=${id}`,{signal:controller.signal});if(!response.ok)return;scope=await response.json();}
  const count=items.value.filter(item=>item.unread&&item.remindersEnabled&&(!scope||item.projectId===scope.projectId&&item.packageId===scope.packageId)).length;
  await updateBadge(count);
}
async function copy(){
  try {
    if(navigator.clipboard?.writeText) await navigator.clipboard.writeText(launchUrl.value);
    else throw new Error('clipboard unavailable');
    launchMessage.value='链接已复制';
  } catch {
    const input=launchAddress.value;
    if(input){input.focus();input.select();}
    let copied=false;
    try { copied=Boolean(input&&document.execCommand('copy')); } catch {}
    launchMessage.value=copied?'链接已复制':'复制失败，请选中上方地址后复制';
  }
}
watch(launchDialog,()=>{launchMessage.value='';});
onMounted(()=>{void refresh();timer=setInterval(()=>{void refresh();},5000);document.addEventListener('visibilitychange',refresh);});
onBeforeUnmount(()=>{stopped=true;controller.abort();clearInterval(timer);document.removeEventListener('visibilitychange',refresh);});
</script>
<style scoped>
.platform-center-shade{position:fixed;inset:0;background:#0005;display:grid;place-items:center;z-index:260;padding:18px;color:#243247}
.platform-center{background:#fff;border-radius:8px;width:min(540px,100%);max-height:85dvh;overflow:auto;padding:22px;display:grid;gap:18px;box-shadow:0 24px 80px #0004}
header{display:flex;justify-content:space-between;align-items:start;gap:12px}
p{margin:6px 0 0;line-height:1.7;font-size:14px;color:#64748b}
button{font:inherit;border:1px solid #d4dce6;border-radius:8px;padding:7px 10px;background:transparent;color:inherit;cursor:pointer}
header>button{border:0;font-size:20px}
.activity-actions{display:flex;flex-wrap:wrap;gap:8px;font-size:12px}
.launch-title{display:flex;align-items:center;gap:14px}
.launch-title img{border-radius:8px}
input{width:100%;box-sizing:border-box;padding:12px;border:1px solid #d4dce6;border-radius:8px;background:transparent;color:inherit}
.dark .platform-center{background:#1f2937;color:#e2e8f0}
.dark p{color:#a3b2c6}
</style>
