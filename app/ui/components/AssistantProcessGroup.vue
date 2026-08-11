<template>
  <div class="assistant-process" :class="{ active: state === 'running', expanded: open }" :data-state="state">
    <button class="assistant-process-row" type="button" :aria-expanded="open" @click="toggleOpen">
      <span class="assistant-process-state" aria-hidden="true">
        <svg v-if="state === 'completed'" class="assistant-process-history-icon" viewBox="0 0 16 16">
          <path d="M4 3v7a2 2 0 0 0 2 2h2M4 6h3M9 6h3M10 12h2"></path>
        </svg>
        <svg v-else-if="state === 'cancelled'" viewBox="0 0 16 16">
          <path d="M4 8h8"></path>
        </svg>
        <span v-else></span>
      </span>
      <strong>{{ title }}</strong>
      <span v-if="preview" class="assistant-process-preview" :title="preview">{{ preview }}</span>
      <svg class="assistant-process-chevron" viewBox="0 0 10 10" aria-hidden="true">
        <path d="M2 3.5 5 6.5 8 3.5"></path>
      </svg>
    </button>

    <div v-if="open" class="assistant-process-details">
      <template v-for="entry in entries" :key="entry.key">
        <ThinkingDisclosure
          v-if="entry.kind === 'thinkingGroup'"
          :active="entry.active"
          :thoughts="entry.thoughts"
        />
        <ToolActivityGroup
          v-else
          :items="entry.items"
          @toggle="emit('toggle', $event)"
        />
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { AssistantProcessViewEntry, ToolActivityItem } from "../app/tool-activity";
import ThinkingDisclosure from "./ThinkingDisclosure.vue";
import ToolActivityGroup from "./ToolActivityGroup.vue";

const props = defineProps<{
  active: boolean;
  entries: AssistantProcessViewEntry[];
}>();
const emit = defineEmits<{ toggle: [id: string] }>();
const userOpen = ref<boolean | null>(null);

const toolItems = computed<ToolActivityItem[]>(() => props.entries.flatMap((entry) => entry.kind === "toolGroup" ? entry.items : []));
const hasLiveItem = computed(() => props.active || toolItems.value.some((item) => item.state === "running" || item.state === "waiting"));
const hasToolEntry = computed(() => props.entries.some((entry) => entry.kind === "toolGroup"));
const latestEntry = computed(() => props.entries.at(-1));
const autoOpen = computed(() => latestEntry.value?.kind === "thinkingGroup" && latestEntry.value.active);
const open = computed(() => userOpen.value ?? autoOpen.value);
const latestTool = computed(() => {
  const entry = latestEntry.value;
  return entry?.kind === "toolGroup" ? entry.items.at(-1) : null;
});
const state = computed(() => hasLiveItem.value ? "running" : latestTool.value?.state === "cancelled" ? "cancelled" : "completed");
const title = computed(() => {
  if (state.value === "cancelled") return "处理已取消";
  if (hasLiveItem.value) return "处理中";
  return hasToolEntry.value ? "思考与执行" : "思考过程";
});
const preview = computed(() => hasLiveItem.value ? latestTool.value?.preview || latestTool.value?.status || "" : "");

function toggleOpen() {
  userOpen.value = !open.value;
}

watch(() => latestEntry.value?.key, () => {
  userOpen.value = null;
});
</script>
