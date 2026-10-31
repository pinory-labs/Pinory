<template>
  <section ref="workspaceElement" class="file-workspace" :class="{ 'navigation-open': navigationOpen }">
    <header class="file-workspace-topbar">
      <button ref="navigationTrigger" class="file-toolbar-button file-navigation-toggle" type="button" title="浏览位置与文件夹" aria-label="浏览位置与文件夹" :aria-expanded="navigationOpen" aria-controls="file-location-navigation" @click="navigationOpen = !navigationOpen">
        <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"></rect><path d="M9 4v16"></path></svg>
      </button>
      <button class="file-toolbar-button" type="button" title="返回上一级" aria-label="返回上一级" :disabled="!canGoBack || loading" @click="void navigateBack()">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 18-6-6 6-6"></path></svg>
      </button>
      <nav ref="breadcrumbsElement" class="file-breadcrumbs" aria-label="当前目录">
        <button v-if="activeLocation" type="button" :aria-current="atLocationRoot ? 'location' : undefined" :title="activeLocation.path" @click="void openDirectory(activeRoot)">{{ locationName }}</button>
        <template v-for="(crumb, index) in breadcrumbs" :key="crumb.path">
          <span v-if="activeLocation || index > 0" aria-hidden="true">/</span><button type="button" :aria-current="absolutePath(crumb.path) === absolutePath(currentPath) ? 'location' : undefined" :title="crumb.path" @click="void openDirectory(crumb.path)">{{ crumb.name }}</button>
        </template>
      </nav>
      <button class="file-toolbar-button" type="button" title="输入服务器目录路径" :aria-expanded="showPathInput" @click="showPathInput = !showPathInput">路径</button>
    </header>
    <form v-if="showPathInput" class="file-path-form" @submit.prevent="void openDirectory(pathInput)">
      <input v-model="pathInput" aria-label="服务器目录路径" placeholder="项目相对目录或服务器绝对目录" />
      <button type="submit" :disabled="loading">前往</button>
    </form>

    <div class="file-workspace-toolbar">
      <button class="file-toolbar-button" type="button" title="新建文件" aria-label="新建文件" :disabled="page?.canWrite === false" @click="openOperation('new-file')">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h8l4 4v14H6V3Z"></path><path d="M14 3v5h5M12 11v6M9 14h6"></path></svg>
      </button>
      <button class="file-toolbar-button" type="button" title="新建文件夹" aria-label="新建文件夹" :disabled="page?.canWrite === false" @click="openOperation('new-folder')">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7.5A2.5 2.5 0 0 1 5.5 5h4l2 2h7A2.5 2.5 0 0 1 21 9.5v7A2.5 2.5 0 0 1 18.5 19h-13A2.5 2.5 0 0 1 3 16.5v-9Z"></path><path d="M12 10v6M9 13h6"></path></svg>
      </button>
      <button class="file-toolbar-button" type="button" title="上传到当前目录" aria-label="上传到当前目录" :disabled="!canUpload" @click="uploadInput?.click()">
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
      <template v-if="selectedEntries.length > 0">
        <span class="file-selection-summary">已选 {{ selectedEntries.length }} 项</span>
        <button class="file-toolbar-button" type="button" title="加入引用" aria-label="加入引用" @click="void referenceSelectedEntries()">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.1 0l2.1-2.1a5 5 0 0 0-7.1-7.1L11 4.9"></path><path d="M14 11a5 5 0 0 0-7.1 0l-2.1 2.1a5 5 0 0 0 7.1 7.1L13 19.1"></path></svg>
        </button>
        <a v-if="selectedEntry?.type === 'file'" class="file-toolbar-button" :href="downloadUrl(selectedEntry)" download title="下载" aria-label="下载">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v12m-5-5 5 5 5-5"></path><path d="M5 20h14"></path></svg>
        </a>
        <button v-if="selectedEntries.length === 1 && selectedEntry?.canWrite !== false" class="file-toolbar-button" type="button" title="重命名" aria-label="重命名" @click="openOperation('rename')">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20h9"></path><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"></path></svg>
        </button>
        <button v-if="selectedEntries.every((entry) => entry.canWrite !== false)" class="file-toolbar-button" type="button" title="移动" aria-label="移动" @click="openOperation('move')">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7.5A2.5 2.5 0 0 1 5.5 5h4l2 2h9v11H3Z"></path><path d="m11 11 3 3m0-3-3 3"></path></svg>
        </button>
        <button v-if="selectedEntries.length === 1" class="file-toolbar-button" type="button" title="复制相对路径" aria-label="复制相对路径" @click="void copyPath(false)">
          <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="11" height="11" rx="2"></rect><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"></path></svg>
        </button>
        <button v-if="selectedEntries.every((entry) => entry.canDelete)" class="file-toolbar-button danger" type="button" title="删除所选项目" aria-label="删除所选项目" @click="requestRemoveSelected">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M19 6l-1 15H6L5 6M10 11v6M14 11v6"></path></svg>
        </button>
        <button class="file-toolbar-button" type="button" title="清除选择" aria-label="清除选择" @click="clearSelection">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m7 7 10 10M17 7 7 17"></path></svg>
        </button>
      </template>
    </div>

    <div class="file-workspace-body">
      <button v-if="navigationOpen" class="file-navigation-backdrop" type="button" tabindex="-1" aria-label="收起位置导航" @click="closeNavigation()"></button>
      <aside id="file-location-navigation" ref="navigationElement" class="file-folder-pane" :role="compactNavigation && navigationOpen ? 'dialog' : undefined" :aria-modal="compactNavigation && navigationOpen ? true : undefined" aria-label="位置与文件夹" @keydown="handleNavigationKeydown">
        <header class="file-navigation-heading"><strong>位置</strong><button class="file-toolbar-button file-navigation-close" type="button" aria-label="收起位置导航" @click="closeNavigation()">×</button></header>
        <nav class="file-location-links" aria-label="文件位置">
          <section v-for="location in locations" :key="location.id" class="file-location-group">
            <button class="file-location-button" :class="{ active: activeLocation?.id === location.id }" type="button" :title="location.path" :aria-current="activeLocation?.id === location.id && atLocationRoot ? 'location' : undefined" @click="void openLocation(location)">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path v-if="location.type === 'folder'" d="M3 7.5A2.5 2.5 0 0 1 5.5 5h4l2 2h7A2.5 2.5 0 0 1 21 9.5v7A2.5 2.5 0 0 1 18.5 19h-13A2.5 2.5 0 0 1 3 16.5v-9Z"></path><path v-else d="M6 3h8l4 4v14H6V3Zm8 0v5h5"></path></svg>
              <span>{{ location.name }}</span><small v-if="location.access === 'read'">只读</small>
            </button>
            <ProjectDirectoryTree v-if="activeLocation?.id === location.id" :root-path="activeRoot" :project-id="projectId" :refresh-key="treeRefreshKey" :show-hidden="showHidden" :selected-path="currentPath" folders-only @activate="void navigateFromSidebar($event.path)" />
          </section>
          <section v-if="!activeLocation && page" class="file-location-group">
            <strong class="file-navigation-caption">当前服务器目录</strong>
            <ProjectDirectoryTree :root-path="currentPath" :project-id="projectId" :refresh-key="treeRefreshKey" :show-hidden="showHidden" :selected-path="currentPath" folders-only @activate="void navigateFromSidebar($event.path)" />
          </section>
        </nav>
        <details v-if="recentPaths.length" class="file-recent-locations"><summary>最近访问</summary><button v-for="recent in recentPaths" :key="recent" type="button" :title="absolutePath(recent)" @click="void navigateFromSidebar(recent)">{{ recent.split(/[\\/]/).pop() || projectName }}</button></details>
        <button class="file-manage-locations" type="button" @click="void manageLocations()">管理共享位置…</button>
      </aside>

      <section class="file-list-pane">
        <div class="file-list-head">
          <input type="checkbox" :checked="allEntriesSelected" :indeterminate.prop="someEntriesSelected && !allEntriesSelected" aria-label="选择当前列表" @change="toggleSelectAll" />
          <span>名称</span><span>大小</span><span>修改时间</span><span></span>
        </div>
        <div v-if="loading || searching" class="file-workspace-status">加载中...</div>
        <div v-else-if="error" class="file-workspace-status error">{{ error }}</div>
        <div v-else-if="displayEntries.length === 0" class="file-workspace-status">目录为空</div>
        <div v-else class="file-list" role="listbox" :aria-label="searchActive ? '搜索结果' : '当前目录文件'" tabindex="0" @keydown.ctrl.a.prevent="toggleSelectAll" @keydown.meta.a.prevent="toggleSelectAll" @keydown.delete.prevent="requestRemoveSelected">
          <div
            v-for="entry in displayEntries"
            :key="entry.path"
            class="file-list-row"
            :class="{ selected: selectedPaths.has(entry.path) }"
            role="option"
            tabindex="0"
            :aria-selected="selectedPaths.has(entry.path)"
            @click="selectEntry(entry, $event)"
            @dblclick="void openEntry(entry)"
            @keydown.enter.prevent="void openEntry(entry)"
          >
            <input type="checkbox" :checked="selectedPaths.has(entry.path)" :aria-label="`选择 ${entry.name}`" @click.stop @change="toggleEntrySelection(entry)" />
            <span class="file-list-name">
              <svg v-if="entry.type === 'folder'" class="file-entry-icon folder" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7.5A2.5 2.5 0 0 1 5.5 5h4l2 2h7A2.5 2.5 0 0 1 21 9.5v7A2.5 2.5 0 0 1 18.5 19h-13A2.5 2.5 0 0 1 3 16.5v-9Z"></path></svg>
              <svg v-else-if="entry.type === 'symlink'" viewBox="0 0 24 24" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.1 0l2.1-2.1a5 5 0 0 0-7.1-7.1L11 4.9"></path><path d="M14 11a5 5 0 0 0-7.1 0l-2.1 2.1a5 5 0 0 0 7.1 7.1L13 19.1"></path></svg>
              <svg v-else-if="isImageEntry(entry)" class="file-entry-icon image" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="3"></rect><circle cx="8.5" cy="8.5" r="1.5"></circle><path d="m3 17 5-5 4 4 4-6 5 7"></path></svg>
              <svg v-else viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h8l4 4v14H6V3Z"></path><path d="M14 3v5h5"></path></svg>
              <span><strong>{{ entry.name }}</strong><em v-if="searchActive">{{ entry.path }}</em></span>
            </span>
            <span>{{ entry.type === 'file' ? formatBytes(entry.size ?? 0) : '' }}</span>
            <span>{{ formatModifiedAt(entry.modifiedAt) }}</span>
            <span class="file-list-row-actions">
              <a v-if="entry.type === 'file'" class="file-row-action" :href="downloadUrl(entry)" :download="entry.name" title="下载" aria-label="下载" @click.stop>
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v12m-5-5 5 5 5-5"></path><path d="M5 20h14"></path></svg>
              </a>
              <button v-if="entry.type === 'file'" class="file-row-action" type="button" title="加入引用" aria-label="加入引用" @click.stop="emit('reference', entry)">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.1 0l2.1-2.1a5 5 0 0 0-7.1-7.1L11 4.9"></path><path d="M14 11a5 5 0 0 0-7.1 0l-2.1 2.1a5 5 0 0 0 7.1 7.1L13 19.1"></path></svg>
              </button>
              <button v-if="entry.canWrite !== false" class="file-row-action" type="button" title="重命名" aria-label="重命名" @click.stop="selectEntry(entry); openOperation('rename')">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20h9"></path><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"></path></svg>
              </button>
              <button v-if="entry.canDelete" type="button" title="删除" aria-label="删除" @click.stop="requestRemoveEntries([entry])">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M19 6l-1 15H6L5 6M10 11v6M14 11v6"></path></svg>
              </button>
            </span>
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
          <select v-model="operationRoot" aria-label="移动到哪个位置" @change="operation && (operation.destination=operationRoot)"><option v-for="location in locations.filter(l=>l.type==='folder'&&l.access==='edit')" :key="location.id" :value="location.path">{{ location.name }}</option></select>
          <ProjectDirectoryTree
            :root-path="operationRoot"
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

    <div v-if="pendingDeleteEntries.length > 0" class="file-operation-backdrop" @click.self="pendingDeleteEntries = []">
      <section class="file-operation-dialog file-delete-dialog">
        <header><strong>删除 {{ pendingDeleteEntries.length }} 项？</strong><button type="button" title="关闭" aria-label="关闭" @click="pendingDeleteEntries = []">×</button></header>
        <p>文件夹及其内容会一并删除，此操作无法撤销。</p>
        <ul><li v-for="entry in pendingDeleteEntries.slice(0, 8)" :key="entry.path">{{ entry.path }}</li><li v-if="pendingDeleteEntries.length > 8">还有 {{ pendingDeleteEntries.length - 8 }} 项</li></ul>
        <p v-if="deleteError" class="file-operation-error">{{ deleteError }}</p>
        <footer><button type="button" :disabled="deleting" @click="pendingDeleteEntries = []">取消</button><button class="danger" type="button" :disabled="deleting" @click="void confirmRemoveEntries()">{{ deleting ? '删除中...' : '确认删除' }}</button></footer>
      </section>
    </div>
  </section>
</template>

<script setup lang="ts">
import { fileUrl,filesClient } from "./client";
import { resolveFileLink } from "../../../extension-runtime/file-links";
import { computed, nextTick, onMounted, onBeforeUnmount, ref, watch } from "vue";
import {
  createProjectEntry,
  deleteProjectEntries,
  fetchProjectDirectory,
  moveProjectEntry,
  moveProjectEntries,
  normalizeProjectPath,
  projectParentPath,
  searchProjectDirectory,
  uploadProjectFile
} from "./file-api";
import type { ProjectDirectoryPage, ProjectFile, ProjectSearchResult } from "./types";
import ProjectDirectoryTree from "./ProjectDirectoryTree.vue";

type OperationKind = "new-file" | "new-folder" | "rename" | "move";
type FileOperation = { kind: OperationKind; name: string; destination: string; sourcePaths: string[]; busy: boolean; error: string };

const props = withDefaults(defineProps<{
  projectId: string;
  projectPath: string;
  refreshKey?: number;
  initialPath?: string;
  initialType?: ProjectFile["type"];
  navigationKey?: number;
  defaultShowHidden?: boolean;
}>(), { refreshKey: 0, initialPath: "", initialType: "folder", navigationKey: 0, defaultShowHidden: false });

const emit = defineEmits<{
  close: [];
  preview: [entry: ProjectFile];
  open: [entry: ProjectFile];
  reference: [entry: ProjectFile];
  changed: [];
  dirty: [value: boolean];
  uploadStatus: [message: string, failed: boolean];
}>();

const currentPath = ref("");
const showPathInput = ref(false), pathInput = ref("");
type Location={id:string;name:string;path:string;type:string;access:string};
const locations=ref<Location[]>([]),recentPaths=ref<string[]>([]),operationRoot=ref("");
const workspaceElement = ref<HTMLElement>(), navigationElement = ref<HTMLElement>(), navigationTrigger = ref<HTMLButtonElement>();
const breadcrumbsElement = ref<HTMLElement>();
const navigationOpen = ref(false), compactNavigation = ref(false);
let navigationObserver: ResizeObserver | undefined;
function absolutePath(value:string){const path=normalizeProjectPath(value);return /^(?:[a-z]:\/|\/)/i.test(path)?path:normalizeProjectPath(props.projectPath).replace(/\/$/,"")+(path?"/"+path:"");}
const activeLocation=computed(()=>locations.value.filter(l=>l.type==='folder'&&(absolutePath(currentPath.value)===absolutePath(l.path)||absolutePath(currentPath.value).startsWith(absolutePath(l.path).replace(/\/$/,"")+"/"))).sort((a,b)=>b.path.length-a.path.length)[0]);
const activeRoot=computed(()=>activeLocation.value?.id==='project'?"":activeLocation.value?.path??"");
const locationName=computed(()=>activeLocation.value?.name??"服务器位置");
const atLocationRoot = computed(() => Boolean(activeLocation.value && absolutePath(currentPath.value) === absolutePath(activeLocation.value.path)));
const canGoBack = computed(() => !atLocationRoot.value && Boolean(currentPath.value) && projectParentPath(currentPath.value) !== currentPath.value);
const navigationStorage=()=>`pinory.files.locations:${props.projectId}`;
async function loadLocations() {
  const project = props.projectId;
  try {
    const result = await filesClient().fileLocations();
    if (project === props.projectId) locations.value = result.locations.filter(location => !location.id.startsWith("data-"));
  } catch (cause) { error.value = String(cause); }
}
async function openLocation(location:Location){closeNavigation();if(location.type==='file'){emit('open',{path:location.path,name:location.name,type:'file',depth:0,canDelete:false});return;}await openDirectory(location.id==='project'?"":location.path);}
async function manageLocations(){closeNavigation();try{await filesClient().manageSharedFiles();await loadLocations();}catch(cause){error.value=String(cause);}}
async function navigateFromSidebar(path: string) { closeNavigation(); await openDirectory(path); }
function closeNavigation() {
  if (!navigationOpen.value) return;
  navigationOpen.value = false;
  void nextTick(() => navigationTrigger.value?.getClientRects().length && navigationTrigger.value.focus());
}
watch(navigationOpen, async open => {
  if (!open) return;
  await nextTick();
  if (navigationOpen.value && compactNavigation.value) (navigationElement.value?.querySelector<HTMLElement>('.file-location-button.active') ?? navigationElement.value?.querySelector<HTMLElement>('.file-navigation-close'))?.focus();
});
watch(currentPath, async () => { await nextTick(); if (breadcrumbsElement.value) breadcrumbsElement.value.scrollLeft = breadcrumbsElement.value.scrollWidth; });
function handleNavigationKeydown(event: KeyboardEvent) {
  if (!compactNavigation.value || !navigationOpen.value) return;
  if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeNavigation(); }
  if (event.key !== 'Tab') return;
  const controls = [...navigationElement.value!.querySelectorAll<HTMLElement>('button:not(:disabled), summary, input, select, [tabindex="0"]')].filter(el => el.getClientRects().length);
  const first = controls[0], last = controls[controls.length - 1];
  if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
}
const page = ref<ProjectDirectoryPage | null>(null);
const entries = ref<ProjectFile[]>([]);
const nextCursor = ref<string>();
const selectedPath = ref("");
const selectedPaths = ref(new Set<string>());
const selectionAnchorPath = ref("");
const loading = ref(false);
const searching = ref(false);
const uploading = ref(false);
const error = ref("");
const status = ref("");
const showHidden = ref(props.defaultShowHidden);
const searchQuery = ref("");
const searchResult = ref<ProjectSearchResult | null>(null);
const treeRefreshKey = ref(0);
const uploadInput = ref<HTMLInputElement>();
const operationInput = ref<HTMLInputElement>();
const operation = ref<FileOperation | null>(null);
const pendingDeleteEntries = ref<ProjectFile[]>([]);
const deleteError = ref("");
const deleting = ref(false);
let directoryRequestSeq = 0;
let searchRequestSeq = 0;

const dirty = computed(() => Boolean(operation.value) || uploading.value || deleting.value);
const canUpload = computed(() => Boolean(page.value) && page.value?.canWrite !== false && !loading.value && !error.value && !dirty.value);
watch(dirty, value => emit("dirty", value), { immediate: true, flush: "sync" });

const projectName = computed(() => props.projectPath.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || "项目");
const breadcrumbs = computed(() => {
  const absolute=absolutePath(currentPath.value),root=activeLocation.value?absolutePath(activeLocation.value.path).replace(/\/$/,""):"";
  if(root&&(absolute===root||absolute.startsWith(root+"/"))){const parts=absolute.slice(root.length).split('/').filter(Boolean);return parts.map((name,index)=>({name,path:root+'/'+parts.slice(0,index+1).join('/')}));}
  const value = normalizeProjectPath(currentPath.value), prefix = /^(?:[a-z]:\/|\/\/[^/]+\/[^/]+\/?|\/)/i.exec(value)?.[0] ?? "";
  const parts = value.slice(prefix.length).split("/").filter(Boolean);
  return [...(prefix ? [{ name: prefix, path: prefix }] : []), ...parts.map((name, index) => ({ name, path: prefix + parts.slice(0, index + 1).join("/") }))];
});
const displayEntries = computed(() => searchResult.value?.entries ?? entries.value);
const searchActive = computed(() => searchResult.value !== null);
const selectedEntries = computed(() => displayEntries.value.filter((entry) => selectedPaths.value.has(entry.path)));
const selectedEntry = computed(() => selectedEntries.value.length === 1 ? selectedEntries.value[0] : undefined);
const allEntriesSelected = computed(() => displayEntries.value.length > 0 && displayEntries.value.every((entry) => selectedPaths.value.has(entry.path)));
const someEntriesSelected = computed(() => displayEntries.value.some((entry) => selectedPaths.value.has(entry.path)));
const operationTitle = computed(() => ({
  "new-file": "新建文件",
  "new-folder": "新建文件夹",
  rename: "重命名",
  move: "移动到"
})[operation.value?.kind ?? "new-file"]);

onMounted(() => {
  navigationObserver = new ResizeObserver(([entry]) => {
    compactNavigation.value = entry.contentRect.width <= 600;
    if (!compactNavigation.value) navigationOpen.value = false;
  });
  if (workspaceElement.value) navigationObserver.observe(workspaceElement.value);
  void restoreLocation();
});
async function restoreLocation() {
  const project = props.projectId;
  await loadLocations();
  if (project !== props.projectId) return;
  try {
    const saved = JSON.parse(localStorage.getItem(navigationStorage()) ?? "[]");
    recentPaths.value = Array.isArray(saved) ? saved.filter(p => typeof p === "string").slice(0, 8) : [];
  } catch { recentPaths.value = []; }
  if (props.initialPath) { await openInitialEntry(); return; }
  const fallback = locations.value.find(location => location.id === "project")?.path ?? locations.value.find(location => location.type === "folder")?.path;
  const recent = recentPaths.value[0];
  if (recent === undefined && fallback === undefined) {
    error.value ||= "没有可浏览的位置，请在权限设置中开启文件访问。";
    return;
  }
  await openDirectory(recent ?? fallback!);
  if (error.value && recent !== undefined) {
    recentPaths.value = recentPaths.value.filter(path => path !== recent);
    if (fallback !== undefined) await openDirectory(fallback);
  }
}
watch(() => props.projectId, () => void reset());
watch(() => props.refreshKey, () => void refreshAll());
watch(() => props.navigationKey, () => void openInitialEntry());
watch(showHidden, () => void refreshAll());
watch(() => props.defaultShowHidden, value => { showHidden.value = value; });

async function openInitialEntry() {
  const path = normalizeProjectPath(props.initialPath);
  const directory = path && props.initialType !== "folder" ? projectParentPath(path) : path;
  await openDirectory(directory);
  if (path && props.initialType !== "folder" && entries.value.some((entry) => entry.path === path)) {
    selectedPath.value = path;
    selectedPaths.value = new Set([path]);
    selectionAnchorPath.value = path;
  }
}

async function reset() {
  navigationOpen.value = false;
  currentPath.value = "";
  selectedPath.value = "";
  clearSelection();
  searchQuery.value = "";
  searchResult.value = null;
  await restoreLocation();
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
    pathInput.value = result.path;
    page.value = result;
    entries.value = result.entries;
    nextCursor.value = result.nextCursor;
    recentPaths.value=[result.path,...recentPaths.value.filter(p=>p!==result.path)].slice(0,8);try{localStorage.setItem(navigationStorage(),JSON.stringify(recentPaths.value));}catch{/* Navigation history is optional, never an access grant. */}
    selectedPath.value = "";
    clearSelection();
  } catch (cause) {
    if (requestId !== directoryRequestSeq || projectId !== props.projectId) return;
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    if (requestId === directoryRequestSeq) loading.value = false;
  }
}
onBeforeUnmount(()=>{directoryRequestSeq++;searchRequestSeq++;navigationObserver?.disconnect();});
defineExpose({ refresh: refreshAll, uploadFiles, canUpload, currentPath, async navigate(path: string) { const link = resolveFileLink(path || props.projectPath, props.projectPath); if (link.kind !== "file") throw new Error("目录路径无效"); await openDirectory(link.path); if (error.value || currentPath.value !== link.path) throw new Error(error.value || "Navigation not applied"); return { path: currentPath.value }; } });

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

let previewTimer:ReturnType<typeof setTimeout>|undefined;
onBeforeUnmount(()=>clearTimeout(previewTimer));
function selectEntry(entry: ProjectFile, event?: MouseEvent) {
  clearTimeout(previewTimer);
  const modifier = Boolean(event?.ctrlKey || event?.metaKey);
  const visibleEntries = displayEntries.value;
  const clickedIndex = visibleEntries.findIndex((item) => item.path === entry.path);
  const anchorIndex = visibleEntries.findIndex((item) => item.path === selectionAnchorPath.value);
  if (event?.shiftKey && clickedIndex >= 0 && anchorIndex >= 0) {
    const [start, end] = clickedIndex < anchorIndex ? [clickedIndex, anchorIndex] : [anchorIndex, clickedIndex];
    const next = modifier ? new Set(selectedPaths.value) : new Set<string>();
    for (const item of visibleEntries.slice(start, end + 1)) next.add(item.path);
    selectedPaths.value = next;
  } else if (modifier) {
    toggleEntrySelection(entry);
  } else {
    selectedPaths.value = new Set([entry.path]);
  }
  selectedPath.value = entry.path;
  selectionAnchorPath.value = entry.path;
  if (event && !modifier && !event.shiftKey) {
    if (window.matchMedia('(hover: none)').matches) void openEntry(entry);
    else if (entry.type !== 'folder') previewTimer=setTimeout(()=>emit('preview',entry),220);
  }
}

function toggleEntrySelection(entry: ProjectFile) {
  const next = new Set(selectedPaths.value);
  if (next.has(entry.path)) next.delete(entry.path);
  else next.add(entry.path);
  selectedPaths.value = next;
  selectedPath.value = entry.path;
  selectionAnchorPath.value = entry.path;
}

function toggleSelectAll() {
  if (allEntriesSelected.value) {
    clearSelection();
    return;
  }
  selectedPaths.value = new Set(displayEntries.value.map((entry) => entry.path));
  selectedPath.value = displayEntries.value.at(-1)?.path ?? "";
  selectionAnchorPath.value = selectedPath.value;
}

function clearSelection() {
  selectedPaths.value = new Set();
  selectedPath.value = "";
  selectionAnchorPath.value = "";
}

async function openEntry(entry: ProjectFile) {
  clearTimeout(previewTimer);
  if (entry.type === "folder") await openDirectory(entry.path);
  else emit("open", entry);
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
    clearSelection();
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
  clearSelection();
}

function openOperation(kind: OperationKind) {
  const selected = selectedEntry.value;
  if (kind === "rename" && !selected) return;
  if (kind === "move" && selectedEntries.value.length === 0) return;
  operation.value = {
    kind,
    name: kind === "rename" ? selected?.name ?? "" : "",
    destination: kind === "move" ? currentPath.value : "",
    sourcePaths: kind === "move" || kind === "rename" ? selectedEntries.value.map((entry) => entry.path) : [],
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
    } else if (pending.kind === "rename") {
      const sourcePath = pending.sourcePaths[0];
      if (!sourcePath) throw new Error("未选择文件");
      await moveProjectEntry({
        projectId: props.projectId,
        sourcePath,
        targetDirectoryPath: projectParentPath(sourcePath),
        name: pending.name
      });
    } else {
      if (pending.sourcePaths.length === 0) throw new Error("未选择文件");
      if (pending.sourcePaths.length === 1) {
        await moveProjectEntry({
          projectId: props.projectId,
          sourcePath: pending.sourcePaths[0],
          targetDirectoryPath: pending.destination
        });
      } else {
        await moveProjectEntries({
          projectId: props.projectId,
          sourcePaths: pending.sourcePaths,
          targetDirectoryPath: pending.destination
        });
      }
    }
    operation.value = null;
    await changed("文件操作已完成。");
  } catch (cause) {
    pending.error = cause instanceof Error ? cause.message : String(cause);
    pending.busy = false;
  }
}

function requestRemoveSelected() {
  requestRemoveEntries(selectedEntries.value);
}

function requestRemoveEntries(selected: ProjectFile[]) {
  const deletable = selected.filter((entry) => entry.canDelete);
  if (deletable.length === 0 || deleting.value) return;
  deleteError.value = "";
  pendingDeleteEntries.value = deletable;
}

async function confirmRemoveEntries() {
  const selected = pendingDeleteEntries.value;
  if (selected.length === 0 || deleting.value) return;
  deleting.value = true;
  deleteError.value = "";
  try {
    await deleteProjectEntries(props.projectId, selected.map((entry) => entry.path));
    pendingDeleteEntries.value = [];
    await changed(`已删除 ${selected.length} 项。`);
  } catch (cause) {
    deleteError.value = `删除失败：${cause instanceof Error ? cause.message : String(cause)}`;
  } finally {
    deleting.value = false;
  }
}

async function referenceSelectedEntries() {
  for (const entry of selectedEntries.value) emit("reference", entry);
  status.value = `已引用 ${selectedEntries.value.length} 项。`;
}

async function handleUploadInput(event: Event) {
  const input = event.target;
  if (!(input instanceof HTMLInputElement) || !input.files) return;
  const files = Array.from(input.files);
  input.value = "";
  await uploadFiles(files);
}

async function uploadFiles(files: File[]) {
  if (files.length === 0 || uploading.value) return;
  if (!canUpload.value) {
    reportUploadStatus(page.value?.canWrite === false ? "当前目录为只读，无法上传文件。" : "当前目录暂不可上传，请等待目录加载或文件操作完成。", true);
    return;
  }
  const projectId = props.projectId, directory = currentPath.value;
  uploading.value = true;
  reportUploadStatus(`正在上传 ${files.length} 个文件…`);
  let uploaded = 0;
  try {
    for (const file of files) { await uploadProjectFile(projectId, directory, file); uploaded++; }
    await changed(`已上传 ${uploaded} 个文件。`);
    reportUploadStatus(status.value);
  } catch (cause) {
    reportUploadStatus(`${uploaded ? `已上传 ${uploaded} 个文件；` : ""}上传失败：${cause instanceof Error ? cause.message : String(cause)}`, true);
    if (uploaded > 0) { emit("changed"); await refreshAll(); }
  } finally {
    uploading.value = false;
  }
}

function reportUploadStatus(message: string, failed = false) { status.value = message; emit("uploadStatus", message, failed); }

async function changed(message: string) {
  clearSelection();
  status.value = message;
  emit("changed");
  await refreshAll();
}

async function copyPath(absolute: boolean) {
  const selected = selectedEntry.value;
  if (!selected) return;
  const value = absolute
    ? (/^(?:[a-z]:[\\/]|[\\/])/i.test(selected.path) ? selected.path : `${props.projectPath.replace(/[\\/]+$/, "")}/${selected.path}`).replace(/\\/g, "/")
    : selected.path;
  await navigator.clipboard.writeText(value);
  status.value = absolute ? "已复制绝对路径。" : "已复制相对路径。";
}

function downloadUrl(entry: ProjectFile) {
  return fileUrl("download", { path: entry.path });
}

async function navigateBack() {
  if (canGoBack.value) await openDirectory(projectParentPath(currentPath.value));
}

function isImageEntry(entry: ProjectFile) {
  if (entry.type !== "file") return false;
  const extension = (entry.extension ?? entry.name.split(".").pop() ?? "").toLowerCase();
  return ["png", "jpg", "jpeg", "gif", "webp", "bmp", "avif", "svg", "ico", "tif", "tiff"].includes(extension);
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
