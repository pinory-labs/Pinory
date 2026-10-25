<template>
  <div ref="root" class="mobile-app-host-controls" @pointerdown.stop @focusout="closeOnFocusOut">
    <div class="mobile-app-host-capsule" role="group" aria-label="应用操作">
      <button class="mobile-app-host-more" type="button" aria-label="更多选项" title="更多选项" :aria-expanded="menuOpen" @click="toggleMenu">
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="2.2" /><circle cx="12" cy="12" r="2.2" /><circle cx="19" cy="12" r="2.2" /></svg>
      </button>
      <span v-if="!exclusive" class="mobile-app-host-divider" aria-hidden="true"></span>
      <button v-if="!exclusive" class="mobile-app-host-workspace" type="button" aria-label="关闭应用" title="关闭应用" @click="emit('close')">
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="7.5" /><circle cx="12" cy="12" r="2.6" fill="currentColor" stroke="none" /></svg>
      </button>
    </div>
    <div v-if="menuOpen" class="mobile-app-host-menu" role="menu" aria-label="Pinory 应用菜单">
      <button v-if="agentPanel !== false" type="button" role="menuitem" @click="run('chat')">{{ exclusive ? '打开对话 / Agent' : '打开聊天 / Agent' }}</button>
      <button v-if="exclusive" type="button" role="menuitem" :disabled="busy" @click="run('clearSession')">清空会话</button>
      <button v-if="exclusive" type="button" role="menuitem" :disabled="busy" @click="run('refresh')">刷新界面</button>
      <button v-if="exclusive" type="button" role="menuitem" :disabled="busy" @click="run('reload')">重载应用</button>
      <button type="button" role="menuitem" @click="run('details')">应用信息</button>
      <button type="button" role="menuitem" @click="run('install')">添加到主屏幕</button>
      <button v-if="!exclusive && browserFullscreenAvailable" type="button" role="menuitem" @click="run('browser-fullscreen')">{{ browserFullscreenActive ? '退出浏览器全屏' : '浏览器全屏' }}</button>
      <button v-if="!exclusive" type="button" role="menuitem" :disabled="busy" @click="run('reload')">重新载入</button>
      <button v-if="!exclusive" type="button" role="menuitem" @click="run('workspace')">返回工作区</button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";

const props = defineProps<{ exclusive?: boolean; agentPanel?: boolean; browserFullscreenAvailable: boolean; browserFullscreenActive: boolean; busy: boolean; menuOpen: boolean }>();
const emit = defineEmits<{ workspace: []; chat: []; details: []; install: []; reload: []; refresh: []; clearSession: []; browserFullscreen: []; close: []; menuOpen: [value: boolean] }>();
const root = ref<HTMLElement | null>(null);
function run(action: "chat" | "details" | "install" | "reload" | "refresh" | "clearSession" | "browser-fullscreen" | "workspace") {
  emit("menuOpen", false);
  if (action === "chat") emit("chat");
  else if (action === "details") emit("details");
  else if (action === "install") emit("install");
  else if (action === "reload") emit("reload");
  else if (action === "refresh") emit("refresh");
  else if (action === "clearSession") emit("clearSession");
  else if (action === "browser-fullscreen") emit("browserFullscreen");
  else emit("workspace");
}
function toggleMenu() { emit("menuOpen", !props.menuOpen); }
function closeOnOutside(event: PointerEvent) {
  if (props.menuOpen && !root.value?.contains(event.target as Node)) emit("menuOpen", false);
}
function closeOnEscape(event: KeyboardEvent) {
  if (event.key === "Escape" && props.menuOpen) { event.stopPropagation(); emit("menuOpen", false); }
}
function closeOnFocus(event: FocusEvent) {
  if (props.menuOpen && !root.value?.contains(event.target as Node)) emit("menuOpen", false);
}
function closeOnFocusOut(event: FocusEvent) {
  if (!props.menuOpen) return;
  const next = event.relatedTarget as Node | null;
  if (next && root.value?.contains(next)) return;
  emit("menuOpen", false);
}
onMounted(() => { document.addEventListener("pointerdown", closeOnOutside); document.addEventListener("focusin", closeOnFocus); document.addEventListener("keydown", closeOnEscape); });
onBeforeUnmount(() => { document.removeEventListener("pointerdown", closeOnOutside); document.removeEventListener("focusin", closeOnFocus); document.removeEventListener("keydown", closeOnEscape); });
</script>
