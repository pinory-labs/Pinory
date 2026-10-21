<template>
  <div class="history-actions">
    <button ref="anchor" :title="label || '消息选项'" type="button" @click="open = !open">{{ label ? `★ ${label}` : '···' }}</button>
    <ComposerPopover v-if="open" :anchor="anchor" :width="290" :mobile="mobile" :dark="dark" label="消息选项" @close="close">
      <div class="history-menu">
        <form @submit.prevent="save">
          <label>书签名称<input v-model="draft" maxlength="120" placeholder="例如：方案已确认" :disabled="disabled" /></label>
          <button :disabled="disabled" type="submit">{{ draft.trim() ? '保存书签' : '清除书签' }}</button>
        </form>
      </div>
    </ComposerPopover>
  </div>
</template>
<script setup lang="ts">
import { ref, watch } from 'vue';
import ComposerPopover from './ComposerPopover.vue';
const props = defineProps<{ label?: string; disabled: boolean; mobile: boolean; dark: boolean }>();
const emit = defineEmits<{ bookmark: [label: string] }>();
const draft = ref(props.label ?? ''), anchor = ref<HTMLButtonElement | null>(null), open = ref(false);
watch(() => props.label, label => { draft.value = label ?? ''; });
function close() { open.value = false; }
function save() { emit('bookmark', draft.value.trim()); close(); }
</script>
<style scoped>
.history-actions { display: flex; align-items: center; gap: 8px; margin-top: 5px; color: var(--ui-text-muted); font-size: 11px; }
.history-actions > button { border: 0; background: transparent; color: inherit; font: inherit; padding: 2px 5px; max-width: 240px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.history-menu { display: grid; gap: 10px; padding: 12px; font-size: 12px; }
form, label { display: grid; gap: 6px; }
input { min-width: 0; width: 100%; box-sizing: border-box; padding: 6px; font: inherit; }
button { text-align: left; font: inherit; cursor: pointer; }
small { line-height: 1.5; }
</style>
