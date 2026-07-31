<template>
  <section class="file-workspace" @dragover.prevent @drop.prevent="void handleDrop($event)">
    <header class="file-workspace-topbar">
      <button class="file-toolbar-button" type="button" title="返回聊天" aria-label="返回聊天" @click="emit('close')">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 18-6-6 6-6"></path></svg>
      </button>
      <strong>文件</strong>
      <nav class="file-breadcrumbs" aria-label="当前目录">
        <button type="button" @click="void openDirectory('')">{{ projectName }}</button>
        <template v-for="crumb in breadcrumbs" :key="crumb.path">
          <span>/</span><button type="button" @click="void openDirectory(crumb.path)">{{ crumb.name }}</button>
        </template>
      </nav>
    </header>

    <div class="file-workspace-toolbar">
      <button class="file-toolbar-button" type="button" title="新建文件" aria-label="新建文件" @click="openOperation('new-file')">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h8l4 4v14H6V3Z"></path><path d="M14 3v5h5M12 11v6M9 14h6"></path></svg>
      </button>
      <button class="file-toolbar-button" type="button" title="新建文件夹" aria-label="新建文件夹" @click="openOperation('new-folder')">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7.5A2.5 2.5 0 0 1 5.5 5h4l2 2h7A2.5 2.5 0 0 1 21 9.5v7A2.5 2.5 0 0 1 18.5 19h-13A2.5 2.5 0 0 1 3 16.5v-9Z"></path><path d="M12 10v6M9 13h6"></path></svg>
      </button>
      <button class="file-toolbar-button" type="button" title="上传到当前目录" aria-label="上传到当前目录" :disabled="uploading" @click="uploadInput?.click()">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 16V4m-5 5 5-5 5 5"></path><path d="M5 20h14"></path></svg>
      </button>
      <input ref="uploadInput" class="file-workspace-input" type="file" multiple @change="void handleUploadInput($event)" />
      <button class="file-toolbar-button" type="button" title="刷新当前目录" aria-label="刷新当前目录" :disabled="loading" @click="void refreshAll()">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12a9 9 0 0 1-15.4 6.4"></path><path d="M3 12A9 9 0 0 1 18.4 5.6"></path><path d="M18 2v4h-4M6 22v-4h4"></path></svg>
      </button>
      <button class="file-toolbar-button" :class="{ active: showHidden }" type="button" title="显示隐藏文件" aria-label="显示隐藏文件" @click="showHidden = !showHidden">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"></path><circle cx="12" cy="12" r="3"></circle></svg>
      </button>
      <form class="file-search" @submit.prevent="void runSearch()">
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"></circle><path d="m20 20-4-4"></path></svg>
        <input v-model="searchQuery" type="search" placeholder="搜索文件" aria-label="搜索文件" />
        <button v-if="searchQuery" type="button" title="清除搜索" aria-label="清除搜索" @click="clearSearch">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"></path></svg>
        </button>
      </form>

      <span class="file-toolbar-spacer"></span>
      <template v-if="selectedEntry">
        <button class="file-toolbar-button" type="button" title="加入引用" aria-label="加入引用" @click="emit('reference', selectedEntry)">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.1 0l2.1-2.1a5 5 0 0 0-7.1-7.1L11 4.9"></path><path d="M14 11a5 5 0 0 0-7.1 0l-2.1 2.1a5 5 0 0 0 7.1 7.1L13 19.1"></path></svg>
        </button>
        <a v-if="selectedEntry.type === 'file'" class="file-toolbar-button" :href="downloadUrl(selectedEntry)" download title="下载" aria-label="下载">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v12m-5-5 5 5 5-5"></path><path d="M5 20h14"></path></svg>
        </a>
        <button v-if="selectedEntry.canWrite !== false" class="file-toolbar-button" type="button" title="重命名" aria-label="重命名" @click="openOperation('rename')">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20h9"></path><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"></path></svg>
        </button>
        <button v-if="selectedEntry.canWrite !== false" class="file-toolbar-button" type="button" title="移动" aria-label="移动" @click="openOperation('move')">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7.5A2.5 2.5 0 0 1 5.5 5h4l2 2h9v11H3Z"></path><path d="m11 11 3 3m0-3-3 3"></path></svg>
        </button>
        <button class="file-toolbar-button" type="button" title="复制相对路径" aria-label="复制相对路径" @click="void copyPath(false)">
          <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="11" height="11" rx="2"></rect><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"></path></svg>
        </button>
        <button v-if="selectedEntry.canDelete" class="file-toolbar-button danger" type="button" title="删除" aria-label="删除" @click="requestRemoveSelected">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M19 6l-1 15H6L5 6M10 11v6M14 11v6"></path></svg>
        </button>
      </template>
    </div>

    <div class="file-workspace-body">
      <aside class="file-folder-pane">
        <ProjectDirectoryTree
          :project-id="projectId"
          :refresh-key="treeRefreshKey"
          :show-hidden="showHidden"
          :selected-path="currentPath"
          folders-only
          @activate="void openDirectory($event.path)"
        />
      </aside>

      <section class="file-list-pane">
        <div class="file-list-head">
          <span>名称</span><span>大小</span><span>修改时间</span>
        </div>
        <div v-if="loading || searching" class="file-workspace-status">加载中...</div>
        <div v-else-if="error" class="file-workspace-status error">{{ error }}</div>
        <div v-else-if="displayEntries.length === 0" class="file-workspace-status">目录为空</div>
        <div v-else class="file-list" role="listbox" :aria-label="searchActive ? '搜索结果' : '当前目录文件'">
          <div
            v-for="entry in displayEntries"
            :key="entry.path"
            class="file-list-row"
            :class="{ selected: selectedPath === entry.path, deleting: pendingDeletePath === entry.path }"
            role="option"
            tabindex="0"
            :aria-selected="selectedPath === entry.path"
            @click="selectEntry(entry)"
            @dblclick="void openEntry(entry)"
            @keydown.enter.prevent="void openEntry(entry)"
          >
            <template v-if="pendingDeletePath === entry.path">
              <span class="file-list-delete-text">删除“{{ entry.name }}”？</span>
              <span class="file-list-inline-actions" @click.stop>
                <button type="button" :disabled="deleting" @click="void removeSelected(entry)">{{ deleting ? '删除中' : '删除' }}</button>
                <button type="button" :disabled="deleting" @click="pendingDeletePath = ''">取消</button>
              </span>
            </template>
            <template v-else>
              <span class="file-list-name">
                <svg v-if="entry.type === 'folder'" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7.5A2.5 2.5 0 0 1 5.5 5h4l2 2h7A2.5 2.5 0 0 1 21 9.5v7A2.5 2.5 0 0 1 18.5 19h-13A2.5 2.5 0 0 1 3 16.5v-9Z"></path></svg>
                <svg v-else-if="entry.type === 'symlink'" viewBox="0 0 24 24" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.1 0l2.1-2.1a5 5 0 0 0-7.1-7.1L11 4.9"></path><path d="M14 11a5 5 0 0 0-7.1 0l-2.1 2.1a5 5 0 0 0 7.1 7.1L13 19.1"></path></svg>
                <svg v-else viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h8l4 4v14H6V3Z"></path><path d="M14 3v5h5"></path></svg>
                <span><strong>{{ entry.name }}</strong><em v-if="searchActive">{{ entry.path }}</em></span>
              </span>
              <span>{{ entry.type === 'file' ? formatBytes(entry.size ?? 0) : '' }}</span>
              <span>{{ formatModifiedAt(entry.modifiedAt) }}</span>
            </template>
          </div>
          <button v-if="nextCursor && !searchActive" class="file-list-more" type="button" @click="void loadMore()">加载更多</button>
        </div>
      </section>
    </div>

    <footer class="file-workspace-footer">
      <span>{{ status || `${displayEntries.length} 项` }}</span>
      <span v-if="searchResult?.truncated">结果已截断</span>
    </footer>

    <div v-if="operation" class="file-operation-backdrop" @click.self="operation = null">
      <section class="file-operation-dialog">
        <header><strong>{{ operationTitle }}</strong><button type="button" title="关闭" aria-label="关闭" @click="operation = null">×</button></header>
        <label v-if="operation.kind !== 'move'">
          名称
          <input ref="operationInput" v-model="operation.name" type="text" @keydown.enter="void submitOperation()" />
        </label>
        <template v-else>
          <div class="file-operation-destination">{{ operation.destination || projectName }}</div>
          <ProjectDirectoryTree
            :project-id="projectId"
            :refresh-key="treeRefreshKey"
            :show-hidden="showHidden"
            :selected-path="operation.destination"
            folders-only
            @activate="operation && (operation.destination = $event.path)"
          />
        </template>
        <p v-if="operation.error" class="file-operation-error">{{ operation.error }}</p>
        <footer><button type="button" @click="operation = null">取消</button><button class="primary" type="button" :disabled="operation.busy" @click="void submitOperation()">{{ operation.busy ? '处理中...' : '确认' }}</button></footer>
      </section>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from "vue";
import {
  createProjectEntry,
  deleteProjectEntry,
  fetchProjectDirectory,
  moveProjectEntry,
  normalizeProjectPath,
  projectParentPath,
  searchProjectDirectory,
  uploadProjectFile
} from "../app/project-file-api";
import type { ProjectDirectoryPage, ProjectFile, ProjectSearchResult } from "../app/types";
import ProjectDirectoryTree from "./ProjectDirectoryTree.vue";

type OperationKind = "new-file" | "new-folder" | "rename" | "move";
type FileOperation = { kind: OperationKind; name: string; destination: string; busy: boolean; error: string };

const props = withDefaults(defineProps<{
  projectId: string;
  projectPath: string;
  refreshKey?: number;
  initialPath?: string;
  initialType?: ProjectFile["type"];
  navigationKey?: number;
}>(), { refreshKey: 0, initialPath: "", initialType: "folder", navigationKey: 0 });

const emit = defineEmits<{
  close: [];
  preview: [entry: ProjectFile];
  reference: [entry: ProjectFile];
  changed: [];
}>();

const currentPath = ref("");
const page = ref<ProjectDirectoryPage | null>(null);
const entries = ref<ProjectFile[]>([]);
const nextCursor = ref<string>();
const selectedPath = ref("");
const loading = ref(false);
const searching = ref(false);
const uploading = ref(false);
const error = ref("");
const status = ref("");
const showHidden = ref(false);
const searchQuery = ref("");
const searchResult = ref<ProjectSearchResult | null>(null);
const treeRefreshKey = ref(0);
const uploadInput = ref<HTMLInputElement>();
const operationInput = ref<HTMLInputElement>();
const operation = ref<FileOperation | null>(null);
const pendingDeletePath = ref("");
const deleting = ref(false);
let directoryRequestSeq = 0;
let searchRequestSeq = 0;

const projectName = computed(() => props.projectPath.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || "项目");
const breadcrumbs = computed(() => {
  const parts = normalizeProjectPath(currentPath.value).split("/").filter(Boolean);
  return parts.map((name, index) => ({ name, path: parts.slice(0, index + 1).join("/") }));
});
const displayEntries = computed(() => searchResult.value?.entries ?? entries.value);
const searchActive = computed(() => searchResult.value !== null);
const selectedEntry = computed(() => displayEntries.value.find((entry) => entry.path === selectedPath.value));
const operationTitle = computed(() => ({
  "new-file": "新建文件",
  "new-folder": "新建文件夹",
  rename: "重命名",
  move: "移动到"
})[operation.value?.kind ?? "new-file"]);

onMounted(() => void openInitialEntry());
watch(() => props.projectId, () => void reset());
watch(() => props.refreshKey, () => void refreshAll());
watch(() => props.navigationKey, () => void openInitialEntry());
watch(showHidden, () => void refreshAll());

async function openInitialEntry() {
  const path = normalizeProjectPath(props.initialPath);
  const directory = path && props.initialType !== "folder" ? projectParentPath(path) : path;
  await openDirectory(directory);
  if (path && props.initialType !== "folder" && entries.value.some((entry) => entry.path === path)) {
    selectedPath.value = path;
  }
}

async function reset() {
  currentPath.value = "";
  selectedPath.value = "";
  searchQuery.value = "";
  searchResult.value = null;
  await openInitialEntry();
}

async function openDirectory(path: string) {
  const requestId = ++directoryRequestSeq;
  const projectId = props.projectId;
  searchRequestSeq += 1;
  loading.value = true;
  error.value = "";
  searchResult.value = null;
  searchQuery.value = "";
  try {
    const result = await fetchProjectDirectory({ projectId, path, showHidden: showHidden.value, limit: 300 });
    if (requestId !== directoryRequestSeq || projectId !== props.projectId) return;
    currentPath.value = result.path;
    page.value = result;
    entries.value = result.entries;
    nextCursor.value = result.nextCursor;
    selectedPath.value = "";
    pendingDeletePath.value = "";
  } catch (cause) {
    if (requestId !== directoryRequestSeq || projectId !== props.projectId) return;
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    if (requestId === directoryRequestSeq) loading.value = false;
  }
}

async function refreshAll() {
  treeRefreshKey.value += 1;
  if (searchActive.value) await runSearch();
  else await openDirectory(currentPath.value);
}

async function loadMore() {
  if (!nextCursor.value) return;
  const projectId = props.projectId;
  const path = currentPath.value;
  const cursor = nextCursor.value;
  const result = await fetchProjectDirectory({
    projectId,
    path,
    cursor,
    showHidden: showHidden.value,
    limit: 300
  });
  if (projectId !== props.projectId || path !== currentPath.value || cursor !== nextCursor.value) return;
  entries.value = [...entries.value, ...result.entries];
  nextCursor.value = result.nextCursor;
}

function selectEntry(entry: ProjectFile) {
  if (pendingDeletePath.value !== entry.path) pendingDeletePath.value = "";
  selectedPath.value = entry.path;
  if (entry.type !== "folder") emit("preview", entry);
}

async function openEntry(entry: ProjectFile) {
  if (entry.type === "folder") await openDirectory(entry.path);
  else emit("preview", entry);
}

async function runSearch() {
  const query = searchQuery.value.trim();
  if (!query) {
    clearSearch();
    return;
  }
  const requestId = ++searchRequestSeq;
  const projectId = props.projectId;
  const path = currentPath.value;
  searching.value = true;
  error.value = "";
  try {
    const result = await searchProjectDirectory({
      projectId,
      query,
      path,
      showHidden: showHidden.value
    });
    if (requestId !== searchRequestSeq || projectId !== props.projectId || path !== currentPath.value) return;
    searchResult.value = result;
    selectedPath.value = "";
  } catch (cause) {
    if (requestId !== searchRequestSeq || projectId !== props.projectId) return;
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    if (requestId === searchRequestSeq) searching.value = false;
  }
}

function clearSearch() {
  searchRequestSeq += 1;
  searchQuery.value = "";
  searchResult.value = null;
  selectedPath.value = "";
}

function openOperation(kind: OperationKind) {
  const selected = selectedEntry.value;
  if ((kind === "rename" || kind === "move") && !selected) return;
  operation.value = {
    kind,
    name: kind === "rename" ? selected?.name ?? "" : "",
    destination: kind === "move" ? currentPath.value : "",
    busy: false,
    error: ""
  };
  if (kind !== "move") void nextTick(() => operationInput.value?.focus());
}

async function submitOperation() {
  const pending = operation.value;
  if (!pending || pending.busy) return;
  pending.busy = true;
  pending.error = "";
  try {
    if (pending.kind === "new-file" || pending.kind === "new-folder") {
      await createProjectEntry({
        projectId: props.projectId,
        parentPath: currentPath.value,
        name: pending.name,
        type: pending.kind === "new-file" ? "file" : "folder"
      });
    } else {
      const selected = selectedEntry.value;
      if (!selected) throw new Error("未选择文件");
      await moveProjectEntry({
        projectId: props.projectId,
        sourcePath: selected.path,
        targetDirectoryPath: pending.kind === "move" ? pending.destination : projectParentPath(selected.path),
        ...(pending.kind === "rename" ? { name: pending.name } : {})
      });
    }
    operation.value = null;
    await changed("文件操作已完成。");
  } catch (cause) {
    pending.error = cause instanceof Error ? cause.message : String(cause);
    pending.busy = false;
  }
}

function requestRemoveSelected() {
  const selected = selectedEntry.value;
  if (!selected?.canDelete) return;
  pendingDeletePath.value = selected.path;
}

async function removeSelected(selected: ProjectFile) {
  if (!selected.canDelete || deleting.value || pendingDeletePath.value !== selected.path) return;
  deleting.value = true;
  try {
    await deleteProjectEntry(props.projectId, selected.path);
    pendingDeletePath.value = "";
    await changed(`已删除 ${selected.name}。`);
  } catch (cause) {
    status.value = `删除失败：${cause instanceof Error ? cause.message : String(cause)}`;
  } finally {
    deleting.value = false;
  }
}

async function handleUploadInput(event: Event) {
  const input = event.target;
  if (!(input instanceof HTMLInputElement) || !input.files) return;
  const files = Array.from(input.files);
  input.value = "";
  await uploadFiles(files);
}

async function handleDrop(event: DragEvent) {
  await uploadFiles(Array.from(event.dataTransfer?.files ?? []));
}

async function uploadFiles(files: File[]) {
  if (files.length === 0) return;
  uploading.value = true;
  try {
    for (const file of files) await uploadProjectFile(props.projectId, currentPath.value, file);
    await changed(`已上传 ${files.length} 个文件。`);
  } catch (cause) {
    status.value = `上传失败：${cause instanceof Error ? cause.message : String(cause)}`;
  } finally {
    uploading.value = false;
  }
}

async function changed(message: string) {
  selectedPath.value = "";
  status.value = message;
  emit("changed");
  await refreshAll();
}

async function copyPath(absolute: boolean) {
  const selected = selectedEntry.value;
  if (!selected) return;
  const value = absolute
    ? `${props.projectPath.replace(/[\\/]+$/, "")}/${selected.path}`.replace(/\\/g, "/")
    : selected.path;
  await navigator.clipboard.writeText(value);
  status.value = absolute ? "已复制绝对路径。" : "已复制相对路径。";
}

function downloadUrl(entry: ProjectFile) {
  return `/api/file-download?projectId=${encodeURIComponent(props.projectId)}&path=${encodeURIComponent(entry.path)}`;
}

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

function formatModifiedAt(value?: string) {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).format(date);
}
</script>
