<template>
  <DialogFrame :title="'分享文件'" :subtitle="prompt.file.name" panel-class="app-share-dialog" @close="emit('close')">
    <div v-if="prompt.targets.length" class="app-share-targets">
      <button v-for="target in prompt.targets" :key="target.key" class="app-share-target" type="button" @click="emit('select', target.key)">
        <AppIcon :icon="target.icon" />
        <span>{{ target.label }}</span>
      </button>
    </div>
    <p v-else class="app-share-empty">没有可用的应用</p>
    <template #footer><button type="button" @click="emit('close')">取消</button></template>
  </DialogFrame>
</template>

<script setup lang="ts">
import type { AppSharePrompt } from "../../shared/apps";
import AppIcon from "./AppIcon.vue";
import DialogFrame from "./DialogFrame.vue";

defineProps<{ prompt: AppSharePrompt }>();
const emit = defineEmits<{ select: [targetKey: string]; close: [] }>();
</script>
