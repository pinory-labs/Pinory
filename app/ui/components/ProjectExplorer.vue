<template>
  <div class="sidebar-explorer" :class="{ open }">
    <div class="explorer-head">
      <button class="explorer-title-button" type="button" @click="open = !open">
        <span :class="{ open }">▸</span>
        <strong>工作目录</strong>
      </button>
      <button
        class="explorer-refresh-button"
        :class="{ active: workspaceOpen }"
        type="button"
        :title="workspaceOpen ? '关闭文件工作台' : '文件工作台'"
        :aria-label="workspaceOpen ? '关闭文件工作台' : '文件工作台'"
        @click="emit('toggleWorkspace')"
      >
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v14H4z"></path><path d="M9 5v14"></path></svg>
      </button>
      <button class="explorer-refresh-button" type="button" title="刷新工作目录" aria-label="刷新工作目录" @click="void tree?.refresh()">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12a9 9 0 0 1-15.4 6.4"></path><path d="M3 12A9 9 0 0 1 18.4 5.6"></path><path d="M18 2v4h-4"></path><path d="M6 22v-4h4"></path></svg>
      </button>
    </div>
    <ProjectDirectoryTree
      v-if="open"
      ref="tree"
      :project-id="projectId"
      :refresh-key="refreshKey"
      compact
      @preview="emit('preview', $event)"
      @reference="emit('reference', $event)"
      @open-workspace="emit('openWorkspace', $event)"
    />
  </div>
</template>

<script setup lang="ts">
import { ref } from "vue";
import type { ProjectFile } from "../app/types";
import ProjectDirectoryTree from "./ProjectDirectoryTree.vue";

defineProps<{ projectId: string; refreshKey: number; workspaceOpen: boolean }>();
const emit = defineEmits<{
  preview: [entry: ProjectFile];
  reference: [entry: ProjectFile];
  openWorkspace: [entry: ProjectFile];
  toggleWorkspace: [];
}>();
const open = ref(true);
const tree = ref<InstanceType<typeof ProjectDirectoryTree>>();
</script>
