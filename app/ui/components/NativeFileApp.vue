<template>
  <section class="native-file-app" :class="{ 'has-preview': Boolean(preview) }" aria-label="文件应用">
    <FileWorkspace :project-id="projectId" :project-path="projectPath" :refresh-key="localRefresh + refreshKey"
      :initial-path="navigation?.path" :initial-type="navigation?.type" :navigation-key="navigation?.revision" :default-show-hidden="config.showHiddenFiles === true"
      @close="emit('close')" @preview="requestPreview" @reference="emit('reference', $event)" @changed="filesChanged" @dirty="workspaceDirty = $event" />
    <FilePreviewPanel v-if="preview" :preview="preview" v-model:draft="draft" v-model:mode="mode" v-model:wrap="wrap"
      :editing="editing" :saving="saving" :source-url="sourceUrl" :download-url="downloadUrl" :active="active"
      @edit="editing = true; mode = 'source'" @cancel="cancelEdit" @save="save" @close="requestClosePreview" @image="openImage" />
    <p v-if="status" class="native-file-status" :class="{ error: failed }" role="status">{{ status }}</p>
    <div v-if="pending" class="file-operation-backdrop">
      <section class="file-operation-dialog" role="alertdialog" aria-label="文件有未保存的修改">
        <header><strong>文件有未保存的修改</strong></header>
        <p>返回编辑，或放弃修改后继续。</p>
        <footer><button type="button" @click="pending = null">返回编辑</button><button type="button" :disabled="saving" @click="discardAndContinue">放弃修改</button></footer>
      </section>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import type { AppWorkspaceTab } from "../../shared/apps";
import type { FilePreview, ProjectFile } from "../app/types";
import FileWorkspace from "./FileWorkspace.vue";
import FilePreviewPanel from "./FilePreviewPanel.vue";

const props = withDefaults(defineProps<{ projectId: string; projectPath: string; refreshKey?: number; navigation?: AppWorkspaceTab["navigation"]; active?: boolean; config?: Record<string, unknown> }>(), { refreshKey: 0, active: true, config: () => ({}) });
const emit = defineEmits<{ close: []; dirty: [value: boolean]; reference: [entry: ProjectFile]; changed: [reloaded: boolean]; image: [value: { src: string; downloadUrl: string; name: string; path: string; mimeType: string; size: number }] }>();
const preview = ref<FilePreview | null>(null);
const previewPath = ref("");
const draft = ref("");
const editing = ref(false);
const saving = ref(false);
const workspaceDirty = ref(false);
const mode = ref<"preview" | "source">("source");
const wrap = ref(props.config.previewWrap !== false);
watch(() => props.config.previewWrap, value => { wrap.value = value !== false; });
const localRefresh = ref(0);
const status = ref("");
const failed = ref(false);
const pending = ref<{ entry?: ProjectFile } | null>(null);
const controller = new AbortController();
let requestRevision = 0;
let alive = true;
const dirty = computed(() => saving.value || (editing.value && draft.value !== (preview.value?.content ?? "")));
watch(() => dirty.value || workspaceDirty.value, value => emit("dirty", value), { immediate: true, flush: "sync" });
const downloadUrl = computed(() => `/api/file-download?${new URLSearchParams({ projectId: props.projectId, path: previewPath.value })}`);
const sourceUrl = computed(() => preview.value?.contentBase64 ? `data:${preview.value.mime};base64,${preview.value.contentBase64}` : downloadUrl.value + "&inline=1");

function requestPreview(entry: ProjectFile) {
  if (dirty.value || saving.value) { pending.value = { entry }; return; }
  void loadPreview(entry);
}
async function loadPreview(entry: ProjectFile) {
  const revision = ++requestRevision;
  const projectId = props.projectId;
  try {
    const response = await fetch(`/api/file-preview?${new URLSearchParams({ projectId, path: entry.path })}`, { signal: controller.signal });
    const result = await response.json() as FilePreview & { error?: string };
    if (!alive || revision !== requestRevision || projectId !== props.projectId) return;
    if (!response.ok || result.error) throw new Error(result.error ?? `HTTP ${response.status}`);
    preview.value = result; previewPath.value = entry.path; draft.value = result.content ?? "";
    editing.value = false; wrap.value = props.config.previewWrap !== false;
    mode.value = result.language === "markdown" || result.kind === "docx" ? "preview" : "source";
    status.value = ""; failed.value = false;
  } catch (caught) {
    if (!alive || revision !== requestRevision) return;
    failed.value = true; status.value = `预览失败：${caught instanceof Error ? caught.message : String(caught)}`;
  }
}
function requestClosePreview() {
  if (dirty.value || saving.value) { pending.value = {}; return; }
  closePreview();
}
function closePreview() { requestRevision++; preview.value = null; editing.value = false; draft.value = ""; status.value = ""; }
function cancelEdit() { if (saving.value) return; draft.value = preview.value?.content ?? ""; editing.value = false; }
function discardAndContinue() {
  if (saving.value) return;
  const next = pending.value; pending.value = null; cancelEdit();
  if (next?.entry) void loadPreview(next.entry); else closePreview();
}
async function save() {
  if (!preview.value || saving.value) return;
  const target = preview.value, path = previewPath.value, content = draft.value, projectId = props.projectId;
  saving.value = true; status.value = "";
  try {
    const response = await fetch("/api/file-text", { method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId, path, content }), signal: controller.signal });
    const result = await response.json() as { preview?: FilePreview; reloaded?: boolean; error?: string };
    if (!alive || props.projectId !== projectId) return;
    if (!response.ok || !result.preview || result.error) throw new Error(result.error ?? `HTTP ${response.status}`);
    if (preview.value === target) {
      preview.value = result.preview;
      // Preserve edits made while the request was in flight.
      if (draft.value === content) { draft.value = result.preview.content ?? ""; editing.value = false; }
    }
    filesChanged(Boolean(result.reloaded)); failed.value = false; status.value = `已保存 ${result.preview.name}。`;
  } catch (caught) {
    if (alive) { failed.value = true; status.value = `保存失败：${caught instanceof Error ? caught.message : String(caught)}`; }
  } finally { if (alive) saving.value = false; }
}
function filesChanged(reloaded = false) { localRefresh.value++; emit("changed", reloaded); }
function openImage() {
  if (!preview.value) return;
  emit("image", { src: sourceUrl.value, downloadUrl: downloadUrl.value, name: preview.value.name, path: previewPath.value, mimeType: preview.value.mime, size: preview.value.size });
}
watch(() => props.navigation?.revision, () => {
  const entry = props.navigation;
  if (entry?.type === "file") requestPreview({ path: entry.path, type: entry.type, name: entry.path.split(/[\\/]/).pop() ?? entry.path, depth: 0, canDelete: false });
}, { immediate: true });
onBeforeUnmount(() => { alive = false; controller.abort(); });
</script>
