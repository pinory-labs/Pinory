<template>
  <div ref="strip" class="horizontal-tool-strip" role="group" :aria-label="label">
    <button
      v-if="overflowing"
      class="tool-strip-arrow"
      :class="{ hidden: !canScrollLeft }"
      type="button"
      aria-label="向左滚动工具栏"
      title="向左滚动"
      :disabled="!canScrollLeft"
      @click="scroll(-1)"
    >
      <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m8 4-4 4 4 4m5-8-4 4 4 4" /></svg>
    </button>
    <div ref="viewport" class="tool-strip-viewport" @scroll.passive="syncScroll">
      <div ref="content" class="tool-strip-content"><slot /></div>
    </div>
    <button
      v-if="overflowing"
      class="tool-strip-arrow"
      :class="{ hidden: !canScrollRight }"
      type="button"
      aria-label="向右滚动工具栏"
      title="向右滚动"
      :disabled="!canScrollRight"
      @click="scroll(1)"
    >
      <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m3 4 4 4-4 4m5-8 4 4-4 4" /></svg>
    </button>
  </div>
</template>

<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref } from "vue";

defineProps<{ label: string }>();
const strip = ref<HTMLElement | null>(null);
const viewport = ref<HTMLElement | null>(null);
const content = ref<HTMLElement | null>(null);
const overflowing = ref(false);
const canScrollLeft = ref(false);
const canScrollRight = ref(false);
let observer: ResizeObserver | null = null;

function syncScroll() {
  const element = viewport.value;
  if (!element) return;
  canScrollLeft.value = element.scrollLeft > 1;
  canScrollRight.value = element.scrollWidth - element.clientWidth - element.scrollLeft > 1;
}

function syncLayout() {
  if (!strip.value || !content.value) return;
  // Compare against the whole strip so adding arrow gutters cannot keep an
  // otherwise fitting row in the overflow state.
  overflowing.value = content.value.scrollWidth > strip.value.clientWidth + 1;
  void nextTick(syncScroll);
}

function scroll(direction: number) {
  const element = viewport.value;
  if (!element) return;
  element.scrollBy({
    left: direction * Math.max(100, element.clientWidth * 0.75),
    behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth"
  });
}

onMounted(() => {
  observer = new ResizeObserver(syncLayout);
  for (const element of [strip.value, viewport.value, content.value]) {
    if (element) observer.observe(element);
  }
  syncLayout();
});
onBeforeUnmount(() => observer?.disconnect());
</script>

<style scoped>
.horizontal-tool-strip { display: flex; align-items: center; gap: 2px; min-width: 0; width: 100%; }
.tool-strip-viewport { flex: 1 1 0; min-width: 0; overflow-x: auto; scrollbar-width: none; touch-action: pan-x pinch-zoom; }
.tool-strip-viewport::-webkit-scrollbar { display: none; }
.tool-strip-content { display: flex; align-items: center; gap: 4px; width: max-content; }
.tool-strip-content :deep(> *) { flex: 0 0 auto; }
.tool-strip-arrow { display: flex; flex: 0 0 18px; align-items: center; justify-content: center; width: 18px; height: 28px; padding: 0; border-radius: 4px; color: #64748b; background: transparent; }
.tool-strip-arrow.hidden { visibility: hidden; }
.tool-strip-arrow:hover { color: #1f2937; background: #eef2f7; }
.tool-strip-arrow:focus-visible { outline: 2px solid #0d9488; outline-offset: -2px; }
.tool-strip-arrow svg { width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; }
:global(.app-shell.dark) .tool-strip-arrow { color: #94a3b8; }
:global(.app-shell.dark) .tool-strip-arrow:hover { color: #f3f4f6; background: #243047; }
</style>
