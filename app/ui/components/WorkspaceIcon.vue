<template>
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <template v-if="kind === 'theme'">
      <template v-if="dark">
        <circle cx="12" cy="12" r="4"></circle>
        <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"></path>
      </template>
      <path v-else d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path>
    </template>
    <template v-else>
      <rect x="3" y="3" width="18" height="18" rx="2"></rect>
      <path :d="kind === 'left-panel' ? 'M9 3v18' : 'M15 3v18'"></path>
    </template>
  </svg>
</template>

<script setup lang="ts">
defineProps<{ kind: 'theme' | 'left-panel' | 'right-panel'; dark?: boolean }>();
</script>
