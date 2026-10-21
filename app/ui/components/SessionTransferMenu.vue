<template>
  <button
    ref="anchor"
    class="topbar-text-button"
    type="button"
    title="导入 / 导出"
    aria-label="导入 / 导出"
    :aria-expanded="open"
    @click="open = !open"
  >
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M7 4v8m-3-4 3 4 3-4"></path>
      <path d="M17 20v-8m-3 4 3-4 3 4"></path>
    </svg>
    <span>导入 / 导出</span>
  </button>
  <ComposerPopover v-if="open" :anchor="anchor" :width="250" :mobile="mobile" :dark="dark" label="导入与导出会话" @close="close">
    <div class="session-transfer">
      <button :disabled="blank" type="button" @click="emit('export', 'html'); close()">导出 HTML · 阅读副本</button>
      <button :disabled="blank" type="button" @click="emit('export', 'jsonl'); close()">导出 JSONL · 当前分支</button>
      <button type="button" @click="file?.click()">导入 JSONL · 新建会话</button>
      <small>JSONL 可继续对话；附件文件需另行复制。</small>
    </div>
    </ComposerPopover>
  <input ref="file" type="file" accept=".jsonl,application/x-ndjson" hidden @change="select" />
</template>
<script setup lang="ts">
import { ref } from 'vue';
import ComposerPopover from './ComposerPopover.vue';
defineProps<{ blank: boolean; mobile: boolean; dark: boolean }>();
const emit = defineEmits<{ export: [format: 'html' | 'jsonl']; import: [file: File] }>();
const anchor = ref<HTMLButtonElement | null>(null), file = ref<HTMLInputElement>(), open = ref(false);
function close() { open.value = false; }
function select() { const selected = file.value?.files?.[0]; if (selected) emit('import', selected); if (file.value) file.value.value = ''; close(); }
</script>
<style scoped>
.session-transfer { font-size: 12px; display: grid; gap: 8px; padding: 12px; }
button { font: inherit; text-align: left; cursor: pointer; }
small { line-height: 1.5; color: var(--ui-text-muted); }
</style>
