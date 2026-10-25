<template>
  <section ref="panel" class="privacy-settings" aria-label="应用权限">
    <template v-if="!sourceOnly && !selected">
      <h3>应用权限</h3>
      <p>选择一项权限，查看哪些应用和插件可以使用。</p>
      <div class="privacy-list">
        <button v-for="setting in available" :key="setting.id" type="button" class="privacy-category" :data-permission="setting.id" @click="selectSetting(setting.id)">
          <span>{{ setting.label }}</span><small>{{ participating(setting).length }}</small><span class="privacy-chevron" aria-hidden="true">›</span>
        </button>
      </div>
      <p class="privacy-note">修改立即生效。后台运行在对应应用或插件中单独开启。</p>
    </template>
    <template v-else>
      <button v-if="!sourceOnly" type="button" class="privacy-back" @click="selectSetting(null)">‹ 所有权限</button>
      <h3>{{ sourceOnly ? '权限' : selected?.label }}</h3>
      <p>{{ sourceOnly ? '与权限设置同步，修改立即生效。' : selected?.description }}</p>
      <div v-if="rows.length" class="privacy-list">
        <div v-for="row in rows" :key="row.key" class="privacy-row">
          <div><strong>{{ row.title }}</strong><small>{{ row.description }}</small></div>
          <button type="button" role="switch" :aria-label="row.name+' · '+row.setting.label" :aria-checked="row.allowed" :aria-disabled="busy||row.blocked||row.unavailable&&!row.allowed" :disabled="row.blocked||row.unavailable&&!row.allowed" class="privacy-switch" @click="!busy&&emit('change',row.source,row.setting.id,!row.allowed)"><span /></button>
        </div>
      </div>
      <p v-if="!rows.length" class="privacy-note">尚未安装应用或插件。</p>
      <p v-if="rows.some(row=>row.setting.id==='files')" class="privacy-note">文件访问开启时跟随 Agent 的范围，包含已加入的共享；关闭后仍可使用自己的数据。</p>
    </template>
  </section>
</template>

<script setup lang="ts">
import {computed,ref,watch,nextTick} from "vue";
import {permissionSettings,type PermissionSetting} from "../../shared/permission-settings";
import type {PermissionCategory} from "../../shared/permission-categories";
import {sourceKey,type WorkspaceSource} from "../../shared/workspace-access";
type Permission={category:PermissionCategory;allowed:boolean;blocked:boolean;unavailable:boolean};
type Source={source:WorkspaceSource;name:string;mode:string;permissions:Permission[]};
const props=defineProps<{sources:Source[];busy:boolean;sourceOnly?:WorkspaceSource}>();
const emit=defineEmits<{change:[source:WorkspaceSource,setting:string,allowed:boolean]}>();
const selectedId=ref<string|null>(null),selected=computed(()=>permissionSettings.find(s=>s.id===selectedId.value));
const panel=ref<HTMLElement>();
async function selectSetting(id:string|null){
  const previous=selectedId.value;selectedId.value=id;await nextTick();
  panel.value?.querySelector<HTMLButtonElement>(id?'.privacy-back':`.privacy-category[data-permission="${previous}"]`)?.focus();
}
function entries(source:Source,setting:PermissionSetting){return source.permissions.filter(p=>(setting.categories as readonly string[]).includes(p.category));}
function participating(_setting:PermissionSetting){return props.sources.filter(s=>s.source.kind!=='agent');}
const available=permissionSettings;
const rows=computed(()=>{
  const settings=props.sourceOnly?permissionSettings:selected.value?[selected.value]:[];
  return settings.flatMap(setting=>participating(setting).filter(item=>!props.sourceOnly||sourceKey(item.source)===sourceKey(props.sourceOnly)).map(item=>{
    const permissions=entries(item,setting),allowed=setting.id==='files'?item.mode==='follow':permissions.length>0&&permissions.every(p=>p.allowed);
    const blocked=setting.id!=='files'&&permissions.some(p=>p.blocked),unavailable=permissions.some(p=>p.unavailable);
    return {key:sourceKey(item.source)+':'+setting.id,source:item.source,name:item.name,setting,allowed,blocked,unavailable,title:props.sourceOnly?setting.label:item.name,
      description:setting.id==='files'?(allowed?'跟随 Agent 的文件范围':'仅使用自己的数据'):blocked?'此操作已被系统安全规则禁用':unavailable?'凭据服务未启用':props.sourceOnly?setting.description:({app:'应用',plugin:'插件',agent:'Agent'}[item.source.kind])};
  }));
});
watch(()=>props.sourceOnly&&sourceKey(props.sourceOnly),()=>{selectedId.value=null;});
</script>

<style scoped>
.privacy-settings{min-width:0}h3{font-size:14px;margin:0 0 8px}p{margin:8px 0 12px;font-size:12px;line-height:1.65;color:var(--ui-text-muted)}.privacy-list{border:1px solid var(--ui-border);border-radius:10px;overflow:hidden}.privacy-category,.privacy-row{display:flex;align-items:center;gap:12px;width:100%;box-sizing:border-box;padding:13px 14px;min-height:51px;border:0;border-bottom:1px solid var(--ui-border);background:transparent;color:var(--ui-text);font:inherit;text-align:left}.privacy-list>:last-child{border-bottom:0}.privacy-category{font-size:13px;cursor:pointer}.privacy-category:hover{background:var(--ui-hover)}.privacy-category>span:first-child{flex:1}.privacy-category small,.privacy-chevron{color:var(--ui-text-muted)}.privacy-chevron{font-size:21px;line-height:1}.privacy-row>div{flex:1;min-width:0}.privacy-row strong{display:block;font-size:13px;font-weight:500;overflow-wrap:anywhere}.privacy-row small{display:block;font-size:12px;color:var(--ui-text-muted);line-height:1.6;margin-top:3px}.privacy-switch{flex:0 0 auto;width:44px;height:26px;padding:3px;border:0;border-radius:16px;background:var(--ui-border);cursor:pointer;transition:background .15s}.privacy-switch[aria-checked=true]{background:#30a86b}.privacy-switch span{display:block;width:20px;height:20px;border-radius:50%;background:white;box-shadow:0 1px 3px #0002;transition:transform .15s}.privacy-switch[aria-checked=true] span{transform:translateX(18px)}.privacy-switch:disabled{opacity:.5;cursor:default}.privacy-switch:focus-visible{outline:2px solid var(--ui-accent,#2563eb);outline-offset:3px}.privacy-back{border:0;background:transparent;color:var(--ui-accent,#2563eb);font:inherit;font-size:13px;cursor:pointer;padding:0 0 14px}.privacy-note{margin:10px 2px 0}@media(prefers-reduced-motion:reduce){.privacy-switch,.privacy-switch span{transition:none}}
</style>
