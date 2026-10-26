<template>
  <section class="prompt-settings" aria-label="Agent 基础设置">
    <div class="prompt-heading">
      <strong>Agent 规则</strong>
      <label><span class="sr-only">规则适用范围</span><select v-model="state.scope" aria-label="规则适用范围" :disabled="busy">
        <option value="project">当前项目</option><option value="global">全局</option>
      </select></label>
    </div>
    <p v-if="state.loading" class="prompt-note" role="status">正在读取规则…</p>
    <div v-else-if="state.error" class="prompt-error" role="alert">{{ state.error }} <button type="button" :disabled="busy" @click="$emit('reload')">重试</button></div>
    <template v-else-if="state.files.length">
      <div class="prompt-menu">
        <div v-for="kind in promptKinds" :key="kind" class="prompt-item">
          <button :id="`${sectionId}-${kind}-toggle`" type="button" class="prompt-row" :aria-label="promptLabels[kind]" :aria-expanded="state.expanded === kind" :aria-controls="`${sectionId}-${kind}-panel`" @click="toggle(kind)">
            <span>{{ promptLabels[kind] }}</span><span class="prompt-row-meta">{{ fileStatus(kind) }}<svg viewBox="0 0 20 20" aria-hidden="true"><path d="m8 5 5 5-5 5" /></svg></span>
          </button>
          <div v-if="state.expanded === kind && activeFile" :id="`${sectionId}-${kind}-panel`" class="prompt-panel" role="region" :aria-labelledby="`${sectionId}-${kind}-toggle`">
            <textarea :key="`${state.scope}-${kind}`" v-model="editorContent" :aria-label="promptLabels[kind]" :disabled="busy" rows="9" :placeholder="placeholders[kind]" spellcheck="false" />
            <p class="prompt-note">{{ state.scope === 'project' ? '修改后保存到当前项目；清空使用全局规则，全局也留空时使用系统默认。' : '修改后保存到全局；清空使用系统默认。' }}</p>
            <p class="prompt-file-info">文件位置：<code>{{ activeFile.path }}</code></p>
          </div>
        </div>
      </div>
      <p v-if="state.feedback && !dirty" class="prompt-feedback" role="status">{{ state.feedback }}</p>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, useId } from "vue";
import { promptKinds, promptLabels, type PromptKind } from "../../shared/prompt-settings";
import { editPromptDraft, inheritedPromptFile, promptEditorContent, promptDraftChanged, type usePromptSettings } from "../app/prompt-settings";
const props = defineProps<{ state: ReturnType<typeof usePromptSettings>["state"]; dirty: boolean; busy: boolean }>();
defineEmits<{ reload: [] }>();
const sectionId = useId();
const placeholders: Record<PromptKind, string> = {
  agents: "例如：你是电商运营助手。请称呼我为……",
  system: "填写完整的基础系统规则",
  append: "填写额外的系统要求"
};
const activeFile = computed(() => props.state.files.find(file => file.scope === props.state.scope && file.kind === props.state.expanded));
const editorContent = computed({
  get: () => activeFile.value ? promptEditorContent(props.state.files, activeFile.value) : "",
  set: content => { if (activeFile.value) editPromptDraft(props.state.files, activeFile.value, content); }
});
function fileStatus(kind: PromptKind) {
  const file = props.state.files.find(file => file.scope === props.state.scope && file.kind === kind);
  if (!file) return "";
  if (promptDraftChanged(file)) return file.content.trim() ? "未保存" : "保存后继承";
  if (file.content.trim()) return props.state.scope === "project" ? "当前项目" : "全局";
  const inherited = inheritedPromptFile(props.state.files, file);
  return inherited?.scope === "global" ? "继承全局" : inherited ? "继承系统默认" : "未设置";
}
function toggle(section: PromptKind) {
  props.state.expanded = props.state.expanded === section ? null : section;
}
</script>

<style scoped>
.prompt-settings { display: grid; gap: 16px; min-width: 0; }
.prompt-heading { display: flex; align-items: center; justify-content: space-between; gap: 16px; min-height: 32px; }
.prompt-heading > strong { color: var(--ui-text); font-size: 14px; font-weight: 600; }
select { max-width: 100%; height: 32px; padding: 0 9px; border: 1px solid var(--ui-border); border-radius: 6px; background: var(--ui-surface); color: var(--ui-text); font: inherit; font-size: 12px; }
.prompt-note { margin: 0; color: var(--ui-text-muted); font-size: 12px; line-height: 1.6; }
.prompt-menu { min-width: 0; }
.prompt-item { border-bottom: 1px solid var(--ui-border); }
.prompt-row { display: flex; align-items: center; justify-content: space-between; gap: 14px; width: 100%; min-height: 50px; margin: 0; padding: 12px 0; border: 0; border-radius: 0; background: transparent; color: var(--ui-text); font: inherit; font-size: 13px; text-align: left; cursor: pointer; }
.prompt-row:hover { color: var(--ui-accent-text); }
.prompt-row svg { width: 16px; height: 16px; flex: 0 0 auto; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }
.prompt-row-meta { color: var(--ui-text-muted); }
.prompt-row-meta { display: flex; align-items: center; gap: 8px; font-size: 12px; }
.prompt-row[aria-expanded="true"] svg { transform: rotate(90deg); }
.prompt-panel { display: grid; gap: 12px; padding: 0 0 16px; min-width: 0; }
textarea { box-sizing: border-box; width: 100%; height: 240px; min-height: 150px; resize: vertical; padding: 12px; border: 1px solid var(--ui-border); border-radius: 7px; color: var(--ui-text); background: var(--ui-surface); font: inherit; font-size: 13px; line-height: 1.7; }
textarea:focus-visible, select:focus-visible, .prompt-row:focus-visible { outline: 2px solid var(--ui-accent); outline-offset: 1px; }
.prompt-file-info { min-width: 0; margin: 0; color: var(--ui-text-muted); overflow-wrap: anywhere; font-size: 11px; line-height: 1.6; }
.prompt-file-info > code { font: inherit; user-select: text; }
.prompt-error { color: var(--ui-danger); font-size: 12px; }
.prompt-feedback { margin: 0; color: var(--ui-accent-text); font-size: 12px; line-height: 1.6; }
@media (max-width: 600px) { .prompt-settings { gap: 14px; } textarea { height: 210px; font-size: 16px; } .prompt-row { min-height: 52px; } }
</style>
