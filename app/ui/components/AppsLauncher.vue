<template>
  <section class="apps-section" aria-label="常用应用">
    <div class="apps-section-head">
      <button type="button" class="apps-section-toggle" :aria-expanded="expanded" @click="emit('toggle-expanded')">
        <svg class="apps-section-chevron" :class="{ collapsed: !expanded }" viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4" /></svg>
        <span>常用应用</span><span class="apps-count">{{ apps.length }}</span>
      </button>
      <div class="apps-section-actions">
        <button type="button" class="apps-view-button" :class="{ active: sorting }" aria-label="调整应用排序" title="调整应用排序" :aria-pressed="sorting" @click="sorting = !sorting; emit('expand')">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 4v16m-3-3 3 3 3-3M16 20V4m-3 3 3-3 3 3" /></svg>
        </button>
        <button type="button" class="apps-view-button" :aria-label="view === 'list' ? '切换为图标视图' : '切换为列表视图'" :title="view === 'list' ? '切换为图标视图' : '切换为列表视图'" @click="emit('toggle-view')">
          <svg v-if="view === 'list'" viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><rect x="14" y="14" width="6" height="6" rx="1"/></svg>
          <svg v-else viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4" cy="6" r="1"/><circle cx="4" cy="12" r="1"/><circle cx="4" cy="18" r="1"/></svg>
        </button>
        <button type="button" class="apps-all-button" :class="{ active: all }" :aria-pressed="all" @click="emit('toggle-all')">{{ all ? '常用' : '全部' }}</button>
      </div>
    </div>
    <p v-if="expanded && sorting && apps.length" class="apps-sort-hint">拖动或点击箭头排序，顺序自动保存</p>
    <div v-if="expanded" class="apps-list" :class="['apps-view-' + view, { sorting, 'apps-show-all': all }]" :aria-label="view === 'list' ? '应用列表' : '应用图标'">
      <div v-for="(app, index) in apps" :key="app.key" class="app-list-row" :class="{ active: activeKey === app.key, dragging: draggedKey === app.key, 'drop-target': dropKey === app.key }"
        :draggable="sorting" @dragstart="startDrag($event, app.key)" @dragend="endDrag" @dragover="dragOver($event, app.key)" @drop="drop($event, app.key)">
        <button type="button" class="app-list-item" :class="{ opening: openingKey === app.key }" :title="app.label" :aria-label="openingKey === app.key ? '正在打开 ' + app.label : '打开 ' + app.label" :aria-current="activeKey === app.key ? 'page' : undefined" :aria-busy="openingKey === app.key" @click="emit('open', app)"
          @keydown.alt.up.prevent="move(index, -1)" @keydown.alt.down.prevent="move(index, 1)">
          <AppIcon :icon="app.icon" /><span class="app-list-copy"><span class="app-list-label">{{ app.label }}</span><span class="app-list-caption">{{ app.packageName === app.label ? app.packageId : app.packageName }}</span></span>
        </button>
        <div v-if="sorting" class="app-sort-actions">
          <button type="button" :aria-label="'上移 ' + app.label" title="上移" :disabled="index === 0" @click="move(index, -1)"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 10 4-4 4 4" /></svg></button>
          <button type="button" :aria-label="'下移 ' + app.label" title="下移" :disabled="index === apps.length - 1" @click="move(index, 1)"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4" /></svg></button>
        </div>
        <button v-else type="button" class="app-list-state" :class="{ pinned: pinnedKeys.has(app.key) }" :aria-label="(pinnedKeys.has(app.key) ? '取消固定 ' : '固定 ') + app.label" :aria-pressed="pinnedKeys.has(app.key)" :title="pinnedKeys.has(app.key) ? '取消固定' : '固定到常用'" @click="emit('toggle-pin', app)"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 3 6 0-1 6 4 4H6l4-4-1-6Zm3 10v8"/></svg></button>
      </div>
      <div v-if="!apps.length" class="apps-empty"><AppIcon/><strong>{{ all ? '暂无可用应用' : '还没有常用应用' }}</strong><span>{{ all ? '在扩展中添加或启用应用' : '点击「全部」选择要固定的应用' }}</span></div>
      <span v-if="error" class="apps-error" role="status">{{ catalogError ? '应用列表暂时无法更新' : preferencesError ? '常用应用设置暂时无法同步' : '应用未能打开' }} <button type="button" @click="emit('details')">查看详情</button></span>
    </div>
  </section>
</template>

<script setup lang="ts">
import { ref } from "vue";
import AppIcon from "./AppIcon.vue";
import type { AppDefinition } from "../app/types";
const props = defineProps<{ apps: AppDefinition[]; pinnedKeys: Set<string>; activeKey: string; openingKey?: string; view: "list" | "icons"; expanded: boolean; all: boolean; error: string; catalogError?: boolean; preferencesError?: boolean }>();
const emit = defineEmits<{
  open: [app: AppDefinition]; 'toggle-pin': [app: AppDefinition]; reorder: [key: string, targetKey: string];
  'toggle-expanded': []; expand: []; 'toggle-view': []; 'toggle-all': []; details: [];
}>();
const sorting = ref(false), draggedKey = ref(""), dropKey = ref("");
function move(index: number, direction: number) {
  const source = props.apps[index], target = props.apps[index + direction];
  if (source && target) emit('reorder', source.key, target.key);
}
function startDrag(event: DragEvent, key: string) {
  if (!sorting.value || !event.dataTransfer) { event.preventDefault(); return; }
  draggedKey.value = key;
  event.dataTransfer.effectAllowed = "move";
  event.dataTransfer.setData("text/plain", key);
}
function dragOver(event: DragEvent, key: string) {
  if (!draggedKey.value || draggedKey.value === key) return;
  event.preventDefault(); dropKey.value = key;
  if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
}
function endDrag() { draggedKey.value = ""; dropKey.value = ""; }
function drop(event: DragEvent, key: string) {
  if (!draggedKey.value) return;
  event.preventDefault(); emit('reorder', draggedKey.value, key); endDrag();
}
</script>
