<template>
  <div class="workspace-app-view">
  <component v-if="tab.definition.renderer" :is="nativeAppViews[tab.definition.renderer]"
    :project-id="projectId" :project-path="projectPath" :refresh-key="refreshKey" :navigation="tab.navigation" :active="active" :config="tab.definition.config.effective"
    @close="emit('close')" @dirty="emit('dirty', $event)" @reference="emit('reference', $event)"
    @changed="emit('filesChanged', $event)" @image="emit('image', $event)" />
  <AppHost v-else-if="tab.connection" :connection="tab.connection" :dark="dark" :active="active" :refresh-key="refreshKey"
    @changed="emit('snapshot', $event)" @dirty="emit('dirty', $event)" @invalidated="emit('invalidated', $event)" />
  </div>
</template>
<script setup lang="ts">
import type { AppSnapshot, AppWorkspaceTab } from "../../shared/apps";
import type { ProjectFile } from "../app/types";
import { nativeAppViews } from "../app/native-app-views";
import AppHost from "./AppHost.vue";
defineProps<{ tab: AppWorkspaceTab; projectId: string; projectPath: string; refreshKey: number; dark: boolean; active: boolean }>();
const emit = defineEmits<{ close: []; snapshot: [value: AppSnapshot]; dirty: [value: boolean]; invalidated: [message: string]; reference: [entry: ProjectFile]; filesChanged: [reloaded: boolean]; image: [value: { src: string; downloadUrl: string; name: string; path: string; mimeType: string; size: number }] }>();
</script>
