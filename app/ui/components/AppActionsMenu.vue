<template>
  <button ref="trigger" type="button" class="app-nav-action topbar-icon-button" :title="busy ? '正在处理应用操作…' : '应用操作'" aria-label="应用操作" aria-haspopup="menu" :aria-expanded="open" :aria-busy="busy" @click="toggle">
    <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/></svg>
  </button>
  <Teleport to="body">
    <div v-if="open" ref="menu" class="app-actions-popup" :class="{ dark }" role="menu" :style="position" @keydown="keydown">
      <button role="menuitem" type="button" :disabled="busy" @click="choose('refresh')">刷新界面</button>
      <button role="menuitem" type="button" :disabled="busy" @click="choose('reload')">重载应用</button>
      <button role="menuitem" type="button" @click="choose('details')">应用信息</button>
      <button role="menuitem" type="button" @click="choose('back')">应用内返回</button>
      <button role="menuitem" type="button" @click="choose('share')">分享应用链接</button>
      <button role="menuitem" type="button" @click="choose('install')">添加到主屏幕</button>
    </div>
  </Teleport>
</template>
<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref } from "vue";
defineProps<{ busy: boolean; dark: boolean }>();
type MenuAction = "refresh" | "reload" | "details" | "share" | "install" | "back";
const emit = defineEmits<{ action: [action: MenuAction] }>();
const trigger = ref<HTMLElement>(), menu = ref<HTMLElement>(), open = ref(false), position = ref({ left: "0px", top: "0px" });
function close() { open.value = false; document.removeEventListener("pointerdown", outside); window.removeEventListener("resize", close); window.removeEventListener("scroll", close, true); }
function outside(event: PointerEvent) { if (!trigger.value?.contains(event.target as Node) && !menu.value?.contains(event.target as Node)) close(); }
async function toggle() {
  if (open.value) { close(); return; }
  const rect = trigger.value!.getBoundingClientRect();
  position.value = { left: `${Math.max(8, Math.min(rect.right - 156, window.innerWidth - 164))}px`, top: `${rect.bottom + 4}px` };
  open.value = true; document.addEventListener("pointerdown", outside); window.addEventListener("resize", close);
  window.addEventListener("scroll", close, true);
  await nextTick(); menu.value?.querySelector<HTMLElement>("button:not(:disabled)")?.focus();
}
function choose(action: MenuAction) { close(); trigger.value?.focus(); emit("action", action); }
function keydown(event: KeyboardEvent) {
  if (event.key === "Escape" || event.key === "Tab") { close(); trigger.value?.focus(); if (event.key === "Escape") event.preventDefault(); }
  if (!["ArrowDown", "ArrowUp"].includes(event.key)) return;
  event.preventDefault();
  const buttons = [...menu.value!.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
  buttons[(buttons.indexOf(document.activeElement as HTMLButtonElement) + (event.key === "ArrowDown" ? 1 : buttons.length - 1)) % buttons.length]?.focus();
}
onBeforeUnmount(close);
</script>
<style scoped>
.app-actions-popup { position: fixed; z-index: 80; width: 156px; padding: 4px; border: 1px solid #dce1e8; border-radius: 8px; background: #fff; box-shadow: 0 8px 24px #0002; }
.app-actions-popup button { display: block; width: 100%; border: 0; border-radius: 4px; padding: 8px 12px; text-align: left; background: transparent; color: inherit; font-size: 13px; cursor: pointer; }
.app-actions-popup button:hover, .app-actions-popup button:focus-visible { background: #eef2f7; outline: none; }
.app-actions-popup button:disabled { opacity: .5; cursor: default; }
.app-actions-popup.dark { color: #e2e8f0; background: #202731; border-color: #394351; }
.app-actions-popup.dark button:hover, .app-actions-popup.dark button:focus-visible { background: #303a48; }
</style>
