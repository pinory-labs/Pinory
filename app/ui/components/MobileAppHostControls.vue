<template>
  <div ref="root" class="mobile-app-host-controls" @pointerdown.stop @focusout="closeOnFocusOut">
    <div class="mobile-app-host-capsule" role="group" aria-label="应用操作">
      <button class="mobile-app-host-more" type="button" aria-label="更多选项" title="更多选项" :aria-expanded="menuOpen" @click="toggleMenu">
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="2.2" /><circle cx="12" cy="12" r="2.2" /><circle cx="19" cy="12" r="2.2" /></svg>
      </button>
      <span class="mobile-app-host-divider" aria-hidden="true"></span>
      <button class="mobile-app-host-workspace" type="button" aria-label="返回 Pinory" title="返回 Pinory" @click="emit('workspace')">
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="7.5" /><circle cx="12" cy="12" r="2.6" fill="currentColor" stroke="none" /></svg>
      </button>
    </div>
    <div v-if="menuOpen" class="mobile-app-host-menu" role="menu" aria-label="Pinory 应用菜单">
      <button type="button" role="menuitem" @click="run('chat')">打开聊天 / Agent</button>
      <button type="button" role="menuitem" @click="run('details')">应用信息</button>
      <button type="button" role="menuitem" @click="run('back')">应用内返回</button>
      <button type="button" role="menuitem" @click="run('share')">分享应用链接</button>
      <button type="button" role="menuitem" @click="run('install')">添加到主屏幕</button>
      <button v-if="browserFullscreenAvailable" type="button" role="menuitem" @click="run('browser-fullscreen')">{{ browserFullscreenActive ? '退出浏览器全屏' : '浏览器全屏' }}</button>
      <button type="button" role="menuitem" :disabled="busy" @click="run('reload')">重新载入</button>
      <button type="button" role="menuitem" @click="run('close')">关闭应用</button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";

const props = defineProps<{ browserFullscreenAvailable: boolean; browserFullscreenActive: boolean; busy: boolean; menuOpen: boolean }>();
const emit = defineEmits<{ workspace: []; chat: []; details: []; reload: []; browserFullscreen: []; close: []; back: []; share: []; install: []; menuOpen: [value: boolean] }>();
const root = ref<HTMLElement | null>(null);
function run(action: "chat" | "details" | "reload" | "browser-fullscreen" | "close" | "share" | "install" | "back") {
  emit("menuOpen", false);
  if (action === "chat") emit("chat");
  else if (action === "details") emit("details");
  else if (action === "reload") emit("reload");
  else if (action === "browser-fullscreen") emit("browserFullscreen");
  else if (action === "back") emit("back");
  else if (action === "share") emit("share");
  else if (action === "install") emit("install");
  else emit("close");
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
