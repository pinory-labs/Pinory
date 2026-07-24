<template>
  <div class="assistant-process" :class="{ active: state === 'running', expanded: open }" :data-state="state">
    <button class="assistant-process-row" type="button" :aria-expanded="open" @click="open = !open">
      <span class="assistant-process-state" aria-hidden="true">
        <svg v-if="state === 'failed'" viewBox="0 0 16 16">
          <path d="m4.5 4.5 7 7m0-7-7 7"></path>
        </svg>
        <svg v-else-if="state === 'cancelled'" viewBox="0 0 16 16">
          <path d="M4 8h8"></path>
        </svg>
        <span v-else-if="state === 'running'"></span>
        <svg v-else viewBox="0 0 16 16">
          <path d="m3.5 8 3 3 6-6"></path>
        </svg>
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
          @dismiss="emit('dismiss', $event)"
          @toggle="emit('toggle', $event)"
        />
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from "vue";
import type { AssistantProcessViewEntry, ToolActivityItem } from "../app/tool-activity";
import ThinkingDisclosure from "./ThinkingDisclosure.vue";
import ToolActivityGroup from "./ToolActivityGroup.vue";

const props = defineProps<{
  active: boolean;
  entries: AssistantProcessViewEntry[];
}>();
const emit = defineEmits<{ dismiss: [id: string]; toggle: [id: string] }>();
const open = ref(false);

const toolItems = computed<ToolActivityItem[]>(() => props.entries.flatMap((entry) => entry.kind === "toolGroup" ? entry.items : []));
const failedItem = computed(() => toolItems.value.find((item) => item.state === "failed" || item.state === "timedOut"));
const cancelledItem = computed(() => toolItems.value.find((item) => item.state === "cancelled"));
const hasLiveItem = computed(() => props.active || toolItems.value.some((item) => item.state === "running" || item.state === "waiting"));
const state = computed(() => failedItem.value ? "failed" : cancelledItem.value ? "cancelled" : hasLiveItem.value ? "running" : "completed");
const latestEntry = computed(() => props.entries.at(-1));
const latestTool = computed(() => {
  const entry = latestEntry.value;
  return entry?.kind === "toolGroup" ? entry.items.at(-1) : null;
});
const title = computed(() => {
  if (failedItem.value) return "执行过程有失败";
  if (cancelledItem.value) return "执行已取消";
  if (!hasLiveItem.value) return "执行过程";
  return latestEntry.value?.kind === "thinkingGroup" ? "思考中" : latestTool.value?.title || "执行中";
});
const preview = computed(() => hasLiveItem.value ? latestTool.value?.preview || latestTool.value?.status || "" : "");
</script>
