<template>
  <nav class="standalone-bottom-bar" aria-label="Web App 导航">
    <button
      class="standalone-bottom-item"
      :class="{ active: sidebarOpen }"
      type="button"
      aria-label="打开设置导航"
      :aria-expanded="sidebarOpen"
      @click="emit('open-sidebar')"
    >
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16" /></svg>
      <span>设置</span>
    </button>
    <div class="standalone-bottom-apps" role="group" aria-label="常用应用，可左右滑动" tabindex="0">
      <button
        v-for="app in apps"
        :key="app.key"
        class="standalone-bottom-item standalone-bottom-app"
        :class="{ active: activeKey === app.key }"
        type="button"
        :title="app.label"
        :aria-label="'打开 ' + app.label"
        :aria-current="activeKey === app.key ? 'page' : undefined"
        @click="emit('open-app', app)"
      >
        <AppIcon :icon="app.icon" />
        <span>{{ app.label }}</span>
      </button>
      <span v-if="!apps.length" class="standalone-bottom-empty">在左栏添加常用 App</span>
    </div>
    <button
      v-if="showClose"
      class="standalone-bottom-item standalone-bottom-close"
      type="button"
      :aria-label="closeLabel ?? '关闭当前应用'"
      :title="closeLabel ?? '关闭当前应用'"
      @click="emit('close-app')"
    >
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6 18 18M18 6 6 18" /></svg>
      <span>关闭</span>
    </button>
    <button
      class="standalone-bottom-item standalone-bottom-theme"
      type="button"
      :aria-label="dark ? '切换浅色模式' : '切换深色模式'"
      :title="dark ? '切换浅色模式' : '切换深色模式'"
      :aria-pressed="dark"
      @click="emit('toggle-theme')"
    >
      <svg v-if="dark" viewBox="0 0 24 24" aria-hidden="true"><path d="M20.5 15.5A8.5 8.5 0 0 1 8.5 3.5 8.5 8.5 0 1 0 20.5 15.5Z" /></svg>
      <svg v-else viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" /></svg>
      <span>主题</span>
    </button>
    <button
      v-if="showChat"
      class="standalone-bottom-item standalone-bottom-chat"
      :class="{ active: chatOpen }"
      type="button"
      aria-label="打开应用对话"
      :aria-expanded="chatOpen"
      @click="emit('open-chat')"
    >
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11.5a8 8 0 0 1-8 8H5l-3 2v-10a9 9 0 0 1 18 0Z" /><path d="M7 10h8M7 14h5" /></svg>
      <span>对话</span>
    </button>
  </nav>
</template>

<script setup lang="ts">
import AppIcon from "./AppIcon.vue";
import type { AppDefinition } from "../app/types";

defineProps<{
  apps: AppDefinition[];
  activeKey: string;
  sidebarOpen: boolean;
  dark: boolean;
  showClose: boolean;
  closeLabel?: string;
  showChat: boolean;
  chatOpen: boolean;
}>();
const emit = defineEmits<{
  'open-sidebar': [];
  'open-app': [app: AppDefinition];
  'close-app': [];
  'toggle-theme': [];
  'open-chat': [];
}>();
</script>
