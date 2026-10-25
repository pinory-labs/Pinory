<template>
  <span class="app-icon" :class="'app-icon-' + (icon || 'app')" aria-hidden="true">
    <svg viewBox="0 0 24 24" v-html="appIconShapes[icon || 'app'] || appIconShapes.app"></svg>
  </span>
</template>
<script setup lang="ts">
import type { AppDeclaration } from "../../shared/apps";
import { appIconShapes } from "../../shared/app-icons";
defineProps<{ icon?: AppDeclaration["icon"] }>();
</script>
