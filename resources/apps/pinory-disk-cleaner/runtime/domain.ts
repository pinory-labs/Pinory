import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { dirname, extname, join, normalize, resolve } from "node:path";
import { randomUUID } from "node:crypto";

type Risk = "safe" | "review" | "data";
export type Rule = {
  id: string; name: string; description: string; enabled: boolean; builtIn: boolean; version: number;
  category: string; risk: Risk; condition: { type: string; patterns?: string[]; extensions?: string[]; minBytes?: number };
  aiAnalysis: { enabled: boolean; instruction: string };
};
export type MatchedRule = { id: string; name: string; category: string; risk: Risk; reason: string };
export type Finding = { id: string; path: string; name: string; ruleId: string; ruleName: string; category: string; risk: Risk; bytes: number; kind: "file" | "directory"; reason: string; selected: boolean; cleanable: boolean; matchedRules: MatchedRule[]; status?: string; error?: string };
export type ScanPlan = { id: string; createdAt: string; roots: string[]; findings: Finding[]; skipped: number; durationMs: number };
export type ScanPlanSummary = Omit<ScanPlan, "findings"> & { totalFindings: number; remainingFindings: number; cleanedFindings: number; totalBytes: number; selectedBytes: number; defaultSelectedCount: number; defaultSelectedBytes: number; cleanableCount: number; cleanableBytes: number; categories: Array<{ name: string; count: number; bytes: number }>; ruleGroups: Array<{ id: string; name: string; category: string; risk: Risk; count: number; bytes: number }> };

type Store = { customRules: Rule[]; builtinRuleStates?: Record<string, boolean>; plans: ScanPlan[]; cleanLog: Array<{ at: string; path: string; bytes: number; status: string }> };
type StoreCacheEntry = { size: number; modifiedAt: number; store: Store };
const storeCache = new Map<string, StoreCacheEntry>();

const BUILTIN_RULES: Rule[] = [
  { id: "builtin.windows-temp", name: "Windows 临时文件", description: "应用和系统生成的临时文件，通常可安全清理。", enabled: true, builtIn: true, version: 1, category: "临时文件", risk: "safe", condition: { type: "pathContains", patterns: ["\\appdata\\local\\temp", "\\windows\\temp", "/appdata/local/temp", "/tmp"] }, aiAnalysis: { enabled: false, instruction: "" } },
  { id: "builtin.browser-cache", name: "浏览器缓存", description: "Edge、Chrome、Firefox 等浏览器缓存和代码缓存。", enabled: true, builtIn: true, version: 1, category: "浏览器缓存", risk: "safe", condition: { type: "pathContains", patterns: ["\\cache", "\\code cache", "\\gpu cache", "/cache", "/code cache", "/gpu cache"] }, aiAnalysis: { enabled: false, instruction: "" } },
  { id: "builtin.crash-dumps", name: "崩溃转储", description: "程序崩溃后留下的转储文件，不影响已安装程序运行。", enabled: true, builtIn: true, version: 1, category: "诊断文件", risk: "safe", condition: { type: "extension", extensions: [".dmp", ".hdmp"] }, aiAnalysis: { enabled: false, instruction: "" } },
  { id: "builtin.logs", name: "旧日志文件", description: "常见应用日志和安装日志，清理前需要确认。", enabled: true, builtIn: true, version: 1, category: "日志", risk: "review", condition: { type: "extension", extensions: [".log", ".old", ".etl"] }, aiAnalysis: { enabled: true, instruction: "判断日志是否仍被近期运行的程序使用，不能仅凭文件大小删除。" } },
  { id: "builtin.package-caches", name: "开发工具缓存", description: "npm、pnpm、pip 等包管理器缓存，清理后可能需要重新下载。", enabled: true, builtIn: true, version: 1, category: "开发缓存", risk: "review", condition: { type: "pathContains", patterns: ["\\npm-cache", "\\pnpm-store", "\\pip\\cache", "/npm-cache", "/pnpm-store", "/pip/cache"] }, aiAnalysis: { enabled: false, instruction: "" } },
  { id: "builtin.large-unknown", name: "AI 待分析大文件", description: "内置规则未覆盖且体积较大的文件，只提供分析线索，不自动删除。", enabled: true, builtIn: true, version: 1, category: "AI 待分析", risk: "data", condition: { type: "largeUnknown", minBytes: 250 * 1024 * 1024 }, aiAnalysis: { enabled: true, instruction: "结合路径、扩展名和最近修改时间判断用途；用户确认前不得建议删除。" } }
];

function storePath(dataDir: string) { return join(dataDir, "disk-cleaner.json"); }
function emptyStore(): Store { return { customRules: [], plans: [], cleanLog: [] }; }
const riskOrder: Record<Risk, number> = { safe: 0, review: 1, data: 2 };
function highestRisk(values: Risk[]): Risk { return values.reduce((highest, value) => riskOrder[value] > riskOrder[highest] ? value : highest, "safe" as Risk); }
function normalizeFinding(value: Partial<Finding> & { ruleId?: string; ruleName?: string; category?: string; risk?: Risk; reason?: string }): Finding {
  const matchedRules = Array.isArray(value.matchedRules) && value.matchedRules.length ? value.matchedRules : [{ id: value.ruleId ?? "unknown", name: value.ruleName ?? "未知规则", category: value.category ?? "未分类", risk: value.risk ?? "review", reason: value.reason ?? "" }];
  const risk = highestRisk(matchedRules.map(rule => rule.risk));
  return { ...value, id: value.id ?? randomUUID(), path: value.path ?? "", name: value.name ?? "", ruleId: matchedRules[0].id, ruleName: matchedRules[0].name, category: matchedRules[0].category, risk, bytes: value.bytes ?? 0, kind: value.kind ?? "file", reason: value.reason ?? matchedRules.map(rule => rule.reason).join("；"), selected: risk === "safe", cleanable: risk !== "data", matchedRules };
}
export function readStore(dataDir: string): Store {
  const file = storePath(dataDir);
  let info;
  try { info = statSync(file); } catch { storeCache.delete(file); return emptyStore(); }
  const cached = storeCache.get(file);
  if (cached && cached.size === info.size && cached.modifiedAt === info.mtimeMs) {
    storeCache.delete(file); storeCache.set(file, cached);
    return cached.store;
  }
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    const store = { ...emptyStore(), ...parsed } as Store;
    store.plans = (store.plans ?? []).map(plan => ({ ...plan, findings: (plan.findings ?? []).map(normalizeFinding) }));
    storeCache.set(file, { size: info.size, modifiedAt: info.mtimeMs, store });
    while (storeCache.size > 3) storeCache.delete(storeCache.keys().next().value!);
    return store;
  } catch { return emptyStore(); }
}
function saveStore(dataDir: string, store: Store) {
  const file = storePath(dataDir);
  mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify(store, null, 2));
  const info = statSync(file);
  storeCache.set(file, { size: info.size, modifiedAt: info.mtimeMs, store });
  while (storeCache.size > 3) storeCache.delete(storeCache.keys().next().value!);
}
export function rules(dataDir: string) {
  const store = readStore(dataDir);
  return [...BUILTIN_RULES.map(rule => ({ ...rule, enabled: store.builtinRuleStates?.[rule.id] ?? rule.enabled })), ...store.customRules];
}

function normalized(value: string) { return normalize(value).replaceAll("/", "\\").toLowerCase(); }
function inRoot(candidate: string, root: string) {
  const c = normalized(resolve(candidate)); const r = normalized(resolve(root));
  return c === r || c.startsWith(r.endsWith("\\") ? r : r + "\\");
}
function ruleMatches(rule: Rule, filePath: string, bytes: number) {
  const value = normalized(filePath); const condition = rule.condition;
  if (condition.type === "pathContains" && !(condition.patterns ?? []).some(pattern => value.includes(normalized(pattern)))) return false;
  if (condition.type === "extension" && !(condition.extensions ?? []).map(extension => extension.toLowerCase()).includes(extname(value))) return false;
  if (condition.type === "largeUnknown" && bytes < (condition.minBytes ?? 0)) return false;
  return true;
}
const PROTECTED_DIRECTORY_MARKERS = [
  "\\system volume information", "\\$recycle.bin", "\\windows\\winsxs", "\\windows\\servicing", "\\windows\\system32",
  "\\windows\\syswow64", "\\windows\\systemapps", "\\windows\\assembly", "\\windows\\softwaredistribution",
  "\\windows\\logs", "\\windows\\resources", "\\program files\\windowsapps", "\\programdata\\packages",
  "\\programdata\\microsoft\\windows\\apprepository"
];
function protectedPath(path: string) { const lower = normalized(path); return PROTECTED_DIRECTORY_MARKERS.some(marker => lower.includes(marker)); }
function safeDirectory(path: string) {
  return !protectedPath(path);
}
function deletionFailure(error: unknown) {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "EBUSY" || code === "ETXTBSY") return "文件正在使用，请关闭相关程序后重试";
  if (code === "EPERM" || code === "EACCES") return "权限不足或文件受系统保护";
  if (code === "ENOENT") return "文件已不存在，可能已被其他程序清理";
  return error instanceof Error ? error.message : String(error);
}

export function scan(dataDir: string, roots: string[], selectedRuleIds?: string[]): ScanPlan {
  const started = Date.now(); const cleanRoots = [...new Set(roots.map(root => resolve(root.trim())).filter(Boolean))];
  if (!cleanRoots.length || cleanRoots.length > 20) throw new Error("请至少选择一个目录，最多选择 20 个目录");
  const enabled = rules(dataDir).filter(rule => rule.enabled && (!selectedRuleIds?.length || selectedRuleIds.includes(rule.id)));
  const matchesByPath = new Map<string, { path: string; name: string; bytes: number; kind: "file"; matches: MatchedRule[] }>(); let skipped = 0; let visited = 0;
  const visit = (path: string, depth: number) => {
    if (visited++ > 50000 || depth > 24 || !safeDirectory(path)) { skipped++; return; }
    let entries; try { entries = readdirSync(path, { withFileTypes: true }); } catch { skipped++; return; }
    for (const entry of entries) {
      if (visited > 50000) { skipped++; break; }
      const full = join(path, entry.name);
      let info; try { info = lstatSync(full); } catch { skipped++; continue; }
      if (info.isSymbolicLink()) { skipped++; continue; }
      if (entry.isDirectory()) { visit(full, depth + 1); continue; }
      if (!entry.isFile()) continue;
      const bytes = info.size;
      const directMatches = enabled.filter(rule => rule.id !== "builtin.large-unknown" && ruleMatches(rule, full, bytes));
      const matches = directMatches.length ? directMatches : enabled.filter(rule => rule.id === "builtin.large-unknown" && ruleMatches(rule, full, bytes));
      if (!matches.length) continue;
      const key = normalized(full); const matchedRules = matches.map(rule => ({ id: rule.id, name: rule.name, category: rule.category, risk: rule.risk, reason: rule.description }));
      const existing = matchesByPath.get(key);
      if (existing) { for (const rule of matchedRules) if (!existing.matches.some(item => item.id === rule.id)) existing.matches.push(rule); }
      else matchesByPath.set(key, { path: full, name: entry.name, bytes, kind: "file", matches: matchedRules });
    }
  };
  for (const root of cleanRoots) { try { if (existsSync(root) && statSync(root).isDirectory()) visit(root, 0); else skipped++; } catch { skipped++; } }
  const findings: Finding[] = [...matchesByPath.values()].map(item => {
    const risk = highestRisk(item.matches.map(rule => rule.risk));
    return { id: randomUUID(), path: item.path, name: item.name, ruleId: item.matches[0].id, ruleName: item.matches[0].name, category: item.matches[0].category, risk, bytes: item.bytes, kind: item.kind, reason: item.matches.map(rule => rule.reason).join("；"), selected: risk === "safe", cleanable: risk !== "data", matchedRules: item.matches };
  }).sort((left, right) => left.category.localeCompare(right.category) || normalized(left.path).localeCompare(normalized(right.path)));
  const plan = { id: randomUUID(), createdAt: new Date().toISOString(), roots: cleanRoots, findings, skipped, durationMs: Date.now() - started };
  const store = readStore(dataDir); store.plans = [plan, ...store.plans.filter(item => item.id !== plan.id)].slice(0, 10); saveStore(dataDir, store); return plan;
}

export function summarizePlan(plan: ScanPlan): ScanPlanSummary {
  const categories = new Map<string, { name: string; count: number; bytes: number }>();
  const ruleGroups = new Map<string, { id: string; name: string; category: string; risk: Risk; count: number; bytes: number }>();
  for (const finding of plan.findings) {
    if (finding.status === "已清理") continue;
    const categoryNames = new Set(finding.matchedRules.map(rule => rule.category));
    for (const name of categoryNames) { const group = categories.get(name) ?? { name, count: 0, bytes: 0 }; group.count++; group.bytes += finding.bytes; categories.set(name, group); }
    for (const rule of finding.matchedRules) { const group = ruleGroups.get(rule.id) ?? { id: rule.id, name: rule.name, category: rule.category, risk: rule.risk, count: 0, bytes: 0 }; group.count++; group.bytes += finding.bytes; ruleGroups.set(rule.id, group); }
  }
  const active = plan.findings.filter(item => item.status !== "已清理");
  const defaultSelected = active.filter(item => item.selected), cleanable = active.filter(item => item.cleanable);
  const defaultSelectedBytes = defaultSelected.reduce((sum, item) => sum + item.bytes, 0), cleanableBytes = cleanable.reduce((sum, item) => sum + item.bytes, 0);
  return { id: plan.id, createdAt: plan.createdAt, roots: plan.roots, skipped: plan.skipped, durationMs: plan.durationMs,
    totalFindings: plan.findings.length, remainingFindings: active.length, cleanedFindings: plan.findings.length - active.length,
    totalBytes: plan.findings.reduce((sum, item) => sum + item.bytes, 0), selectedBytes: defaultSelectedBytes,
    defaultSelectedCount: defaultSelected.length, defaultSelectedBytes, cleanableCount: cleanable.length, cleanableBytes,
    categories: [...categories.values()].sort((left, right) => right.bytes - left.bytes), ruleGroups: [...ruleGroups.values()].sort((left, right) => right.bytes - left.bytes) };
}

export function readState(dataDir: string, options: { planId?: string; offset?: number; limit?: number } = {}) {
  const store = readStore(dataDir);
  const plan = options.planId ? store.plans.find(item => item.id === options.planId) : undefined;
  if (options.planId && !plan) throw new Error("扫描计划已过期，请重新扫描");
  const offset = options.offset ?? 0, limit = options.limit ?? 200;
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw new Error("扫描结果分页参数无效");
  const end = plan ? Math.min(offset + limit, plan.findings.length) : 0;
  return { rules: rules(dataDir), plans: store.plans.map(summarizePlan), cleanLog: store.cleanLog.slice(0, 50),
    ...(plan ? { plan: { ...summarizePlan(plan), offset, limit, nextOffset: end < plan.findings.length ? end : null, findings: plan.findings.slice(offset, end) } } : {}) };
}

export type CleanSelection = { mode: "none" | "default" | "all" | "explicit"; findingIds?: string[]; excludedFindingIds?: string[] };
export async function clean(dataDir: string, planId: string, selection: CleanSelection, confirmation: string, onProgress?: (progress: number, total: number, message: string) => void | Promise<void>) {
  if (confirmation !== "确认清理") throw new Error("清理需要明确确认");
  const store = readStore(dataDir); const plan = store.plans.find(item => item.id === planId); if (!plan) throw new Error("扫描计划已过期，请重新扫描");
  const included = new Set(selection.findingIds ?? []), excluded = new Set(selection.excludedFindingIds ?? []);
  const selected = plan.findings.filter(item => {
    if (item.status === "已清理" || !item.cleanable || excluded.has(item.id)) return false;
    if (selection.mode === "all") return true;
    if (selection.mode === "default") return item.selected || included.has(item.id);
    if (selection.mode === "explicit") return included.has(item.id);
    return false;
  });
  const results: Array<Finding & { status: string }> = [], reportEvery = Math.max(1, Math.ceil(selected.length / 100));
  for (let index = 0; index < selected.length; index++) {
    const item = selected[index]; let status: string;
    if (!plan.roots.some(root => inRoot(item.path, root))) status = "拒绝：超出扫描范围";
    else {
      try { await rm(item.path, { recursive: item.kind === "directory", force: false }); status = "已清理"; item.status = status; }
      catch (error) { const detail = error instanceof Error ? error.message : String(error); status = `未清理：${deletionFailure(error)}`; item.error = detail; item.cleanable = false; item.selected = false; }
    }
    store.cleanLog.unshift({ at: new Date().toISOString(), path: item.path, bytes: item.bytes, status });
    results.push({ ...item, status });
    if ((index + 1) % reportEvery === 0 || index + 1 === selected.length) await onProgress?.(index + 1, selected.length, `已处理 ${index + 1} / ${selected.length} 项`);
  }
  store.cleanLog = store.cleanLog.slice(0, 500);
  saveStore(dataDir, store);
  return { planId, results, totalBytes: results.filter(item => item.status === "已清理").reduce((sum, item) => sum + item.bytes, 0), plan: summarizePlan(plan) };
}

export function saveRule(dataDir: string, input: Partial<Rule>) {
  if (!input.name || !input.description || !input.condition?.type) throw new Error("自定义规则缺少名称、说明或条件");
  const store = readStore(dataDir); const existing = store.customRules.findIndex(rule => rule.id === input.id);
  const rule: Rule = { id: input.id?.startsWith("custom.") ? input.id : `custom.${randomUUID()}`, name: input.name, description: input.description, enabled: input.enabled !== false, builtIn: false, version: (existing >= 0 ? store.customRules[existing].version + 1 : 1), category: input.category || "自定义", risk: input.risk || "review", condition: input.condition as Rule["condition"], aiAnalysis: input.aiAnalysis || { enabled: true, instruction: "请结合路径和文件类型给出可理解的清理建议。" } };
  if (existing >= 0) store.customRules.splice(existing, 1, rule); else store.customRules.push(rule); saveStore(dataDir, store); return rule;
}
export function toggleRule(dataDir: string, id: string, enabled: boolean) {
  const store = readStore(dataDir); const builtin = BUILTIN_RULES.find(item => item.id === id);
  if (builtin) store.builtinRuleStates = { ...store.builtinRuleStates, [id]: enabled };
  else { const custom = store.customRules.find(item => item.id === id); if (!custom) throw new Error("规则不存在"); custom.enabled = enabled; }
  saveStore(dataDir, store); return rules(dataDir);
}
