<template>
  <DialogFrame :title="`卸载${kindLabel}`" :subtitle="request.name" panel-class="extension-uninstall-dialog" @close="close">
    <p v-if="loading" role="status">正在检查扩展和数据目录…</p>
    <template v-else-if="plan">
      <p>卸载{{ plan.scope === 'global' ? '全局' : '当前项目' }}安装的{{ kindLabel }}「{{ plan.name }}」。{{ plan.scope === 'global' ? '所有项目将不再使用这份全局安装。' : '' }}</p>
      <code class="uninstall-path">{{ plan.targetPath }}</code>
      <fieldset class="uninstall-data-options" :disabled="busy">
        <legend>扩展数据</legend>
        <label><input v-model="dataMode" type="radio" value="keep" />保留数据（默认），重新安装后可继续使用</label>
        <label><input v-model="dataMode" type="radio" value="delete" :disabled="!plan.dataDirectories.length" />删除选中的数据目录</label>
      </fieldset>
      <p v-if="!plan.dataDirectories.length" class="settings-note">没有发现此扩展的数据目录。</p>
      <div v-else class="uninstall-directories">
        <label v-for="directory in plan.dataDirectories" :key="directory.path" class="uninstall-directory">
          <input v-model="selectedPaths" type="checkbox" :value="directory.path" :disabled="busy || dataMode !== 'delete'" />
          <span><strong>{{ directory.label }}</strong><code class="uninstall-path">{{ directory.path }}</code><small v-if="directory.shared" class="uninstall-warning">同名扩展的其他安装也可能使用此目录，删除将同时清除它们的数据。</small></span>
        </label>
      </div>
      <p v-if="dataMode === 'delete' && selectedPaths.length" class="uninstall-warning">选中的数据会永久删除。请确认不再需要这些数据。</p>
      <p v-if="plan.scope === 'global'" class="settings-note">列出全局和已登记项目的数据；未登记的项目目录不会被扫描或清理。</p>
    </template>
    <p v-if="error" role="alert" class="uninstall-warning">{{ error }}</p>
    <template #footer>
      <button type="button" :disabled="busy" @click="close">取消</button>
      <button v-if="!plan && !loading" type="button" @click="void loadPlan()">重试</button>
      <button class="uninstall-confirm" type="button" :disabled="loading || busy || !plan || dataMode === 'delete' && !selectedPaths.length" @click="void submit()">{{ busy ? '正在卸载…' : dataMode === 'delete' ? '卸载并删除数据' : '卸载并保留数据' }}</button>
    </template>
  </DialogFrame>
</template>
<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import DialogFrame from "./DialogFrame.vue";
import type { ExtensionUninstallPlan, ExtensionUninstallRequest } from "../../shared/extension-uninstall";
const props = defineProps<{ request: ExtensionUninstallRequest }>();
const emit = defineEmits<{ close: []; completed: [request: ExtensionUninstallRequest, warning: string] }>();
const kindLabel = computed(() => ({ app: "应用", plugin: "插件", skill: "Skill" }[props.request.kind]));
const plan = ref<ExtensionUninstallPlan | null>(null), loading = ref(false), busy = ref(false), error = ref("");
const dataMode = ref("keep"), selectedPaths = ref<string[]>([]);
watch(dataMode, mode => { selectedPaths.value = mode === "delete" ? plan.value?.dataDirectories.filter(directory => !directory.shared).map(directory => directory.path) ?? [] : []; });
function close() { if (!busy.value) emit("close"); }
async function loadPlan() {
  loading.value = true; error.value = "";
  try {
    const response = await fetch("/api/resources/uninstall-plan", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(props.request) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error ?? `HTTP ${response.status}`);
    plan.value = data.plan;
  } catch (cause) { error.value = cause instanceof Error ? cause.message : String(cause); }
  finally { loading.value = false; }
}
async function submit() {
  if (!plan.value || busy.value) return;
  busy.value = true; error.value = "";
  try {
    const response = await fetch("/api/resources/uninstall", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
      projectId: props.request.projectId, kind: plan.value.kind, targetPath: plan.value.targetPath, resourceId: plan.value.resourceId, scope: plan.value.scope,
      deleteDataPaths: dataMode.value === "delete" ? selectedPaths.value : []
    }) });
    const data = await response.json();
    if (!response.ok) throw new Error([data.error ?? `HTTP ${response.status}`, ...(data.transaction?.retainedBackupPaths ?? []).map((path: string) => `保留的备份：${path}`)].join("\n"));
    const cleanup = data.transaction?.phases?.find((phase: { name: string; status: string }) => phase.name === "cleanup" && phase.status === "failed");
    const warning = [data.warning, cleanup ? `扩展已卸载，但备份未完全删除：${(data.transaction.retainedBackupPaths ?? []).join('、')}` : ""].filter(Boolean).join("\n");
    emit("completed", props.request, warning);
  } catch (cause) { error.value = cause instanceof Error ? cause.message : String(cause); }
  finally { busy.value = false; }
}
onMounted(() => { void loadPlan(); });
</script>
<style scoped>
.extension-uninstall-dialog { position: relative; }
:deep(.dialog-body) { overflow: auto; align-content: start; }
p { margin: 0; line-height: 1.6; }
.uninstall-path { display: block; overflow-wrap: anywhere; font-size: 12px; color: var(--ui-text-muted); white-space: pre-wrap; }
.uninstall-data-options { display: grid; min-width: 0; gap: 12px; margin: 0; padding: 12px; border: 1px solid var(--ui-border); border-radius: var(--ui-radius-control); }
.uninstall-data-options label, .uninstall-directory { display: flex; gap: 8px; align-items: start; font-size: 13px; cursor: pointer; }
input { flex: 0 0 auto; margin-top: 3px; accent-color: var(--ui-accent); }
.uninstall-directories { display: grid; gap: 12px; }
.uninstall-directory span { display: grid; gap: 4px; min-width: 0; }
.uninstall-warning { color: var(--ui-danger, #b45309); font-size: 12px; white-space: pre-wrap; }
.uninstall-confirm { color: var(--ui-danger, #b91c1c); background: var(--ui-surface-soft); }
</style>
