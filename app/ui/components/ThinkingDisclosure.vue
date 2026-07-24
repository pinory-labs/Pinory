<template>
  <div class="thinking-block" :class="{ active }">
    <button type="button" :aria-expanded="open" @click="userOpen = !open">
      <strong>{{ active ? "思考中" : "思考" }}</strong>
      <span v-if="thoughts.length > 1">{{ thoughts.length }} 段</span>
      <svg viewBox="0 0 10 10" aria-hidden="true">
        <path d="M2 3.5 5 6.5 8 3.5"></path>
      </svg>
    </button>
    <div v-if="open" ref="viewport" class="thinking-content" :class="{ previewing }">
      <pre ref="content">{{ text }}</pre>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";

const props = defineProps<{
  active: boolean;
  thoughts: string[];
}>();

const userOpen = ref<boolean | null>(null);
const viewport = ref<HTMLElement | null>(null);
const content = ref<HTMLElement | null>(null);
const open = computed(() => userOpen.value ?? props.active);
const previewing = computed(() => props.active && userOpen.value === null);
const text = computed(() => props.thoughts.join("\n\n"));
let resizeObserver: ResizeObserver | null = null;

function connectObserver() {
  resizeObserver?.disconnect();
  resizeObserver = null;
  if (!previewing.value || !content.value) return;
  resizeObserver = new ResizeObserver(() => {
    if (previewing.value && viewport.value) viewport.value.scrollTop = viewport.value.scrollHeight;
  });
  resizeObserver.observe(content.value);
}

onMounted(connectObserver);
watch([open, previewing], async () => {
  await nextTick();
  connectObserver();
});

onBeforeUnmount(() => resizeObserver?.disconnect());
</script>
