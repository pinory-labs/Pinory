<template>
  <Teleport to="body">
    <div class="composer-popover-layer" :class="{ dark, mobile }" @pointerdown.self="emit('close')">
      <div ref="panel" class="composer-popover composer-detached-popover" :style="position" role="dialog" :aria-label="label">
        <slot />
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch, type CSSProperties } from "vue";

const props = defineProps<{ anchor: HTMLElement | null; mobile: boolean; dark: boolean; label: string; width?: number }>();
const emit = defineEmits<{ close: [] }>();
const panel = ref<HTMLElement | null>(null);
const position = ref<CSSProperties>({ visibility: "hidden" });
let frame = 0;

function updatePosition() {
  const anchor = props.anchor;
  if (!anchor?.isConnected) { emit("close"); return; }
  const rect = anchor.getBoundingClientRect();
  const gutter = 12;
  const gap = 8;
  const width = Math.min(props.mobile ? window.innerWidth - gutter * 2 : props.width ?? 360, window.innerWidth - gutter * 2);
  const above = rect.top - gutter - gap;
  const below = window.innerHeight - rect.bottom - gutter - gap;
  const placeAbove = above >= 220 || above >= below;
  position.value = {
    width: `${width}px`,
    left: `${props.mobile ? gutter : Math.max(gutter, Math.min(rect.left, window.innerWidth - width - gutter))}px`,
    top: placeAbove ? "auto" : `${rect.bottom + gap}px`,
    bottom: placeAbove ? `${window.innerHeight - rect.top + gap}px` : "auto",
    maxHeight: `${Math.max(0, Math.min(430, placeAbove ? above : below))}px`
  };
}

function schedulePosition() {
  if (!frame) frame = requestAnimationFrame(() => { frame = 0; updatePosition(); });
}

function handlePointerDown(event: PointerEvent) {
  const target = event.target;
  if (target instanceof Node && !panel.value?.contains(target) && !props.anchor?.contains(target)) emit("close");
}

function handleKeydown(event: KeyboardEvent) {
  if (event.key !== "Escape") return;
  event.preventDefault();
  event.stopPropagation();
  props.anchor?.focus({ preventScroll: true });
  emit("close");
}

watch(() => [props.anchor, props.mobile, props.width], () => { void nextTick(updatePosition); });
onMounted(() => {
  updatePosition();
  window.addEventListener("resize", schedulePosition);
  window.addEventListener("scroll", schedulePosition, true);
  document.addEventListener("pointerdown", handlePointerDown, true);
  document.addEventListener("keydown", handleKeydown, true);
});
onBeforeUnmount(() => {
  cancelAnimationFrame(frame);
  window.removeEventListener("resize", schedulePosition);
  window.removeEventListener("scroll", schedulePosition, true);
  document.removeEventListener("pointerdown", handlePointerDown, true);
  document.removeEventListener("keydown", handleKeydown, true);
});
</script>
