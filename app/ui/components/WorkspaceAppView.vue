<template>
  <div class="workspace-app-view">
  <AppHost v-if="tab.connection" :key="tab.connection.token" :connection="tab.connection" :dark="dark" :active="active" :refresh-key="refreshKey" :unavailable="tab.unavailable" :operation-error="tab.operationError" :transition="tab.transition"
    :session-id="sessionId" :session-pending="sessionPending" :project-id="projectId" :project-path="projectPath" :navigation="tab.navigation"
    @close="emit('close')" @compose="emit('compose', $event)" @dirty="emit('dirty', $event)" @invalidated="emit('invalidated', $event)" @details="emit('details', $event)" @agent-work="emit('agentWork', $event)" />
  </div>
</template>
<script setup lang="ts">
import type { AppWorkspaceTab } from "../../shared/apps";
import AppHost from "./AppHost.vue";
defineProps<{ tab: AppWorkspaceTab; sessionId?: string; sessionPending?: boolean; projectId: string; projectPath: string; refreshKey: number; dark: boolean; active: boolean }>();
const emit = defineEmits<{ close: []; compose: [text: string]; dirty: [value: boolean]; invalidated: [message: string]; details: [message: string]; agentWork: [work: Record<string, unknown>] }>();
</script>
