<template>
  <div class="workspace-app-view">
  <AppHost v-if="tab.connection" :key="`${tab.id}:${tab.viewRevision ?? 0}`" :connection="tab.connection" :dark="dark" :active="active" :refresh-key="refreshKey" :unavailable="tab.unavailable" :operation-error="tab.operationError" :transition="tab.transition" :platform="mobile ? 'mobile' : 'desktop'" :presentation="tab.definition.presentation" :runtime="tab.definition.runtime" :mobile-immersive="mobileImmersive" :overlay-open="overlayOpen" :menu-open="menuOpen" :dirty="dirty" :request-display-mode="requestDisplayMode"
    :open-document="openDocument" :open-target="openTarget" :open-agent="openAgent" :session-id="sessionId" :session-pending="sessionPending" :project-id="projectId" :project-path="projectPath" :navigation="tab.navigation" :file-deliveries="tab.fileDeliveries" :open-file-handoff="openFileHandoff"
    @close="emit('close')" @compose="emit('compose', $event)" @dirty="emit('dirty', $event)" @invalidated="emit('invalidated', $event)" @connection-recovered="(previous, replacement) => emit('connectionRecovered', previous, replacement)" @details="emit('details', $event)" @agent-work="emit('agentWork', $event)" @share-file="emit('shareFile', $event)" @share-file-cancel="emit('shareFileCancel', $event)" @chat="emit('chat')" @reload="emit('reload')" @menu-open="emit('menuOpen', $event)" />
  </div>
</template>
<script setup lang="ts">
import type { AppSharePrompt, AppWorkspaceTab, AppFileHandoffOpen } from "../../shared/apps";
import type { AppOpenTarget } from "../../../resources/extension-runtime/platform-contract";
import AppHost from "./AppHost.vue";
defineProps<{ tab: AppWorkspaceTab; sessionId?: string; sessionPending?: boolean; projectId: string; projectPath: string; refreshKey: number; dark: boolean; active: boolean; mobile: boolean; mobileImmersive: boolean; overlayOpen: boolean; menuOpen: boolean; dirty: boolean; openDocument?: (file: import("../../shared/apps").AppDocumentOpen, signal: AbortSignal) => Promise<unknown>; openTarget?: (target: AppOpenTarget) => Promise<void>; openAgent?: (sessionId?: string) => Promise<void>; openFileHandoff?: (value: AppFileHandoffOpen, signal: AbortSignal) => Promise<void>; requestDisplayMode: (mode: "inline" | "fullscreen") => Promise<"inline" | "fullscreen"> }>();
const emit = defineEmits<{ close: []; compose: [text: string]; dirty: [value: boolean]; invalidated: [message: string]; connectionRecovered: [previous: import("../../shared/apps").AppConnection, replacement: import("../../shared/apps").AppConnection]; details: [message?: string]; agentWork: [work: Record<string, unknown>]; shareFile: [prompt: AppSharePrompt]; shareFileCancel: [requestId: string]; chat: []; reload: []; menuOpen: [value: boolean] }>();
</script>
