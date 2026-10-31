<template>
  <section class="native-file-app" :class="{ 'has-preview': Boolean(preview), 'drag-active': dragDepth > 0 }" aria-label="文件应用"
    @dragenter="handleDragEnter" @dragover="handleDragOver" @dragleave="handleDragLeave" @drop="void handleDrop($event)">
    <FileWorkspace ref="workspace" :project-id="projectId" :project-path="projectPath" :refresh-key="localRefresh + refreshKey"
      :initial-path="navigation?.path" :initial-type="navigation?.type" :navigation-key="navigation?.revision" :default-show-hidden="config.showHiddenFiles === true"
      @close="emit('close')" @preview="requestPreview($event)" @open="void requestOpen($event)" @reference="emit('reference', $event)" @changed="filesChanged" @dirty="workspaceDirty = $event" @upload-status="setUploadStatus" />
    <FilePreviewPanel v-if="preview" :preview="preview" :project-path="projectPath" :location="previewLocation" v-model:draft="draft" v-model:mode="mode" v-model:wrap="wrap"
      :editing="editing" :saving="saving" :sharing="sharing" :source-url="sourceUrl" :download-url="downloadUrl" :active="active"
      @edit="editing = true; mode = 'source'" @cancel="cancelEdit" @save="save" @save-as="void saveAs()" @share-original="void filesClient().manageSharedFiles(preview!.path).then(()=>workspace?.refresh()).catch(e=>{failed=true;status=String(e)})" @open-with="void requestOpen({ path: previewPath, type: 'file', name: preview!.name, depth: 0, canDelete: false }, true)" @close="requestClosePreview" @image="openImage" @share="void shareCurrentFile()" @link="void openPreviewLink($event)" />
    <div v-if="preview" class="files-ai-actions">
      <button type="button" :disabled="aiPending" @click="askAnalysis">分析此文件</button>
      <button v-if="preview.kind === 'text'" type="button" :disabled="aiPending" @click="polish">{{ aiPending ? '正在润色…' : '润色' }}</button>
      <button v-if="aiPending" type="button" @click="polishController?.abort()">取消生成</button>
      <button v-if="candidate" type="button" :disabled="saving || aiPending" @click="applyCandidate">应用候选</button>
      <button v-if="candidate" type="button" @click="candidate = null">放弃候选</button>
    </div>
    <pre v-if="candidate" class="files-ai-candidate">{{ candidate.text }}</pre>
    <div v-if="dragDepth > 0" class="files-upload-target" aria-hidden="true">
      <strong>{{ workspace?.canUpload ? '松开以上传文件' : '当前目录暂不可上传' }}</strong>
      <span>{{ workspace?.currentPath || projectPath }}</span>
    </div>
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
import { computed, onBeforeUnmount, ref, watch, nextTick } from "vue";
import { fileUrl, filesClient, type FilesClient } from "./client";
type AppNavigation = { path: string; type: "file" | "folder"; revision: number; fragment?: string; line?: number };
import type { FilePreview, ProjectFile } from "./types";
import FileWorkspace from "./FileWorkspace.vue";
import FilePreviewPanel from "./FilePreviewPanel.vue";
import { resolveFileLink } from "../../../extension-runtime/file-links";
import {mergeText} from "../../../extension-runtime/text-merge";

const props = withDefaults(defineProps<{ projectId: string; projectPath: string; refreshKey?: number; navigation?: AppNavigation; active?: boolean; config?: Record<string, unknown> }>(), { refreshKey: 0, active: true, config: () => ({}) });
const emit = defineEmits<{ close: []; dirty: [value: boolean]; reference: [entry: ProjectFile]; changed: [reloaded: boolean]; image: [value: { src: string; downloadUrl: string; name: string; path: string; mimeType: string; size: number }] }>();
const preview = ref<FilePreview | null>(null);
type PreviewTarget = ProjectFile & { fragment?: string; line?: number };
const previewLocation = ref<{ fragment?: string; line?: number }>({});
const workspace = ref<InstanceType<typeof FileWorkspace> | null>(null);
const previewPath = ref("");
const draft = ref("");
const editing = ref(false);
const saving = ref(false);
const sharing = ref(false);
const workspaceDirty = ref(false);
const mode = ref<"preview" | "source">("source");
const wrap = ref(props.config.previewWrap !== false);
watch(() => props.config.previewWrap, value => { wrap.value = value !== false; });
const localRefresh = ref(0);
const status = ref("");
const failed = ref(false);
const dragDepth = ref(0);
function hasFiles(event: DragEvent) { return Array.from(event.dataTransfer?.types ?? []).includes("Files"); }
function handleDragEnter(event: DragEvent) {
  if (!hasFiles(event)) return;
  event.preventDefault();
  dragDepth.value++;
}
function handleDragOver(event: DragEvent) {
  if (!hasFiles(event)) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = workspace.value?.canUpload ? "copy" : "none";
}
function handleDragLeave(event: DragEvent) {
  if (!hasFiles(event)) return;
  dragDepth.value = Math.max(0, dragDepth.value - 1);
}
async function handleDrop(event: DragEvent) {
  dragDepth.value = 0;
  if (!hasFiles(event)) return;
  event.preventDefault();
  // Read synchronously: the browser clears the drag data after dispatch.
  const files = Array.from(event.dataTransfer?.files ?? []);
  await workspace.value?.uploadFiles(files);
}
function setUploadStatus(message: string, error: boolean) { status.value = message; failed.value = error; }
let versionTimer:ReturnType<typeof setTimeout>|undefined;
async function checkVersion(){try{if(alive&&props.active&&!document.hidden&&preview.value&&!saving.value){const path=previewPath.value;const response=await fetch(fileUrl('revision',{path}),{signal:controller.signal}),result=await response.json();if(!alive||previewPath.value!==path||!preview.value)return;if(!response.ok){preview.value.canWrite=false;status.value=`原件暂不可访问：${result.error??response.status}。已有草稿已保留。`;failed.value=true;return;}preview.value.canWrite=result.canWrite!==false;if(result.revision!==preview.value.revision){if(dirty.value){if(!previewRefreshPending){previewRefreshPending=true;if(!failed.value)status.value="原件已更新；你的修改已保留，保存时会检查并尝试合并。";}}else await refreshPreview();}}}catch{/* Retry on the next visible interval; never discard a draft. */}finally{if(alive)versionTimer=setTimeout(checkVersion,5000);}}
versionTimer=setTimeout(checkVersion,5000);
const agentRequestId = ref("");
const pending = ref<{ entry?: PreviewTarget; associated?: boolean } | null>(null);
const controller = new AbortController();
let previewController:AbortController|undefined;
let requestRevision = 0;
let alive = true;
let previewRefreshPending = false;
let receivingFile = false;
const dirty = computed(() => saving.value || (editing.value && draft.value !== (preview.value?.content ?? "")));
watch(() => dirty.value || workspaceDirty.value, value => emit("dirty", value), { immediate: true, flush: "sync" });
const downloadUrl = computed(() => fileUrl("download", { path: previewPath.value }));
const sourceUrl = computed(() => preview.value?.contentBase64 ? `data:${preview.value.mime};base64,${preview.value.contentBase64}` : downloadUrl.value + "&inline=1");

async function openPreviewLink(href: string) {
  const link = resolveFileLink(href, props.projectPath, preview.value?.path);
  if (link.kind === "invalid") { status.value = link.message; failed.value = true; return; }
  if (link.kind === "external") {
    try { await filesClient().openLink(link.url); } catch (error) { failed.value = true; status.value = String(error); }
  } else if (link.kind === "file") await requestOpen({ path: link.path, name: link.path.split("/").pop()!, type: "file", depth: 0, canDelete: false, fragment: link.fragment, line: link.line });
}

let openingPath = "";
async function requestOpen(entry: PreviewTarget, chooseApp = false) {
  if (dirty.value || saving.value) { pending.value = { entry, associated: true }; return; }
  if (openingPath === entry.path) return;
  openingPath = entry.path;
  try { await filesClient().openDocument(entry.path, { fragment: entry.fragment, line: entry.line, chooseApp }); }
  catch (error) { failed.value = true; status.value = String(error); }
  finally { if (openingPath === entry.path) openingPath = ""; }
}
function requestPreview(entry: PreviewTarget) {
  if (dirty.value || saving.value) { pending.value = { entry }; return; }
  void loadPreview(entry);
}
async function loadPreview(entry: PreviewTarget, preserveStatus = false) {
  previewController?.abort();previewController=new AbortController();
  const revision = ++requestRevision;
  const projectId = props.projectId;
  try {
    const response = await fetch(fileUrl("preview", { path: entry.path }), { signal: AbortSignal.any([controller.signal,previewController.signal]) });
    const result = await response.json() as FilePreview & { error?: string };
    if (!alive || revision !== requestRevision || projectId !== props.projectId) return;
    if (!response.ok || result.error) throw new Error(result.error ?? `HTTP ${response.status}`);
    // A resource update may race with typing. Never replace a draft created
    // after the read began; its original revision remains the save boundary.
    if (dirty.value) { previewRefreshPending = true; return; }
    preview.value = result; previewPath.value = entry.path; draft.value = result.content ?? "";
    editing.value = false; wrap.value = props.config.previewWrap !== false;
    mode.value = !entry.line && (result.language === "markdown" || result.kind === "docx") ? "preview" : "source";
    previewLocation.value = { fragment: entry.fragment, line: entry.line };
    if (!preserveStatus) { status.value = ""; failed.value = false; }
  } catch (caught) {
    if (!alive || revision !== requestRevision) return;
    failed.value = true; status.value = `预览失败：${caught instanceof Error ? caught.message : String(caught)}`;
  }
}
function requestClosePreview() {
  if (dirty.value || saving.value) { pending.value = {}; return; }
  closePreview();
}
function closePreview() { requestRevision++;previewController?.abort(); preview.value = null; editing.value = false; draft.value = ""; status.value = ""; }
function cancelEdit() { if (saving.value) return; draft.value = preview.value?.content ?? ""; editing.value = false; }
function discardAndContinue() {
  if (saving.value) return;
  const next = pending.value; pending.value = null; cancelEdit();
  if (next?.entry) { if (next.associated) void requestOpen(next.entry); else void loadPreview(next.entry); } else closePreview();
}
async function save() {
  if (!preview.value || saving.value) return;
  const target = preview.value, path = previewPath.value, content = draft.value, projectId = props.projectId;
  saving.value = true; status.value = "";
  try {
    let response = await fetch(fileUrl("text"), { method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId, path, content, expectedRevision: target.revision }), signal: controller.signal });
    let result = await response.json() as { preview?: FilePreview; reloaded?: boolean; error?: string };
    let mergedContent=content;
    if(!response.ok&&result.error?.includes('已被修改')&&target.kind==='text'){
      const latestResponse=await fetch(fileUrl('preview',{path}),{signal:controller.signal}),latest=await latestResponse.json() as FilePreview;
      if(latestResponse.ok&&latest.kind==='text'&&!latest.truncated){const merged=mergeText(target.content??'',content,latest.content??'');if(merged!==undefined){mergedContent=merged;response=await fetch(fileUrl('text'),{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({projectId,path,content:merged,expectedRevision:latest.revision}),signal:controller.signal});result=await response.json();}}
    }
    if (!alive || props.projectId !== projectId) return;
    if (!response.ok || !result.preview || result.error) throw new Error(result.error ?? `HTTP ${response.status}`);
    if (preview.value === target) {
      preview.value = result.preview;
      // Preserve edits made while the request was in flight.
      if (draft.value === content) { draft.value = result.preview.content ?? mergedContent; editing.value = false; }
    }
    filesChanged(Boolean(result.reloaded)); failed.value = false; status.value = `已保存 ${result.preview.name}。`;
  } catch (caught) {
    if (alive) { failed.value = true; status.value = `保存失败：${caught instanceof Error ? caught.message : String(caught)}`; }
  } finally { if (alive) saving.value = false; }
}
async function saveAs() {
  const target = preview.value;
  if (!target || target.kind !== "text" || target.truncated || saving.value) return;
  const content = draft.value, bytes = new TextEncoder().encode(content);
  saving.value = true;
  try {
    let binary = ""; for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    const result = await filesClient().saveFileAs({ name: target.name, size: bytes.length, mimeType: target.mime, contentBase64: btoa(binary) });
    if (result.status !== "saved" || !alive) return;
    const response = await fetch(fileUrl("preview", { path: result.path }), { signal: controller.signal });
    const updated = await response.json();
    if (!response.ok) throw new Error("文件已另存到 " + result.path + "，但读取新版本失败");
    preview.value = updated; previewPath.value = result.path;
    if (draft.value === content) { draft.value = updated.content ?? ""; editing.value = false; }
    filesChanged(); failed.value = false; status.value = "已另存为 " + result.path;
  } catch (error) { failed.value = true; status.value = String(error); }
  finally { saving.value = false; }
}
function filesChanged(reloaded = false) { localRefresh.value++; emit("changed", reloaded); }
function openImage() {
  if (!preview.value) return;
  emit("image", { src: sourceUrl.value, downloadUrl: downloadUrl.value, name: preview.value.name, path: previewPath.value, mimeType: preview.value.mime, size: preview.value.size });
}
async function shareCurrentFile() {
  const file = preview.value;
  if (!file || saving.value || dirty.value || sharing.value) return;
  sharing.value = true;
  status.value = "";
  try {
    await filesClient().shareFile({ origin: "project", path: previewPath.value, name: file.name, mimeType: file.mime, size: file.size });
    failed.value = false;
  } catch (caught) {
    status.value = `分享文件失败：${caught instanceof Error ? caught.message : String(caught)}`; failed.value = true;
  } finally { sharing.value = false; }
}
async function receiveFile(file: File) {
  if (dirty.value || workspaceDirty.value || saving.value || aiPending.value) throw new Error("文件应用有未完成的编辑，请保存后重试");
  receivingFile = true;
  // Resource notifications from the upload must not restore the previous file
  // over the incoming file's preview. Invalidate reads already in flight too.
  requestRevision++;
  try {
    const response = await fetch(fileUrl("upload", { name: file.name, mimeType: file.type || "application/octet-stream" }), {
      method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: file, signal: controller.signal
    });
    const result = await response.json();
    if (!response.ok || result.error) throw new Error(result.error || "接收文件失败");
    failed.value = false;
    // A user may start editing while upload is in flight. Save the incoming copy
    // without navigating away from that work.
    if (!dirty.value && !workspaceDirty.value && !saving.value && !aiPending.value) {
      await loadPreview({ path: result.relativePath, name: result.name, type: "file", depth: 0, canDelete: true });
    }
    filesChanged();
    if (!failed.value) status.value = `已接收并保存到 ${result.relativePath}`;
  } finally {
    receivingFile = false;
    if (previewRefreshPending) void refreshPreview();
  }
}
watch(() => props.navigation?.revision, () => {
  const entry = props.navigation;
  if (entry?.type === "file") requestPreview({ path: entry.path, type: entry.type, name: entry.path.split(/[\\/]/).pop() ?? entry.path, depth: 0, canDelete: false, fragment: entry.fragment, line: entry.line });
}, { immediate: true });
async function refreshPreview() {
  if (receivingFile) { previewRefreshPending = true; return; }
  if (!preview.value || dirty.value) return;
  previewRefreshPending = false;
  // Background file refreshes must not erase a running operation or its result.
  await loadPreview({ path: previewPath.value, type: "file", name: preview.value.name, depth: 0, canDelete: false }, true);
}
watch(() => props.refreshKey, () => { previewRefreshPending = true; void refreshPreview(); });
watch(dirty, value => { if (!value && previewRefreshPending) void refreshPreview(); });
const aiPending = ref(false), candidate = ref<{ text: string; sourceRevision: string; path: string; sourceDraft: string } | null>(null);
let polishController: AbortController | undefined;
function readContext() { return { path: previewPath.value, draft: draft.value, revision: preview.value?.revision, dirty: dirty.value }; }
watch([draft, previewPath], () => { void filesClient().updateContext(readContext()); });
async function askAnalysis() {
  let origin: Awaited<ReturnType<FilesClient["captureAgent"]>> | undefined;
  try {
    origin = await filesClient().captureAgent(readContext());
    const result = await origin.reply("分析当前选中的文件，结合引用的草稿与文件内容说明。");
    agentRequestId.value = String(result._meta?.["pinory/requestId"] ?? ""); status.value = "正在分析当前文件…"; failed.value = false;
    workChanged(await filesClient().readWork(agentRequestId.value) as Record<string, unknown>);
  }
  catch (error) { status.value = String(error); failed.value = true; }
  finally { await origin?.release().catch(() => {}); }
}
async function polish() {
  if (!preview.value?.revision || aiPending.value) return;
  aiPending.value = true; const sourceDraft = draft.value, sourceRevision = preview.value.revision, path = previewPath.value;
  polishController = new AbortController();
  candidate.value = { text: "", sourceRevision, path, sourceDraft };
  try { candidate.value = { ...await filesClient().call<{ text: string }>("files.polish", { text: sourceDraft }, { signal: AbortSignal.any([polishController.signal, controller.signal]), onprogress: value => { if (candidate.value && value.message) candidate.value.text = value.message; } }), sourceRevision, path, sourceDraft }; status.value = "候选已生成，可以检查后应用。"; failed.value = false; }
  catch (error) { candidate.value = null; status.value = polishController?.signal.aborted ? "生成已取消。" : String(error); failed.value = !polishController?.signal.aborted; }
  finally { aiPending.value = false; }
}
async function applyCandidate() {
  const proposal = candidate.value; if (!proposal || aiPending.value || proposal.path !== previewPath.value) return;
  if (proposal.sourceDraft !== draft.value) { status.value = "草稿已有修改，候选已保留，请重新生成或手动合并。"; failed.value = true; return; }
  saving.value = true;
  try { const saved = await filesClient().call<FilePreview>("files.write", { path: proposal.path, content: proposal.text, expectedRevision: proposal.sourceRevision }); preview.value = saved; draft.value = saved.content ?? ""; candidate.value = null; editing.value = false; filesChanged(); }
  catch (error) { status.value = String(error); failed.value = true; }
  finally { saving.value = false; }
}
async function navigate(args: Record<string, unknown>) {
  if (typeof args.path !== "string" || !["file", "folder"].includes(String(args.type))) throw new Error("Invalid navigation target");
  if (dirty.value || saving.value) throw new Error("当前文件有未保存内容，导航未应用");
  if (args.type === "file") { await loadPreview({ path: args.path, type: "file", name: args.path.split('/').pop() ?? args.path, depth: 0, canDelete: false, fragment: typeof args.fragment === "string" ? args.fragment : undefined, line: typeof args.line === "number" ? args.line : undefined }); if (previewPath.value !== args.path || failed.value) throw new Error(status.value || "File unavailable"); }
  else { if (!workspace.value) throw new Error("Directory view unavailable"); await workspace.value.navigate(args.path); closePreview(); }
  await nextTick(); return { status: "applied", ...readContext() };
}
function workChanged(work: Record<string, unknown>) {
  if (work.id !== agentRequestId.value) return;
  if (work.status === "completed") status.value = "分析已完成，可在会话中查看结果。";
  else if (work.status === "failed") { status.value = String(work.error ?? "分析失败"); failed.value = true; }
  else if (work.status === "cancelled") status.value = "分析已取消。";
}
async function refresh() { await Promise.all([workspace.value?.refresh(), refreshPreview()]); return { status: "applied", ...readContext() }; }
defineExpose({ navigate, readContext, workChanged, refresh, receiveFile });
onBeforeUnmount(() => { alive = false;clearTimeout(versionTimer); controller.abort(); });
</script>
