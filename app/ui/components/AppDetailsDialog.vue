<template>
  <DialogFrame title="应用详情" :subtitle="String(details.packageId ?? '')" @close="emit('close')">
    <dl class="app-detail-facts">
      <dt>版本</dt><dd>{{ details.packageVersion || '未声明' }}</dd>
      <dt>界面修订</dt><dd>{{ details.uiRevision || '暂无' }}</dd>
      <dt>当前修订</dt><dd>{{ details.revision || '暂无' }}</dd>
    </dl>
    <p v-if="outdated">应用代码已变化，可在保存后重载应用。</p>
    <p v-if="details.detailError">{{ details.detailError }}</p>
    <pre v-if="details.error" class="app-detail-error">{{ details.error }}</pre>
    <details v-if="runtimes.length"><summary>运行实例</summary><pre>{{ JSON.stringify(runtimes, null, 2) }}</pre></details>
    <table v-if="records.length" class="app-detail-records">
      <caption>最近的操作</caption><thead><tr><th>时间</th><th>类型</th><th>结果</th><th>耗时</th></tr></thead>
      <tbody><tr v-for="item in records" :key="item.id"><td>{{ new Date(item.at).toLocaleTimeString() }}</td><td>{{ item.stage === 'reload' ? '重载' : item.stage.toUpperCase() }}</td><td>{{ statuses[item.status] ?? item.status }}</td><td>{{ item.durationMs === undefined ? '—' : `${item.durationMs} ms` }}</td></tr></tbody>
    </table>
    <p v-else>暂无操作记录。</p>
    <template #footer><button type="button" @click="emit('close')">关闭</button></template>
  </DialogFrame>
</template>
<script setup lang="ts">
import { computed } from "vue";
import DialogFrame from "./DialogFrame.vue";
const props = defineProps<{ details: Record<string, unknown> }>();
const emit = defineEmits<{ close: [] }>();
type RecordEntry = { id: string; at: string; stage: string; status: string; durationMs?: number };
const records = computed(() => (Array.isArray(props.details.records) ? props.details.records as RecordEntry[] : []).slice(-12).reverse());
const runtimes = computed(() => Array.isArray(props.details.runtimes) ? props.details.runtimes : []);
const outdated = computed(() => props.details.revision && (props.details.uiRevision !== props.details.revision || runtimes.value.some(item => item.revision !== props.details.revision)));
const statuses: Record<string, string> = { pending: '进行中', succeeded: '完成', failed: '失败', cancelled: '已取消' };
</script>
<style scoped>
.app-detail-facts { display: grid; grid-template-columns: auto 1fr; gap: 8px 16px; font-size: 13px; }
.app-detail-facts dt { opacity: .7; } .app-detail-facts dd { margin: 0; overflow-wrap: anywhere; }
pre { max-height: 180px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; font-size: 12px; }
.app-detail-error { border-left: 3px solid #e06b6b; padding-left: 12px; }
.app-detail-records { width: 100%; margin-top: 16px; border-collapse: collapse; font-size: 12px; }
.app-detail-records caption { text-align: left; margin-bottom: 8px; }
.app-detail-records td, .app-detail-records th { text-align: left; padding: 6px 4px; border-bottom: 1px solid #8883; }
</style>
