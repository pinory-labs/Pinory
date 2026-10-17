<template>
  <DialogFrame title="应用信息" @close="emit('close')">
    <p v-if="details.label" class="app-detail-name">{{ details.label }}</p>
    <p v-if="details.description" class="app-detail-description">{{ details.description }}</p>
    <dl class="app-detail-facts">
      <dt>版本</dt><dd>{{ details.packageVersion || '未声明' }}</dd>
      <dt>状态</dt><dd>{{ details.status || (details.error ? '操作未完成' : '运行中') }}</dd>
    </dl>
    <p v-if="details.unavailable" class="app-detail-hint">保存好内容后，可在应用菜单中选择“重新载入”来恢复连接。</p>
    <p v-else-if="details.error" class="app-detail-hint">刚才的操作没有完成，请重试。</p>
    <template #footer><button type="button" @click="emit('close')">关闭</button></template>
  </DialogFrame>
</template>
<script setup lang="ts">
import DialogFrame from "./DialogFrame.vue";
defineProps<{ details: Record<string, unknown> }>();
const emit = defineEmits<{ close: [] }>();
</script>
<style scoped>
.app-detail-name { margin: 0 0 8px; font-size: 17px; font-weight: 600; }
.app-detail-description, .app-detail-hint { font-size: 13px; line-height: 1.7; color: var(--ui-text-muted); }
.app-detail-description { margin: 0 0 18px; }
.app-detail-facts { display: grid; grid-template-columns: auto 1fr; gap: 8px 16px; font-size: 13px; }
.app-detail-facts dt { opacity: .7; } .app-detail-facts dd { margin: 0; overflow-wrap: anywhere; }
</style>
