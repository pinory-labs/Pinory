<template>
  <div
    v-if="items.length > 0"
    class="tool-activity-group"
    :class="{ live: hasLiveItem }"
  >
    <div
      ref="viewport"
      class="tool-activity-viewport"
      :class="{ bounded, faded: bounded && faded }"
      @scroll.passive="handleScroll"
    >
      <div ref="content" class="tool-activity-list">
        <div
          v-for="item in items"
          :key="item.id"
          class="tool-activity-item"
          :class="{ expanded: item.expanded }"
          :data-state="item.state"
        >
          <div class="tool-activity-row-shell">
            <button
              class="tool-activity-row"
              type="button"
              :aria-expanded="item.expanded"
              @click="emit('toggle', item.id)"
            >
              <span class="tool-activity-state" aria-hidden="true">
                <svg v-if="item.state === 'completed'" viewBox="0 0 16 16">
                  <path d="m3.5 8.2 2.8 2.8 6.2-6.3"></path>
                </svg>
                <svg v-else-if="item.state === 'failed' || item.state === 'timedOut'" viewBox="0 0 16 16">
                  <path d="m4.5 4.5 7 7m0-7-7 7"></path>
                </svg>
                <svg v-else-if="item.state === 'cancelled'" viewBox="0 0 16 16">
                  <path d="M4 8h8"></path>
                </svg>
                <span v-else></span>
              </span>
              <strong>{{ item.title }}</strong>
              <span class="tool-activity-preview" :title="item.preview">{{ item.preview }}</span>
              <em>{{ item.status }}</em>
              <svg class="tool-activity-chevron" viewBox="0 0 10 10" aria-hidden="true">
                <path d="M2 3.5 5 6.5 8 3.5"></path>
              </svg>
            </button>
            <button
              v-if="item.dismissible"
              class="tool-activity-dismiss"
              type="button"
              title="隐藏此工具记录"
              aria-label="隐藏此工具记录"
              @click.stop="emit('dismiss', item.id)"
            >
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path d="m4.5 4.5 7 7m0-7-7 7"></path>
              </svg>
            </button>
          </div>

          <div v-if="item.expanded" class="tool-activity-details">
            <section>
              <span>参数</span>
              <pre>{{ item.input }}</pre>
            </section>
            <section v-if="item.hasResult">
              <span>结果</span>
              <pre :class="{ empty: item.resultEmpty }">{{ item.result }}</pre>
            </section>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { shouldBoundToolActivities, type ToolActivityItem } from "../app/tool-activity";

const props = defineProps<{ items: ToolActivityItem[] }>();
const emit = defineEmits<{ dismiss: [id: string]; toggle: [id: string] }>();

const viewport = ref<HTMLElement | null>(null);
const content = ref<HTMLElement | null>(null);
const stickToBottom = ref(true);
const faded = ref(false);
const hasLiveItem = computed(() => props.items.some((item) => item.state === "running" || item.state === "waiting"));
const bounded = computed(() => shouldBoundToolActivities(props.items.length, props.items.some((item) => item.expanded)));

let resizeObserver: ResizeObserver | null = null;
let pinFrame: number | null = null;

function updateFade() {
  faded.value = (viewport.value?.scrollTop ?? 0) > 4;
}

function pinLatest() {
  if (!bounded.value || !stickToBottom.value || !viewport.value) return;
  if (pinFrame !== null) return;
  pinFrame = window.requestAnimationFrame(() => {
    pinFrame = null;
    if (!bounded.value || !stickToBottom.value || !viewport.value) return;
    viewport.value.scrollTop = viewport.value.scrollHeight;
    updateFade();
  });
}

function handleScroll() {
  const element = viewport.value;
  if (!element || !bounded.value) return;
  stickToBottom.value = element.scrollHeight - element.scrollTop - element.clientHeight <= 8;
  updateFade();
}

function connectObserver() {
  resizeObserver?.disconnect();
  resizeObserver = null;
  if (!bounded.value || !content.value) return;
  resizeObserver = new ResizeObserver(pinLatest);
  resizeObserver.observe(content.value);
  pinLatest();
}

onMounted(connectObserver);
watch(bounded, async () => {
  if (!bounded.value) {
    stickToBottom.value = true;
    faded.value = false;
  }
  await nextTick();
  connectObserver();
});

onBeforeUnmount(() => {
  resizeObserver?.disconnect();
  if (pinFrame !== null) window.cancelAnimationFrame(pinFrame);
});
</script>
