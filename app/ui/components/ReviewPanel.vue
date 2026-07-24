<template>
  <section class="review-panel" aria-label="Git 工作区审核">
    <header class="review-panel-head">
      <span>
        <strong>工作区改动</strong>
        <em v-if="summary?.repository && summary.files.length > 0">{{ summary.files.length }} 个 · <b>+{{ summary.additions }}</b> <i>-{{ summary.deletions }}</i></em>
      </span>
      <button type="button" title="刷新 Git 改动" aria-label="刷新 Git 改动" :disabled="loading" @click="emit('refresh')">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M20 6v5h-5"></path>
          <path d="M4 18v-5h5"></path>
          <path d="M18.5 9A7 7 0 0 0 6 6.5L4 11"></path>
          <path d="M5.5 15A7 7 0 0 0 18 17.5l2-4.5"></path>
        </svg>
      </button>
    </header>

    <div v-if="loading && !summary" class="review-panel-empty">正在读取 Git 状态...</div>
    <div v-else-if="error" class="review-panel-empty error">{{ error }}</div>
    <div v-else-if="summary && !summary.repository" class="review-panel-empty">
      {{ summary.error || '当前工作目录不是 Git 仓库。' }}
    </div>
    <div v-else-if="summary && summary.files.length === 0" class="review-panel-empty">工作区没有未提交改动。</div>

    <template v-else-if="summary">
      <div class="review-actions">
        <button v-if="hasUnstaged" type="button" title="全部暂存" :disabled="mutating" @click="void runAction('stage')">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5m-5 5 5-5 5 5"></path></svg>
          <span>全部暂存</span>
        </button>
        <button v-if="hasStaged" type="button" title="全部取消暂存" :disabled="mutating" @click="void runAction('unstage')">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14m5-5-5 5-5-5"></path></svg>
          <span>取消暂存</span>
        </button>
        <button class="danger" type="button" title="放弃全部改动" :disabled="mutating" @click="void runAction('revert')">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 7 4 12l5 5"></path><path d="M20 17a7 7 0 0 0-7-7H4"></path></svg>
          <span>全部放弃</span>
        </button>
      </div>

      <div class="review-file-list">
        <div v-for="file in summary.files" :key="file.path" class="review-file-row" :class="{ selected: selectedPath === file.path }">
          <button class="review-file-main" type="button" @click="void selectFile(file)">
            <span class="review-file-status" :data-status="file.status">{{ statusShort(file.status) }}</span>
            <span class="review-file-path" :title="file.path">{{ file.path }}</span>
            <span v-if="file.binary" class="review-file-binary">BIN</span>
            <span v-else class="review-file-stats"><b v-if="file.additions">+{{ file.additions }}</b><i v-if="file.deletions">-{{ file.deletions }}</i></span>
          </button>
          <span class="review-file-actions">
            <button v-if="file.unstaged" type="button" title="暂存文件" :disabled="mutating" @click="void runAction('stage', file.path)">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5m-5 5 5-5 5 5"></path></svg>
            </button>
            <button v-if="file.staged" type="button" title="取消暂存" :disabled="mutating" @click="void runAction('unstage', file.path)">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14m5-5-5 5-5-5"></path></svg>
            </button>
            <button class="danger" type="button" title="放弃文件改动" :disabled="mutating" @click="void runAction('revert', file.path)">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 7 4 12l5 5"></path><path d="M20 17a7 7 0 0 0-7-7H4"></path></svg>
            </button>
          </span>
        </div>
      </div>

      <div class="review-diff">
        <header v-if="selectedPath">
          <strong :title="selectedPath">{{ selectedPath }}</strong>
          <span v-if="diff?.truncated">已截断</span>
        </header>
        <div v-if="diffLoading" class="review-diff-empty">正在读取差异...</div>
        <div v-else-if="diffError" class="review-diff-empty error">{{ diffError }}</div>
        <pre v-else-if="diff"><code><span v-for="(line, index) in diffLines" :key="index" :class="diffLineClass(line)">{{ line || ' ' }}</span></code></pre>
        <div v-else class="review-diff-empty">选择文件查看差异。</div>
      </div>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { GitReviewFile, GitReviewFileStatus, GitReviewSummary } from "../app/types";

type GitReviewDiff = { path: string; content: string; truncated: boolean };
type GitReviewAction = "stage" | "unstage" | "revert";

const props = defineProps<{
  projectId: string;
  summary: GitReviewSummary | null;
  loading: boolean;
  error: string;
}>();
const emit = defineEmits<{
  refresh: [];
  updated: [summary: GitReviewSummary];
}>();
const selectedPath = ref("");
const diff = ref<GitReviewDiff | null>(null);
const diffLoading = ref(false);
const diffError = ref("");
const mutating = ref(false);
let diffRequest = 0;

const hasStaged = computed(() => props.summary?.files.some((file) => file.staged) ?? false);
const hasUnstaged = computed(() => props.summary?.files.some((file) => file.unstaged) ?? false);
const diffLines = computed(() => diff.value?.content.split("\n") ?? []);

watch(() => props.projectId, () => resetSelection());
watch(() => props.summary, (summary) => {
  if (selectedPath.value && !summary?.files.some((file) => file.path === selectedPath.value)) resetSelection();
});

async function selectFile(file: GitReviewFile) {
  selectedPath.value = file.path;
  diff.value = null;
  diffError.value = "";
  diffLoading.value = true;
  const request = ++diffRequest;
  try {
    const response = await fetch(`/api/review/diff?projectId=${encodeURIComponent(props.projectId)}&path=${encodeURIComponent(file.path)}`);
    const data = await response.json() as GitReviewDiff & { error?: string };
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    if (request === diffRequest) diff.value = data;
  } catch (error) {
    if (request === diffRequest) diffError.value = error instanceof Error ? error.message : String(error);
  } finally {
    if (request === diffRequest) diffLoading.value = false;
  }
}

async function runAction(action: GitReviewAction, path?: string) {
  if (action === "revert") {
    const target = path ? `“${path}”` : "全部工作区改动";
    if (!window.confirm(`确定放弃${target}吗？此操作无法撤销。`)) return;
  }
  mutating.value = true;
  diffError.value = "";
  try {
    const response = await fetch("/api/review/action", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId: props.projectId, action, ...(path ? { path } : {}) })
    });
    const data = await response.json() as GitReviewSummary & { error?: string };
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    emit("updated", data);
    const selected = selectedPath.value && data.files.find((file) => file.path === selectedPath.value);
    if (selected) await selectFile(selected);
    else resetSelection();
  } catch (error) {
    diffError.value = error instanceof Error ? error.message : String(error);
  } finally {
    mutating.value = false;
  }
}

function resetSelection() {
  diffRequest += 1;
  selectedPath.value = "";
  diff.value = null;
  diffLoading.value = false;
  diffError.value = "";
}

function statusShort(status: GitReviewFileStatus): string {
  return ({ modified: "M", added: "A", deleted: "D", renamed: "R", untracked: "U", conflicted: "!" })[status];
}

function diffLineClass(line: string): string {
  if (line.startsWith("@@")) return "hunk";
  if (line.startsWith("+") && !line.startsWith("+++")) return "added";
  if (line.startsWith("-") && !line.startsWith("---")) return "removed";
  if (line.startsWith("diff ") || line.startsWith("index ") || line.startsWith("# ")) return "meta";
  return "";
}
</script>
