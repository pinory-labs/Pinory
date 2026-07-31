<template>
  <section class="review-panel" aria-label="文件改动审核">
    <header class="review-panel-head">
      <span>
        <strong>改动审核</strong>
        <em v-if="activeFiles.length > 0">
          {{ activeFiles.length }} 个 · <b>+{{ activeAdditions }}</b> <i>-{{ activeDeletions }}</i>
        </em>
      </span>
      <button type="button" title="刷新改动" aria-label="刷新改动" :disabled="loading" @click="emit('refresh')">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M20 6v5h-5"></path>
          <path d="M4 18v-5h5"></path>
          <path d="M18.5 9A7 7 0 0 0 6 6.5L4 11"></path>
          <path d="M5.5 15A7 7 0 0 0 18 17.5l2-4.5"></path>
        </svg>
      </button>
    </header>

    <div v-if="summary" class="review-mode-switch" role="tablist" aria-label="审核范围">
      <button type="button" role="tab" :aria-selected="mode === 'turn'" :class="{ active: mode === 'turn' }" @click="setMode('turn')">
        本轮 <span>{{ summary.turn?.files.length ?? 0 }}</span>
      </button>
      <button
        v-if="summary.repository"
        type="button"
        role="tab"
        :aria-selected="mode === 'git'"
        :class="{ active: mode === 'git' }"
        @click="setMode('git')"
      >
        工作区 <span>{{ summary.files.length }}</span>
      </button>
    </div>

    <div v-if="loading && !summary" class="review-panel-empty">正在读取改动...</div>
    <div v-else-if="error" class="review-panel-empty error">{{ error }}</div>
    <div v-else-if="mode === 'turn' && summary?.turn?.error" class="review-panel-empty error">{{ summary.turn.error }}</div>
    <div v-else-if="mode === 'turn' && activeFiles.length === 0" class="review-panel-empty">
      {{ summary?.repository ? '最近一轮没有可识别的 edit/write 修改。' : '最近一轮没有可识别的 edit/write 修改，当前目录也不是 Git 仓库。' }}
    </div>
    <div v-else-if="mode === 'git' && activeFiles.length === 0" class="review-panel-empty">Git 工作区没有未提交改动。</div>

    <template v-else-if="summary">
      <div v-if="mode === 'turn' && summary.turn.truncated" class="review-notice">会话末尾过大，本轮改动列表可能不完整。</div>

      <div v-if="mode === 'git'" class="review-actions">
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
        <template v-if="mode === 'turn'">
          <div
            v-for="file in turnFiles"
            :key="file.path"
            class="review-file-row"
            :class="{ selected: selectedPath === file.path }"
          >
            <button class="review-file-main" type="button" @click="void selectTurnFile(file)">
              <span class="review-file-status" :data-status="file.operation">{{ turnStatusShort(file.operation) }}</span>
              <span class="review-file-path" :title="file.path">{{ file.path }}</span>
              <span class="review-file-stats"><b v-if="file.additions">+{{ file.additions }}</b><i v-if="file.deletions">-{{ file.deletions }}</i></span>
            </button>
          </div>
        </template>

        <template v-else>
          <div
            v-for="file in gitFiles"
            :key="file.path"
            class="review-file-row"
            :class="{ selected: selectedPath === file.path }"
          >
            <button class="review-file-main" type="button" @click="void selectGitFile(file)">
              <span class="review-file-status" :data-status="file.status">{{ gitStatusShort(file.status) }}</span>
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
        </template>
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
import type { GitReviewFile, GitReviewFileStatus, GitReviewSummary, TurnReviewFile } from "../app/types";

type GitReviewDiff = { path: string; content: string; truncated: boolean };
type GitReviewAction = "stage" | "unstage" | "revert";
type ReviewMode = "turn" | "git";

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
const mode = ref<ReviewMode>("turn");
const selectedPath = ref("");
const diff = ref<GitReviewDiff | null>(null);
const diffLoading = ref(false);
const diffError = ref("");
const mutating = ref(false);
let diffRequest = 0;

const turnFiles = computed(() => props.summary?.turn?.files ?? []);
const gitFiles = computed(() => props.summary?.files ?? []);
const activeFiles = computed(() => mode.value === "turn" ? turnFiles.value : gitFiles.value);
const activeAdditions = computed(() => mode.value === "turn" ? props.summary?.turn?.additions ?? 0 : props.summary?.additions ?? 0);
const activeDeletions = computed(() => mode.value === "turn" ? props.summary?.turn?.deletions ?? 0 : props.summary?.deletions ?? 0);
const hasStaged = computed(() => gitFiles.value.some((file) => file.staged));
const hasUnstaged = computed(() => gitFiles.value.some((file) => file.unstaged));
const diffLines = computed(() => diff.value?.content.split("\n") ?? []);

watch(() => props.projectId, () => {
  mode.value = "turn";
  resetSelection();
});
watch(() => props.summary?.turn?.sessionId, () => {
  mode.value = "turn";
  resetSelection();
});
watch(() => props.summary, (summary) => {
  if (mode.value === "git" && !summary?.repository) mode.value = "turn";
  if (selectedPath.value && !activeFiles.value.some((file) => file.path === selectedPath.value)) resetSelection();
});

function setMode(nextMode: ReviewMode) {
  if (mode.value === nextMode) return;
  mode.value = nextMode;
  resetSelection();
}

async function selectTurnFile(file: TurnReviewFile) {
  const sessionId = props.summary?.turn?.sessionId ?? "";
  if (!sessionId) return;
  await selectFile(file.path, `/api/review/turn-diff?projectId=${encodeURIComponent(props.projectId)}&sessionId=${encodeURIComponent(sessionId)}&path=${encodeURIComponent(file.path)}`);
}

async function selectGitFile(file: GitReviewFile) {
  await selectFile(file.path, `/api/review/diff?projectId=${encodeURIComponent(props.projectId)}&path=${encodeURIComponent(file.path)}`);
}

async function selectFile(path: string, url: string) {
  selectedPath.value = path;
  diff.value = null;
  diffError.value = "";
  diffLoading.value = true;
  const request = ++diffRequest;
  try {
    const response = await fetch(url);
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
    const data = await response.json() as Omit<GitReviewSummary, "turn"> & { error?: string };
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    emit("updated", { ...data, turn: props.summary?.turn ?? { sessionId: "", files: [], additions: 0, deletions: 0, truncated: false } });
    const selected = selectedPath.value && data.files.find((file) => file.path === selectedPath.value);
    if (selected) await selectGitFile(selected);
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

function gitStatusShort(status: GitReviewFileStatus): string {
  return ({ modified: "M", added: "A", deleted: "D", renamed: "R", untracked: "U", conflicted: "!" })[status];
}

function turnStatusShort(operation: TurnReviewFile["operation"]): string {
  return ({ edited: "E", written: "W", mixed: "M" })[operation];
}

function diffLineClass(line: string): string {
  if (line.startsWith("@@")) return "hunk";
  if (line.startsWith("+") && !line.startsWith("+++")) return "added";
  if (line.startsWith("-") && !line.startsWith("---")) return "removed";
  if (line.startsWith("diff ") || line.startsWith("index ") || line.startsWith("# ")) return "meta";
  return "";
}
</script>
