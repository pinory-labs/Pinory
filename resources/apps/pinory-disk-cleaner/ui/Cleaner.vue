<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { client } from "./main";

type Risk = "safe" | "review" | "data";
type Rule = { id: string; name: string; description: string; enabled: boolean; builtIn: boolean; version: number; category: string; risk: Risk; condition: { type: string; patterns?: string[]; extensions?: string[]; minBytes?: number }; aiAnalysis: { enabled: boolean; instruction: string } };
type MatchedRule = { id: string; name: string; category: string; risk: Risk; reason: string };
type Finding = { id: string; path: string; name: string; ruleId: string; ruleName: string; category: string; risk: Risk; bytes: number; reason: string; selected: boolean; cleanable: boolean; matchedRules: MatchedRule[]; status?: string; error?: string };
type Category = { name: string; count: number; bytes: number };
type RuleGroup = { id: string; name: string; category: string; risk: Risk; count: number; bytes: number };
type Plan = { id: string; createdAt: string; roots: string[]; findings: Finding[]; totalFindings: number; remainingFindings: number; cleanedFindings: number; totalBytes: number; selectedBytes: number; defaultSelectedCount: number; defaultSelectedBytes: number; cleanableCount: number; cleanableBytes: number; categories: Category[]; ruleGroups: RuleGroup[]; nextOffset: number | null; skipped: number; durationMs: number };
type SelectionMode = "none" | "default" | "all";

const props = defineProps<{ dark: boolean; refreshKey: number }>();
const roots = ref(["C:\\"]); const rules = ref<Rule[]>([]); const plan = ref<Plan | null>(null); const activeTab = ref("scan"); const message = ref(""); const error = ref(""); const customPath = ref("");
const readingCount = ref(0); const scanning = ref(false); const loadingMore = ref(false); const cleaning = ref(false); const cleanProgress = ref({ progress: 0, total: 0, message: "" }); const loading = computed(() => readingCount.value > 0 || scanning.value || loadingMore.value || cleaning.value);
const selectedRuleIds = ref<string[]>([]); const selectionMode = ref<SelectionMode>("default"); const includedFindingIds = ref(new Set<string>()); const excludedFindingIds = ref(new Set<string>()); const categoryFilter = ref("all"); const groupMode = ref<"category" | "directory">("category"); const showCleanDialog = ref(false);
let stateRequest = 0;

const formatBytes = (value: number) => { if (value < 1024) return `${value} B`; if (value < 1024 ** 2) return `${(value / 1024).toFixed(1)} KB`; if (value < 1024 ** 3) return `${(value / 1024 ** 2).toFixed(1)} MB`; return `${(value / 1024 ** 3).toFixed(2)} GB`; };
const riskLabel = (risk: string) => risk === "safe" ? "安全可删" : risk === "review" ? "需确认" : "仅分析";
const ruleTypeLabel = (rule: Rule) => rule.condition.type === "pathContains" ? "路径匹配" : rule.condition.type === "extension" ? "扩展名匹配" : "大文件分析";
const loadedById = computed(() => new Map((plan.value?.findings ?? []).map(item => [item.id, item])));
function baseSelected(item: Finding) { return selectionMode.value === "all" ? item.cleanable : selectionMode.value === "default" ? item.selected : false; }
function isSelected(item: Finding) { return item.cleanable && (includedFindingIds.value.has(item.id) || (baseSelected(item) && !excludedFindingIds.value.has(item.id))); }
const selectionStats = computed(() => {
  const current = loadedById.value; let count = plan.value ? selectionMode.value === "all" ? plan.value.cleanableCount : selectionMode.value === "default" ? plan.value.defaultSelectedCount : 0 : 0;
  let bytes = plan.value ? selectionMode.value === "all" ? plan.value.cleanableBytes : selectionMode.value === "default" ? plan.value.defaultSelectedBytes : 0 : 0;
  for (const id of includedFindingIds.value) { const item = current.get(id); if (item && !baseSelected(item)) { count++; bytes += item.bytes; } }
  for (const id of excludedFindingIds.value) { const item = current.get(id); if (item && baseSelected(item)) { count--; bytes -= item.bytes; } }
  return { count: Math.max(0, count), bytes: Math.max(0, bytes) };
});
const selectedCount = computed(() => selectionStats.value.count); const selectedBytes = computed(() => selectionStats.value.bytes);
const filteredFindings = computed(() => (plan.value?.findings ?? []).filter(item => item.status !== "已清理" && (categoryFilter.value === "all" || item.matchedRules.some(rule => rule.category === categoryFilter.value))));
function categoryGroup(item: Finding) { const categories = [...new Set(item.matchedRules.map(rule => rule.category))]; return categories.length > 1 ? "多规则命中" : categories[0] ?? item.category; }
const displayGroups = computed(() => { const groups = new Map<string, Finding[]>(); for (const item of filteredFindings.value) { const key = groupMode.value === "category" ? categoryGroup(item) : directoryOf(item.path); groups.set(key, [...(groups.get(key) ?? []), item]); } return [...groups.entries()]; });
function directoryOf(path: string) { const normalized = path.replaceAll("\\", "/"); const separator = normalized.lastIndexOf("/"); return separator > 0 ? normalized.slice(0, separator) : normalized; }
function categoryTotal(name: string) { if (name === "多规则命中") return plan.value?.findings.filter(item => item.status !== "已清理" && new Set(item.matchedRules.map(rule => rule.category)).size > 1).length ?? 0; return plan.value?.categories.find(item => item.name === name)?.count ?? 0; }
function resetSelection() { selectionMode.value = "default"; includedFindingIds.value = new Set(); excludedFindingIds.value = new Set(); }
function setSelectionMode(mode: SelectionMode) { selectionMode.value = mode; includedFindingIds.value = new Set(); excludedFindingIds.value = new Set(); }
function toggleFinding(item: Finding) {
  if (!item.cleanable) return;
  const next = !isSelected(item); const included = new Set(includedFindingIds.value); const excluded = new Set(excludedFindingIds.value); const base = baseSelected(item);
  if (next === base) { included.delete(item.id); next ? excluded.delete(item.id) : excluded.add(item.id); } else { excluded.delete(item.id); next ? included.add(item.id) : included.delete(item.id); }
  includedFindingIds.value = included; excludedFindingIds.value = excluded;
}
function addRoot() { const value = customPath.value.trim(); if (value && !roots.value.includes(value)) roots.value.push(value); customPath.value = ""; }
function removeRoot(root: string) { if (roots.value.length > 1) roots.value = roots.value.filter(item => item !== root); }
async function read() {
  const request = ++stateRequest; readingCount.value++; error.value = "";
  try {
    const value = await client.request<any>("cleaner", { action: "read" }); if (request !== stateRequest) return;
    if (!value || !Array.isArray(value.rules) || !Array.isArray(value.plans)) throw new Error("磁盘清理服务返回的数据格式不兼容，请重新加载应用");
    rules.value = value.rules; if (!selectedRuleIds.value.length) selectedRuleIds.value = rules.value.filter((rule: Rule) => rule.enabled).map((rule: Rule) => rule.id);
    const latest = value.plans[0]; if (!latest) { plan.value = null; resetSelection(); return; }
    if (typeof latest.id !== "string") throw new Error("扫描计划数据无效，请重新加载应用");
    const page = await client.request<any>("cleaner", { action: "read", planId: latest.id, offset: 0, limit: 200 }); if (!page?.plan || !Array.isArray(page.plan.findings)) throw new Error("扫描结果分页数据无效，请重新加载应用");
    if (request === stateRequest) { if (plan.value?.id !== page.plan.id) { activeTab.value = "scan"; resetSelection(); } plan.value = page.plan; roots.value = page.plan.roots; }
  } catch (e) { if (request === stateRequest) error.value = e instanceof Error ? e.message : String(e); } finally { readingCount.value = Math.max(0, readingCount.value - 1); }
}
async function scanNow() {
  if (scanning.value || cleaning.value) return;
  const request = ++stateRequest; scanning.value = true; error.value = ""; message.value = "";
  try {
    const summary = await client.request<any>("cleaner", { action: "scan", roots: roots.value, ruleIds: selectedRuleIds.value }); if (!summary?.id) throw new Error("扫描服务未返回计划，请重新加载应用");
    const page = await client.request<any>("cleaner", { action: "read", planId: summary.id, offset: 0, limit: 200 }); if (!page?.plan || !Array.isArray(page.plan.findings)) throw new Error("扫描结果分页数据无效，请重新加载应用");
    if (request === stateRequest) { plan.value = page.plan; resetSelection(); categoryFilter.value = "all"; activeTab.value = "scan"; }
  } catch (e) { error.value = e instanceof Error ? e.message : String(e); } finally { scanning.value = false; }
}
async function loadMore() {
  if (!plan.value || plan.value.nextOffset === null || loadingMore.value || scanning.value || cleaning.value) return;
  const planId = plan.value.id, offset = plan.value.nextOffset; loadingMore.value = true; error.value = "";
  try {
    const page = await client.request<any>("cleaner", { action: "read", planId, offset, limit: 200 }); if (!page?.plan || !Array.isArray(page.plan.findings)) throw new Error("扫描结果分页数据无效，请重新加载应用");
    if (plan.value?.id === planId) {
      const findings = new Map(plan.value.findings.map(item => [item.id, item]));
      for (const item of page.plan.findings) findings.set(item.id, item);
      plan.value = { ...plan.value, ...page.plan, findings: [...findings.values()] };
    }
  } catch (e) { error.value = e instanceof Error ? e.message : String(e); } finally { loadingMore.value = false; }
}
function openCleanDialog() { if (selectedCount.value > 0) showCleanDialog.value = true; }
function closeCleanDialog() { if (!loading.value) showCleanDialog.value = false; }
function unwrapToolValue(value: any): any { let current = value; for (let depth = 0; depth < 2 && current && !Array.isArray(current.results) && current.result && typeof current.result === "object"; depth++) current = current.result; return current; }
function applyCleanStatuses(current: Plan, results: Array<{ id: string; status: string; cleanable?: boolean; selected?: boolean; error?: string }>, summary?: Partial<Plan>) {
  const statuses = new Map(results.map(item => [item.id, item]));
  return { ...current, ...(summary ?? {}), findings: current.findings.map(item => { const result = statuses.get(item.id); if (!result) return item; return result.status === "已清理" ? { ...item, status: result.status, selected: false, cleanable: false, error: undefined } : { ...item, selected: false, cleanable: result.cleanable ?? false, error: result.status }; }) };
}
async function cleanNow() {
  if (!plan.value || selectedCount.value === 0 || cleaning.value) return;
  const planId = plan.value.id, selection = { selectionMode: selectionMode.value, findingIds: [...includedFindingIds.value], excludedFindingIds: [...excludedFindingIds.value] };
  cleaning.value = true; cleanProgress.value = { progress: 0, total: selectedCount.value, message: "正在准备清理" }; error.value = "";
  try {
    const raw = await client.request<any>("cleaner", { action: "clean", planId, ...selection, confirmation: "确认清理" }, { onprogress: value => { cleanProgress.value = { progress: value.progress, total: value.total ?? cleanProgress.value.total, message: value.message ?? "正在清理" }; } });
    const result = unwrapToolValue(raw);
    if (!result || !Array.isArray(result.results)) throw new Error("清理服务返回的数据无效");
    let summary = result.plan;
    if (!summary) {
      try { summary = (await client.request<any>("cleaner", { action: "read", planId, offset: 0, limit: 500 }))?.plan; } catch { /* The clean result is still usable without a refreshed summary. */ }
    }
    if (plan.value?.id === planId) plan.value = applyCleanStatuses(plan.value, result.results, summary);
    const failed = result.results.length - result.results.filter((item: { status: string }) => item.status === "已清理").length;
    message.value = `清理完成：成功 ${result.results.length - failed} 项，释放 ${formatBytes(result.totalBytes)}${failed ? `，失败 ${failed} 项（失败项仍保留在列表）` : ""}`;
    setSelectionMode("none"); showCleanDialog.value = false;
  } catch (e) { error.value = e instanceof Error ? e.message : String(e); } finally { cleaning.value = false; cleanProgress.value = { progress: 0, total: 0, message: "" }; }
}
async function toggle(rule: Rule) { try { const result = await client.request<{ rules: Rule[] }>("cleaner", { action: "toggle_rule", id: rule.id, enabled: !rule.enabled }); rules.value = result.rules; selectedRuleIds.value = rules.value.filter(item => item.enabled).map(item => item.id); } catch (e) { error.value = e instanceof Error ? e.message : String(e); } }
watch(() => props.refreshKey, () => { void read(); });
void read();
</script>
<template>
  <main class="cleaner" :class="{ dark: props.dark }">
    <header class="toolbar"><div><strong>磁盘清理</strong><span class="subtitle">按范围扫描，确认后清理</span></div><div class="toolbar-actions"><span v-if="loading" class="muted">{{ cleaning ? '清理中...' : scanning ? '扫描中...' : loadingMore ? '加载明细中...' : '读取中...' }}</span><button type="button" @click="void read()" title="刷新规则和状态">刷新</button><button class="primary" type="button" :disabled="loading || roots.length === 0" @click="void scanNow()">开始扫描</button></div></header>
    <p v-if="error" class="error" role="alert">{{ error }}</p><p v-if="message" class="success" role="status">{{ message }}</p>
    <div class="layout">
      <aside class="sidebar"><button :class="{ active: activeTab === 'scan' }" type="button" @click="activeTab = 'scan'">扫描结果 <span>{{ plan?.totalFindings ?? 0 }}</span></button><button :class="{ active: activeTab === 'rules' }" type="button" @click="activeTab = 'rules'">清理规则 <span>{{ rules.length }}</span></button><div class="side-note">扫描结果按规则和目录归类。同一文件命中多条规则时只显示一次，并列出全部命中规则。</div></aside>
      <section class="content">
        <template v-if="activeTab === 'scan'">
          <section class="section scope"><div class="section-head"><div><h2>扫描范围</h2><p>默认扫描 C 盘，也可以改为单个目录或多个目录。</p></div><span class="pill">{{ roots.length }} 个范围</span></div><div class="root-list"><div v-for="root in roots" :key="root" class="root-row"><code>{{ root }}</code><button v-if="roots.length > 1" type="button" title="移除范围" @click="removeRoot(root)">移除</button></div><form class="add-root" @submit.prevent="addRoot"><input v-model="customPath" placeholder="例如 D:\Downloads 或 C:\Users\你\AppData" /><button type="submit">添加目录</button></form></div></section>
          <section v-if="plan" class="section results">
            <div class="section-head"><div><h2>扫描计划</h2><p>{{ plan.createdAt }} · {{ plan.durationMs }} ms · 跳过 {{ plan.skipped }} 项 · 已加载 {{ plan.findings.length }} / {{ plan.totalFindings }} 项 · 已清理 {{ plan.cleanedFindings }} 项</p></div><div class="summary"><strong>{{ formatBytes(selectedBytes) }}</strong><span>已选择 {{ selectedCount }} / {{ plan.cleanableCount }} 项可清理内容</span></div></div>
            <div class="stat-grid"><div class="stat"><span>发现文件</span><strong>{{ plan.totalFindings }}</strong><small>{{ formatBytes(plan.totalBytes) }}</small></div><div class="stat"><span>可清理</span><strong>{{ plan.cleanableCount }}</strong><small>{{ formatBytes(plan.cleanableBytes) }}</small></div><div class="stat"><span>默认安全项</span><strong>{{ plan.defaultSelectedCount }}</strong><small>{{ formatBytes(plan.defaultSelectedBytes) }}</small></div></div>
            <div class="category-strip"><button :class="{ active: categoryFilter === 'all' }" type="button" @click="categoryFilter = 'all'">全部 <span>{{ plan.remainingFindings }}</span></button><button v-for="category in plan.categories" :key="category.name" :class="{ active: categoryFilter === category.name }" type="button" @click="categoryFilter = category.name">{{ category.name }} <span>{{ category.count }}</span></button></div>
            <div class="selection-panel"><div><strong>选择清理范围</strong><p>选择作用于整个扫描计划，不受当前分页限制。</p></div><div class="selection-actions"><button :class="{ active: selectionMode === 'default' }" type="button" @click="setSelectionMode('default')">安全项</button><button :class="{ active: selectionMode === 'all' }" type="button" @click="setSelectionMode('all')">全选可清理项</button><button :class="{ active: selectionMode === 'none' }" type="button" @click="setSelectionMode('none')">全部取消</button></div></div>
            <div class="results-toolbar"><div class="view-switch"><span>明细分组</span><button :class="{ active: groupMode === 'category' }" type="button" @click="groupMode = 'category'">按规则</button><button :class="{ active: groupMode === 'directory' }" type="button" @click="groupMode = 'directory'">按目录</button></div><span class="muted">当前显示已加载明细，选择仍覆盖整个计划</span></div>
            <div v-if="cleaning" class="progress-panel"><div class="progress-copy"><strong>{{ cleanProgress.message || '正在清理' }}</strong><span>{{ cleanProgress.total ? `${cleanProgress.progress} / ${cleanProgress.total}` : '准备中' }}</span></div><progress :value="cleanProgress.progress" :max="cleanProgress.total || 1"></progress></div>
            <div v-if="plan.remainingFindings === 0" class="empty">{{ plan.cleanedFindings ? '所选文件已处理完成。' : '在选定范围内没有命中当前规则的文件。' }}</div>
            <div v-for="[group, items] in displayGroups" :key="group" class="group"><div class="group-head"><div><strong>{{ group }}</strong><span>{{ groupMode === 'category' ? `${categoryTotal(group)} 项` : `${items.length} 项已加载` }} · {{ formatBytes(items.reduce((sum, item) => sum + item.bytes, 0)) }}</span></div></div><label v-for="item in items" :key="item.id" class="finding" :class="{ disabled: !item.cleanable }"><input :checked="isSelected(item)" type="checkbox" :disabled="!item.cleanable" @change="toggleFinding(item)" /><span class="finding-main"><strong>{{ item.name }}</strong><small>{{ item.path }}</small><span class="rule-tags"><b v-for="matchedRule in item.matchedRules" :key="matchedRule.id">{{ matchedRule.name }}</b></span><em :class="{ 'finding-error': item.error }">{{ item.error || item.reason }}</em></span><span class="finding-meta"><b :class="`risk-${item.risk}`">{{ riskLabel(item.risk) }}</b><span>{{ formatBytes(item.bytes) }}</span></span></label></div>
            <div v-if="!displayGroups.length && plan.findings.length" class="empty">当前分类没有已加载的明细，请切换分类或继续加载。</div><button v-if="plan.nextOffset !== null" class="load-more" type="button" :disabled="loadingMore || scanning || cleaning" @click="void loadMore()">{{ loadingMore ? '正在加载...' : `加载更多明细（${plan.totalFindings - plan.findings.length} 项）` }}</button>
            <div v-if="plan.findings.length" class="clean-bar"><span>已选择 {{ selectedCount }} 项 · {{ formatBytes(selectedBytes) }}</span><button class="danger" type="button" :disabled="loading || selectedCount === 0" @click="openCleanDialog">清理已选择</button></div>
          </section>
          <div v-else class="empty large">选择范围并开始扫描。扫描结果会按规则和目录分类显示。</div>
        </template>
        <template v-else><section class="section"><div class="section-head"><div><h2>清理规则</h2><p>每条规则同时包含确定性条件和 AI 分析说明；AI 发现不会自动获得删除权限。</p></div></div><div class="rule-list"><div v-for="rule in rules" :key="rule.id" class="rule-row"><div class="rule-title"><strong>{{ rule.name }}</strong><span :class="{ builtin: rule.builtIn }">{{ rule.builtIn ? '内置' : '自定义' }}</span><small>v{{ rule.version }} · {{ ruleTypeLabel(rule) }}</small></div><p>{{ rule.description }}</p><div class="rule-meta"><span>{{ rule.category }}</span><b :class="`risk-${rule.risk}`">{{ riskLabel(rule.risk) }}</b><button type="button" @click="toggle(rule)">{{ rule.enabled ? '已启用' : '已停用' }}</button></div><p v-if="rule.aiAnalysis.enabled" class="ai-note">AI 分析：{{ rule.aiAnalysis.instruction }}</p></div></div></section></template>
      </section>
    </div>
    <div v-if="showCleanDialog" class="modal-backdrop" role="presentation" @click.self="closeCleanDialog"><section class="confirm-modal" role="dialog" aria-modal="true" aria-labelledby="clean-confirm-title"><h2 id="clean-confirm-title">{{ cleaning ? '正在清理' : '确认清理' }}</h2><p>将清理扫描计划中已选择的 <strong>{{ selectedCount }}</strong> 项内容，释放约 <strong>{{ formatBytes(selectedBytes) }}</strong>。</p><div v-if="cleaning" class="progress-panel"><div class="progress-copy"><strong>{{ cleanProgress.message || '正在准备清理' }}</strong><span>{{ cleanProgress.total ? `${cleanProgress.progress} / ${cleanProgress.total}` : '准备中' }}</span></div><progress :value="cleanProgress.progress" :max="cleanProgress.total || 1"></progress></div><p v-else class="modal-note">删除后无法通过磁盘清理应用撤销，请确认这些文件可以移除。</p><p v-if="error" class="error" role="alert">{{ error }}</p><div class="modal-actions"><button type="button" :disabled="cleaning" @click="closeCleanDialog">取消</button><button class="danger" type="button" :disabled="cleaning" @click="void cleanNow()">{{ cleaning ? '清理中...' : '确认清理' }}</button></div></section></div>
  </main>
</template>
