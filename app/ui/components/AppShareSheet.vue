<template>
  <DialogFrame :title="prompt.title ?? '发送副本'" :subtitle="prompt.file.name" panel-class="app-share-dialog" @close="emit('close')">
    <div v-if="prompt.preview || prompt.downloadUrl" class="file-sheet-actions">
      <button v-if="prompt.preview" type="button" @click="prompt.preview()">预览</button>
      <a v-if="prompt.downloadUrl" :href="prompt.downloadUrl" :download="prompt.file.name" @click="emit('close')">下载文件</a>
    </div>
    <p v-if="prompt.targets.length && (prompt.preview || prompt.downloadUrl)" class="file-sheet-label">选择应用</p>
    <div v-if="prompt.targets.length" class="app-share-targets">
      <button v-for="target in prompt.targets" :key="target.key" class="app-share-target" type="button" @click="emit('select', target.key, remember)">
        <AppIcon :icon="target.icon" />
        <span>{{ target.label }}</span>
      </button>
    </div>
    <p v-else class="app-share-empty">没有支持此格式的应用，可以下载文件。</p>
    <label v-if="prompt.remember && prompt.targets.length" class="file-association-remember"><input v-model="remember" type="checkbox">以后用所选应用打开这类文件</label>
    <template #footer><button type="button" @click="emit('close')">取消</button></template>
  </DialogFrame>
</template>

<script setup lang="ts">
import type { AppSharePrompt } from "../../shared/apps";
import AppIcon from "./AppIcon.vue";
import DialogFrame from "./DialogFrame.vue";
import { ref, watch } from "vue";

const props = defineProps<{ prompt: AppSharePrompt }>();
const remember = ref(false);
watch(() => props.prompt.requestId, () => { remember.value = false; });
const emit = defineEmits<{ select: [targetKey: string, remember: boolean]; close: [] }>();
</script>
