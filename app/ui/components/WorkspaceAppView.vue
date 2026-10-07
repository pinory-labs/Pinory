<template>
  <div class="workspace-app-view">
  <AppHost v-if="tab.connection" :connection="tab.connection" :dark="dark" :active="active" :refresh-key="refreshKey"
    :project-id="projectId" :project-path="projectPath" :navigation="tab.navigation"
    @close="emit('close')" @compose="emit('compose', $event)" @changed="emit('snapshot', $event)" @dirty="emit('dirty', $event)" @invalidated="emit('invalidated', $event)" />
  </div>
</template>
<script setup lang="ts">
import type { AppSnapshot, AppWorkspaceTab } from "../../shared/apps";
import AppHost from "./AppHost.vue";
defineProps<{ tab: AppWorkspaceTab; projectId: string; projectPath: string; refreshKey: number; dark: boolean; active: boolean }>();
const emit = defineEmits<{ close: []; compose: [text: string]; snapshot: [value: AppSnapshot]; dirty: [value: boolean]; invalidated: [message: string] }>();
</script>
