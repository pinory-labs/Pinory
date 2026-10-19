<template>
  <button class="platform-reminder-trigger" :class="{dark}" aria-label="工作与提醒" title="工作与提醒" @click="void refresh(); open = !open">提醒<span v-if="unread">{{ unread }}</span></button>
  <Teleport to="body">
    <div v-if="open" class="platform-center-shade" :class="{dark}" @click.self="open=false">
      <section class="platform-center" role="dialog" aria-modal="true" aria-label="工作与提醒" @keydown.esc.stop="open=false">
        <header><div><strong>工作与提醒</strong><p>切换应用后，也能在这里找回结果。</p></div><button aria-label="关闭" @click="open=false">×</button></header>
        <p v-if="error" role="alert">{{ error }}</p>
        <p v-if="!items.length">还没有工作记录。</p>
        <article v-for="item in sortedItems" :key="item.key" :class="{unread:item.unread}">
          <div class="activity-heading"><strong>{{ item.title }}</strong><small>{{ statusLabel[item.status] }}</small></div>
          <p v-if="item.detail">{{ item.detail }}</p><small>{{ item.packageId }}</small>
          <progress v-if="item.status === 'running' && item.progress !== undefined" :value="item.progress" max="1" />
          <div class="activity-actions"><button @click="emit('open', item); open=false">打开来源</button><button v-if="item.unread" @click="void act('read',item)">标为已读</button><button v-if="item.cancellable" @click="void act('cancel',item)">停止</button><button @click="void act('reminders',item, !item.remindersEnabled)">{{ item.remindersEnabled ? '关闭此应用提醒' : '开启此应用提醒' }}</button></div>
        </article>
        <footer><button @click="void enableBadge()">开启桌面角标</button><small>{{ badgeMessage || '角标显示未读数，需要浏览器支持。关闭窗口后不会继续同步，也不会发送系统推送。' }}</small></footer>
      </section>
    </div>
    <div v-if="launchDialog" class="platform-center-shade" :class="{dark}" @click.self="launchDialog=undefined">
      <section class="platform-center platform-launch" role="dialog" aria-modal="true" :aria-label="launchDialog.action === 'install' ? '添加到主屏幕' : '分享应用链接'" @keydown.esc.stop="launchDialog=undefined">
        <header><strong>{{ launchDialog.action === 'install' ? '添加到主屏幕' : '分享应用链接' }}</strong><button aria-label="关闭" @click="launchDialog=undefined">×</button></header>
        <div class="launch-title"><img :src="launchDialog.launch.url+'icon'" width="48" height="48" alt=""><strong>{{ launchDialog.launch.name }}</strong></div>
        <p>此地址会直接打开这个项目中的应用。需要登录时，登录后会继续打开。</p>
        <input readonly :value="launchUrl" aria-label="应用地址" @focus="($event.target as HTMLInputElement).select()">
        <template v-if="launchDialog.action === 'install'">
          <p v-if="ios">用 Safari 打开此地址，点击“分享”，选择“添加到主屏幕”。如果当前已在 Web App 中，请先复制地址到 Safari。保留“作为 Web App 打开”选项。</p>
          <p v-else>先打开此地址，再从浏览器菜单选择“安装应用”或“添加到主屏幕”。浏览器支持时，也可点击下方的安装按钮。</p>
          <button v-if="currentLaunchId() === launchDialog.launch.id" @click="void install()">安装应用</button>
          <a :href="launchUrl" target="_blank" rel="noopener">在浏览器打开此应用</a>
        </template>
        <div class="activity-actions"><button @click="void copy()">复制链接</button><button v-if="canShare" @click="void share()">分享链接</button></div>
        <p v-if="launchMessage" role="status">{{ launchMessage }}</p>
      </section>
    </div>
  </Teleport>
</template>
<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { currentLaunchId, launchDialog, promptAppInstall, updateBadge } from "../app/app-platform";
import type { ActivityItem } from "../../../resources/extension-runtime/platform-contract";
const props = defineProps<{projectId:string; activePackageId?:string; dark:boolean}>();
const emit=defineEmits<{open:[item:ActivityItem]}>();
type Row = ActivityItem & {remindersEnabled:boolean};
const items=ref<Row[]>([]), open=ref(false), error=ref(''), badgeMessage=ref(''), launchMessage=ref('');
const unread=computed(()=>items.value.filter(item=>item.unread && item.remindersEnabled).length);
const sortedItems=computed(()=>[...items.value].sort((a,b)=>Number(b.status==='running')-Number(a.status==='running')||b.updatedAt-a.updatedAt));
const launchUrl=computed(()=>launchDialog.value?new URL(launchDialog.value.launch.url,location.origin).href:'');
const ios=/iPad|iPhone|iPod/.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
const canShare=typeof navigator.share==='function';
const statusLabel={running:'进行中',completed:'已完成',failed:'未完成',cancelled:'已停止'};
let loading=false, stopped=false, timer:ReturnType<typeof setInterval>|undefined;
const controller=new AbortController();
async function api(body:Record<string,unknown>){const response=await fetch('/api/apps/activity',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:controller.signal});const value=await response.json();if(!response.ok)throw new Error(value.error??'无法读取工作记录');return value;}
async function refresh(){if(loading||stopped||document.visibilityState==='hidden')return;loading=true;try{items.value=(await api({action:'list'})).items;await syncBadge();}catch(e){if(!stopped)error.value=e instanceof Error?e.message:String(e);}finally{loading=false;}}
async function syncBadge(){
  const id=currentLaunchId();let scope: {projectId:string;packageId:string}|undefined;
  if(id){const response=await fetch(`/api/apps/launch-resolve?id=${id}`,{signal:controller.signal});if(!response.ok)return;scope=await response.json();}
  const count=items.value.filter(item=>item.unread&&item.remindersEnabled&&(!scope||item.projectId===scope.projectId&&item.packageId===scope.packageId)).length;
  await updateBadge(count);
}
async function act(action:string,item:Row,enabled?:boolean){try{await api({action,key:item.key,enabled});await refresh();}catch(e){error.value=e instanceof Error?e.message:String(e);}}
async function enableBadge(){
  if(typeof Notification==='undefined'){badgeMessage.value='此浏览器不支持通知授权。';return;}
  // Called directly by the user's click; never request notification permission on load.
  const result=await Notification.requestPermission();
  if(result!=='granted'){badgeMessage.value='尚未开启通知权限，应用内提醒仍可使用。';return;}
  const updated=await updateBadge(unread.value);badgeMessage.value=updated.reason??'已开启桌面角标';await syncBadge();
}
async function copy(){try{await navigator.clipboard.writeText(launchUrl.value);launchMessage.value='链接已复制';}catch{launchMessage.value='请长按上面的地址并复制。';}}
async function share(){try{await navigator.share({title:launchDialog.value?.launch.name,url:launchUrl.value});launchMessage.value='已打开系统分享';}catch(e){if((e as Error).name!=='AbortError')launchMessage.value='无法打开系统分享，请复制链接。';}}
async function install(){if(!launchDialog.value)return;launchMessage.value=await promptAppInstall(launchDialog.value.launch.id)?'已接受安装，请查看主屏幕。':'请通过浏览器菜单添加到主屏幕。';}
watch(launchDialog,()=>{launchMessage.value='';});
watch(()=>[props.projectId,props.activePackageId],()=>{void refresh();});
onMounted(()=>{void refresh();timer=setInterval(()=>{void refresh();},5000);document.addEventListener('visibilitychange',refresh);});
onBeforeUnmount(()=>{stopped=true;controller.abort();clearInterval(timer);document.removeEventListener('visibilitychange',refresh);});
</script>
<style scoped>
.platform-reminder-trigger{position:fixed;right:12px;bottom:calc(65px + var(--ui-safe-bottom,0px));z-index:65;padding:7px 12px;border-radius:20px;border:1px solid #d5dce5;background:#fff;color:#475569;box-shadow:0 3px 12px #0001;font-size:12px}.platform-reminder-trigger span{margin-left:5px;background:#dc2626;border-radius:12px;color:#fff;padding:1px 5px}.platform-center-shade{position:fixed;inset:0;background:#0005;display:grid;place-items:center;z-index:260;padding:18px;color:#243247}.platform-center{background:#fff;border-radius:18px;width:min(540px,100%);max-height:85dvh;overflow:auto;padding:22px;display:grid;gap:18px;box-shadow:0 24px 80px #0004}header,.activity-heading{display:flex;justify-content:space-between;align-items:start;gap:12px}p{margin:6px 0 0;line-height:1.7;font-size:14px;color:#64748b}button,a{font:inherit;border:1px solid #d4dce6;border-radius:8px;padding:7px 10px;background:transparent;color:inherit;cursor:pointer}header>button{border:0;font-size:20px}article{padding:14px;border:1px solid #e2e8f0;border-radius:12px;display:grid;gap:8px}article.unread{border-color:#93b4f1}small{font-size:12px;color:#64748b}.activity-actions{display:flex;flex-wrap:wrap;gap:8px;font-size:12px}progress{width:100%}footer{display:grid;gap:10px}.launch-title{display:flex;align-items:center;gap:14px}.launch-title img{border-radius:10px}input{width:100%;box-sizing:border-box;padding:12px;border:1px solid #d4dce6;border-radius:8px;background:transparent;color:inherit}.dark .platform-center,.platform-reminder-trigger.dark{background:#1f2937;color:#e2e8f0}.dark p,.dark small{color:#a3b2c6}.dark article{border-color:#435167}
</style>
