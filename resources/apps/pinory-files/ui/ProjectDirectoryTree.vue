<template>
  <div class="project-directory-tree" :class="{ compact }">
    <div v-if="loadingRoot" class="project-tree-status">加载中...</div>
    <div v-else-if="rootError" class="project-tree-status error">{{ rootError }}</div>
    <template v-else>
      <div
        v-for="row in rows"
        :key="row.key"
        class="project-tree-row"
        :class="{
          selected: row.kind === 'entry' && selectedPath === row.entry.path,
          folder: row.kind === 'entry' && row.entry.type === 'folder'
        }"
        :style="{ paddingLeft: 6 + row.depth * 14 + 'px' }"
      >
        <template v-if="row.kind === 'entry' && row.entry">
          <button
            class="project-tree-disclosure"
            type="button"
            :disabled="row.entry.type !== 'folder'"
            :aria-label="expanded.has(row.entry.path) ? '折叠目录' : '展开目录'"
            @click.stop="void toggleDirectory(row.entry)"
          >
            <svg v-if="row.entry.type === 'folder'" :class="{ open: expanded.has(row.entry.path) }" viewBox="0 0 12 12" aria-hidden="true">
              <path d="m4 2.5 4 3.5-4 3.5"></path>
            </svg>
          </button>
          <button class="project-tree-entry" type="button" @click="activate(row.entry)" @dblclick="openEntry(row.entry)">
              <svg v-if="row.entry.type === 'folder'" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M3 7.5A2.5 2.5 0 0 1 5.5 5h4l2 2h7A2.5 2.5 0 0 1 21 9.5v7A2.5 2.5 0 0 1 18.5 19h-13A2.5 2.5 0 0 1 3 16.5v-9Z"></path>
              </svg>
              <svg v-else-if="row.entry.type === 'symlink'" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M10 13a5 5 0 0 0 7.1 0l2.1-2.1a5 5 0 0 0-7.1-7.1L11 4.9"></path>
                <path d="M14 11a5 5 0 0 0-7.1 0l-2.1 2.1a5 5 0 0 0 7.1 7.1L13 19.1"></path>
              </svg>
              <svg v-else viewBox="0 0 24 24" aria-hidden="true">
                <path d="M6 3h8l4 4v14H6V3Z"></path><path d="M14 3v5h5"></path>
              </svg>
            <span>{{ row.entry.name }}</span>
          </button>
          <div v-if="compact && !foldersOnly" class="project-tree-actions">
            <button v-if="row.entry.type === 'folder'" class="project-tree-action" type="button" title="在文件打开" aria-label="在文件打开" @click.stop="emit('openWorkspace', row.entry)">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v14H4z"></path><path d="M9 5v14"></path></svg>
            </button>
            <button class="project-tree-action" type="button" title="引用" aria-label="引用" @click.stop="emit('reference', row.entry)">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.1 0l2.1-2.1a5 5 0 0 0-7.1-7.1L11 4.9"></path><path d="M14 11a5 5 0 0 0-7.1 0l-2.1 2.1a5 5 0 0 0 7.1 7.1L13 19.1"></path></svg>
            </button>
          </div>
        </template>
        <button v-else-if="row.kind === 'more'" class="project-tree-more" type="button" @click="void loadMore(row.parentPath)">加载更多</button>
      </div>
      <div v-if="rows.length === 0" class="project-tree-status">目录为空</div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { fetchProjectDirectory, normalizeProjectPath } from "./file-api";
import type { ProjectDirectoryPage, ProjectFile } from "./types";

type TreeRow =
  | { kind: "entry"; key: string; depth: number; entry: ProjectFile }
  | { kind: "more"; key: string; depth: number; parentPath: string };

const props = withDefaults(defineProps<{
  projectId: string;
  refreshKey?: number;
  showHidden?: boolean;
  foldersOnly?: boolean;
  compact?: boolean;
  selectedPath?: string;
  rootPath?: string;
}>(), {
  refreshKey: 0,
  showHidden: false,
  foldersOnly: false,
  compact: false,
  selectedPath: "", rootPath:""
});

const emit = defineEmits<{
  activate: [entry: ProjectFile];
  preview: [entry: ProjectFile];
  reference: [entry: ProjectFile];
  openWorkspace: [entry: ProjectFile];
}>();

const pages = ref<Record<string, ProjectDirectoryPage>>({});
const expanded = ref(new Set<string>());
const loadingPaths = ref(new Set<string>());
const loadingRoot = ref(false);
const rootError = ref("");
let treeRequestSeq = 0;

const rows = computed(() => flattenRows(props.rootPath, 0));
watch(()=>props.rootPath,()=>void reset());

onMounted(async () => {
  await refresh();
  await revealSelectedPath();
});
watch(() => props.projectId, () => void reset());
watch(() => props.refreshKey, () => void refreshLoaded());
watch(() => props.showHidden, () => void reset());
watch(() => props.selectedPath, () => void revealSelectedPath());

defineExpose({ refresh });

async function reset() {
  treeRequestSeq += 1;
  pages.value = {};
  expanded.value = new Set();
  await refresh();
  await revealSelectedPath();
}

async function refresh() {
  const requestId = ++treeRequestSeq;
  const projectId = props.projectId;
  loadingRoot.value = true;
  rootError.value = "";
  try {
    const page = await fetchPage(props.rootPath, undefined, projectId);
    if (requestId !== treeRequestSeq || projectId !== props.projectId) return;
    pages.value = { [props.rootPath]: page };
  } catch (error) {
    if (requestId !== treeRequestSeq || projectId !== props.projectId) return;
    rootError.value = error instanceof Error ? error.message : String(error);
  } finally {
    if (requestId === treeRequestSeq) loadingRoot.value = false;
  }
}

async function refreshLoaded() {
  const paths = Object.keys(pages.value);
  if (paths.length === 0) return refresh();
  const requestId = ++treeRequestSeq;
  const projectId = props.projectId;
  const refreshed = await Promise.all(paths.map(async (path) => {
    try {
      return [path, await fetchPage(path, undefined, projectId)] as const;
    } catch (error) {
      if (path === props.rootPath) rootError.value = error instanceof Error ? error.message : String(error);
      return null;
    }
  }));
  if (requestId !== treeRequestSeq || projectId !== props.projectId) return;
  const available = refreshed.filter((item): item is NonNullable<typeof item> => item !== null);
  if (available.some(([path]) => path === props.rootPath)) rootError.value = "";
  pages.value = Object.fromEntries(available);
}

async function fetchPage(path: string, cursor?: string, projectId = props.projectId) {
  return fetchProjectDirectory({
    projectId,
    path,
    cursor,
    limit: props.compact ? 200 : 300,
    showHidden: props.showHidden
  });
}

async function toggleDirectory(entry: ProjectFile) {
  if (entry.type !== "folder") return;
  const next = new Set(expanded.value);
  if (next.has(entry.path)) {
    next.delete(entry.path);
    expanded.value = next;
    return;
  }
  next.add(entry.path);
  expanded.value = next;
  if (!pages.value[entry.path]) await loadPath(entry.path);
}

async function loadPath(path: string) {
  const requestId = treeRequestSeq;
  const projectId = props.projectId;
  const loading = new Set(loadingPaths.value);
  loading.add(path);
  loadingPaths.value = loading;
  try {
    const page = await fetchPage(path, undefined, projectId);
    if (requestId !== treeRequestSeq || projectId !== props.projectId) return;
    pages.value = { ...pages.value, [path]: page };
  } catch {
    if (requestId === treeRequestSeq && projectId === props.projectId) {
      const next = new Set(expanded.value);
      next.delete(path);
      expanded.value = next;
    }
  } finally {
    const next = new Set(loadingPaths.value);
    next.delete(path);
    loadingPaths.value = next;
  }
}

async function loadMore(path: string) {
  const page = pages.value[path];
  if (!page?.nextCursor) return;
  const requestId = treeRequestSeq;
  const projectId = props.projectId;
  const cursor = page.nextCursor;
  const next = await fetchPage(path, cursor, projectId);
  if (requestId !== treeRequestSeq || projectId !== props.projectId || pages.value[path]?.nextCursor !== cursor) return;
  pages.value = {
    ...pages.value,
    [path]: { ...next, entries: [...page.entries, ...next.entries] }
  };
}

async function revealSelectedPath() {
  if (!props.foldersOnly) return;
  const selectedPath = normalizeProjectPath(props.selectedPath);
  if (!selectedPath || !pages.value[props.rootPath]) return;
  const requestId = ++treeRequestSeq;
  const projectId = props.projectId;
  const nextPages = { ...pages.value };
  const nextExpanded = new Set(expanded.value);
  let parentPath = normalizeProjectPath(props.rootPath);

  const relative=parentPath&&selectedPath.startsWith(parentPath+"/")?selectedPath.slice(parentPath.length+1):parentPath?"":selectedPath;
  for (const part of relative.split("/").filter(Boolean)) {
    const childPath = [parentPath, part].filter(Boolean).join("/");
    const parentPage = nextPages[parentPath];
    const child = parentPage?.entries.find((entry) => entry.path === childPath && entry.type === "folder");
    if (!child) return;
    nextExpanded.add(childPath);
    if (!nextPages[childPath]) {
      try {
        nextPages[childPath] = await fetchPage(childPath, undefined, projectId);
      } catch {
        return;
      }
      if (requestId !== treeRequestSeq || projectId !== props.projectId) return;
    }
    parentPath = childPath;
  }

  if (requestId !== treeRequestSeq || projectId !== props.projectId) return;
  pages.value = nextPages;
  expanded.value = nextExpanded;
}

function flattenRows(path: string, depth: number): TreeRow[] {
  const page = pages.value[path];
  if (!page) return [];
  const result: TreeRow[] = [];
  for (const entry of page.entries) {
    if (!props.foldersOnly || entry.type === "folder") {
      result.push({ kind: "entry", key: entry.path, depth, entry });
    }
    if (entry.type === "folder" && expanded.value.has(entry.path)) {
      result.push(...flattenRows(entry.path, depth + 1));
    }
  }
  if (page.nextCursor) result.push({ kind: "more", key: `${path}:more:${page.nextCursor}`, depth, parentPath: path });
  return result;
}

function activate(entry: ProjectFile) {
  emit("activate", entry);
  if (entry.type === "file" || entry.type === "symlink") emit("preview", entry);
}

function openEntry(entry: ProjectFile) {
  if (entry.type === "folder") void toggleDirectory(entry);
  else emit("preview", entry);
}

</script>
