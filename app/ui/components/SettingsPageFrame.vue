<template>
  <section class="settings-page" role="region" :aria-label="title" :aria-busy="busy" @keydown.esc="closeOnEscape">
    <header class="settings-page-header">
      <slot name="sidebar" />
      <button type="button" class="settings-page-back" :aria-label="returnLabel" :title="returnLabel" :disabled="busy" @click="emit('close')">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m14 6-6 6 6 6" /></svg>
      </button>
      <div class="settings-page-title">
        <h1 ref="heading" tabindex="-1">{{ title }}</h1>
        <span v-if="subtitle">{{ subtitle }}</span>
      </div>
      <button type="button" class="settings-page-close" aria-label="关闭设置" title="关闭设置" :disabled="busy" @click="emit('close')">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
      </button>
    </header>
    <nav class="settings-page-navigation" aria-label="设置页面导航">
      <button v-for="page in pages" :key="page.key" type="button" :aria-label="page.label" :aria-current="activePage === page.key ? 'page' : undefined" :class="{ active: activePage === page.key }" :disabled="busy" @click="emit('navigate', page.key)">
        {{ page.label }}<span v-if="dirtyPages?.[page.key]" class="settings-page-draft" aria-label="有未保存修改"></span><em v-if="page.key === 'permissions' && pendingCount" class="sidebar-footer-badge">{{ pendingCount }}</em>
      </button>
    </nav>
    <div class="settings-page-body"><slot /></div>
    <footer class="settings-page-footer"><slot name="footer" /></footer>
  </section>
</template>

<script setup lang="ts">
import { onMounted, ref } from "vue";
import type { SettingsPageKey } from "../app/types";

const props = defineProps<{ title: string; subtitle?: string; returnLabel: string; activePage: SettingsPageKey; busy: boolean; dirtyPages?: Partial<Record<SettingsPageKey, boolean>>; pendingCount?: number }>();
const emit = defineEmits<{ close: []; navigate: [page: SettingsPageKey] }>();
const heading = ref<HTMLElement>();
const pages: { key: SettingsPageKey; label: string }[] = [
  { key: "general", label: "通用" },
  { key: "permissions", label: "权限" },
  { key: "modelManager", label: "模型" },
  { key: "skillManager", label: "扩展" },
];
onMounted(() => heading.value?.focus({ preventScroll: true }));
function closeOnEscape(event: KeyboardEvent) {
  if (event.defaultPrevented || props.busy) return;
  event.stopPropagation();
  emit('close');
}
</script>
