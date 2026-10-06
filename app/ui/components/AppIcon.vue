<template>
  <span class="app-icon" :class="'app-icon-' + (icon || 'app')" aria-hidden="true">
    <svg viewBox="0 0 24 24">
      <template v-if="icon === 'folder'"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/><path d="M3 10h18"/></template>
      <template v-else-if="icon === 'document'"><path d="M6 3h8l4 4v14H6Z"/><path d="M14 3v5h4M9 12h6M9 16h6"/></template>
      <template v-else-if="icon === 'code'"><path d="m8 7-5 5 5 5m8-10 5 5-5 5m-3-13-2 16"/></template>
      <template v-else-if="icon === 'image'"><rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8" cy="8" r="1.5"/><path d="m3 17 5-5 4 4 4-6 5 7"/></template>
      <template v-else-if="icon === 'chart'"><path d="M4 3v17h17M8 16v-5m5 5V6m5 10V9"/></template>
      <template v-else><rect x="4" y="4" width="6" height="6" rx="1.5"/><rect x="14" y="4" width="6" height="6" rx="1.5"/><rect x="4" y="14" width="6" height="6" rx="1.5"/><rect x="14" y="14" width="6" height="6" rx="1.5"/></template>
    </svg>
  </span>
</template>
<script setup lang="ts">
import type { AppDeclaration } from "../../shared/apps";
defineProps<{ icon?: AppDeclaration["icon"] }>();
</script>
