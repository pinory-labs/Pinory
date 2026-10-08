<template>
  <details class="task-conditions">
    <summary>执行条件</summary>
    <div class="task-conditions-fields">
      <p class="settings-note">条件不满足时跳过本次运行，稍后重试。留空表示不限制。</p>
      <label class="check-line">
        <input v-model="conditions.onlyWhenIdle" type="checkbox" />
        <span>仅在 Agent 空闲时执行</span>
      </label>
      <fieldset class="task-condition-days">
        <legend>允许执行的星期</legend>
        <label v-for="day in weekdays" :key="day.value" class="check-line">
          <input type="checkbox" :checked="conditions.daysOfWeek?.includes(day.value)" @change="toggleDay(day.value, $event)" />
          <span>{{ day.label }}</span>
        </label>
      </fieldset>
      <div class="task-condition-windows">
        <div class="settings-section-head">
          <strong>允许执行的时段</strong>
          <button type="button" @click="addWindow">添加时段</button>
        </div>
        <p class="settings-note">按本机时间执行，结束时间早于开始时间表示跨午夜。</p>
        <div v-for="(window, index) in conditions.timeWindows" :key="index" class="task-condition-window">
          <label class="field-line">开始<input v-model="window.start" type="time" /></label>
          <label class="field-line">结束<input v-model="window.end" type="time" /></label>
          <button type="button" :aria-label="`移除时段 ${index + 1}`" @click="removeWindow(index)">移除</button>
        </div>
      </div>
      <div class="settings-grid">
        <label v-for="field in listFields" :key="field.key" class="field-line">
          {{ field.label }}
          <textarea :value="conditions[field.key]?.join('\n') ?? ''" rows="3" :placeholder="field.placeholder" @change="setLines(field.key, $event)" />
        </label>
      </div>
      <label class="field-line">
        未满足条件时重试（秒）
        <input type="number" min="5" max="2592000" step="1" placeholder="默认 300 秒" :value="conditions.retryAfterMs === undefined ? '' : conditions.retryAfterMs / 1000" @input="setRetry($event)" />
      </label>
      <p class="settings-note">文件路径可用项目相对路径或绝对路径，每行一项；环境变量每行填一个名称。</p>
    </div>
  </details>
</template>

<script setup lang="ts">
import type { TaskConditions } from "./types";

const conditions = defineModel<TaskConditions>({ required: true });
const weekdays = [
  { value: 1, label: "周一" }, { value: 2, label: "周二" }, { value: 3, label: "周三" },
  { value: 4, label: "周四" }, { value: 5, label: "周五" }, { value: 6, label: "周六" }, { value: 0, label: "周日" }
];
type ListKey = "requireFiles" | "skipIfFilesExist" | "requireEnv" | "skipIfEnv";
const listFields: Array<{ key: ListKey; label: string; placeholder: string }> = [
  { key: "requireFiles", label: "这些文件都存在时执行", placeholder: "例如 README.md" },
  { key: "skipIfFilesExist", label: "这些文件任一存在时跳过", placeholder: "例如 .pi/paused" },
  { key: "requireEnv", label: "这些环境变量都存在时执行", placeholder: "每行一个变量名" },
  { key: "skipIfEnv", label: "这些环境变量任一存在时跳过", placeholder: "每行一个变量名" }
];
function toggleDay(day: number, event: Event) {
  const selected = new Set(conditions.value.daysOfWeek ?? []);
  if ((event.target as HTMLInputElement).checked) selected.add(day);
  else selected.delete(day);
  conditions.value = { ...conditions.value, daysOfWeek: [...selected] };
}
function addWindow() {
  conditions.value = { ...conditions.value, timeWindows: [...(conditions.value.timeWindows ?? []), { start: "09:00", end: "18:00" }] };
}
function removeWindow(index: number) {
  conditions.value = { ...conditions.value, timeWindows: conditions.value.timeWindows?.filter((_, i) => i !== index) };
}
function setLines(key: ListKey, event: Event) {
  conditions.value = { ...conditions.value, [key]: (event.target as HTMLTextAreaElement).value.split(/\r?\n/).map(line => line.trim()).filter(Boolean) };
}
function setRetry(event: Event) {
  const value = (event.target as HTMLInputElement).value;
  conditions.value = { ...conditions.value, retryAfterMs: value.trim() ? Number(value) * 1000 : undefined };
}
</script>

<style scoped>
.task-conditions { border: 1px solid var(--border); border-radius: 6px; }
summary { cursor: pointer; padding: 9px 12px; }
summary:focus-visible { outline: 2px solid #3b82f6; outline-offset: 2px; }
.task-conditions-fields { display: grid; gap: 14px; padding: 0 12px 12px; }
.task-condition-days { display: flex; flex-wrap: wrap; gap: 8px 12px; margin: 0; padding: 8px 0 0; border: 0; min-width: 0; }
.task-condition-windows { display: grid; gap: 8px; }
.task-condition-windows strong { font-size: inherit; font-weight: 500; }
.task-condition-window { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) auto; gap: 8px; align-items: end; }
@media (max-width: 480px) { .settings-grid { grid-template-columns: minmax(0, 1fr); } }
</style>
