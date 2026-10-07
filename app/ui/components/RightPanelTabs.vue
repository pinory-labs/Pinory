<template>
  <nav class="right-panel-tabs" aria-label="右侧面板视图">
    <button v-if="showChat" type="button" :class="{ active: activeTab === 'chat' }" title="打开对话" @click="$emit('select', 'chat')"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H11l-4.5 4v-4.03A2.5 2.5 0 0 1 4 13.5Z"></path><path d="M8 8h8M8 11.5h5"></path></svg><span>对话</span></button>
    <button type="button" :class="{ active: activeTab === 'review' }" title="审核文件改动" @click="$emit('select', 'review')"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="5" r="2"></circle><circle cx="6" cy="19" r="2"></circle><circle cx="18" cy="12" r="2"></circle><path d="M6 7v10M8 5h3a7 7 0 0 1 7 7"></path></svg><span>审核</span></button>
    <button type="button" :class="{ active: activeTab === 'browser' }" @click="$emit('select', 'browser')"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"></rect><path d="M3 9h18"></path></svg><span>浏览器</span></button>
    <button v-for="panel in panels" :key="panel.key" type="button" :class="{ active: activeTab === panel.key }" :title="`${panel.extensionName} · ${panel.label}`" @click="$emit('select', panel.key)">
      <svg v-if="panel.icon === 'browser'" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"></rect><path d="M3 9h18M7 6.5h.01M10 6.5h.01"></path></svg>
      <svg v-else viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"></rect><path d="M9 3v18"></path></svg>
      <span>{{ panel.label }}</span>
    </button>
    <button class="right-panel-tabs-close" type="button" title="隐藏右侧栏" aria-label="隐藏右侧栏" @click="$emit('close')"><WorkspaceIcon kind="right-panel" /></button>
  </nav>
</template>

<script setup lang="ts">
import type { RightExtensionPanel } from "../app/right-panel";
import WorkspaceIcon from "./WorkspaceIcon.vue";
defineProps<{ activeTab: string; showChat?: boolean; panels: RightExtensionPanel[] }>();
defineEmits<{ select: [tab: string]; close: [] }>();
</script>
