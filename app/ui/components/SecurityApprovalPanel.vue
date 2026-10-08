<template>
  <section v-if="!pendingOnly || approvals.length" class="security-approval-panel" :class="{ 'chat-approvals': pendingOnly, expanded }" aria-label="等待你确认">
    <div v-if="approvals.length" class="approval-notice">
      <span class="approval-dot" aria-hidden="true"></span>
      <div class="approval-notice-text" role="status">
        <strong>等待确认 <span class="security-count">{{ approvals.length }}</span></strong>
        <span :title="sourceLabel(selected!.request) + ' · ' + actionLabel(selected!.request)">{{ sourceLabel(selected!.request) }} · {{ actionLabel(selected!.request) }}</span>
      </div>
      <button type="button" class="security-text-button" :aria-expanded="expanded" @click="expanded = !expanded">{{ expanded ? '收起' : '查看' }}</button>
    </div>
    <div v-else-if="!pendingOnly" class="security-panel-head">
      <span class="security-muted">没有等待确认的操作</span>
      <button type="button" class="security-text-button" :disabled="loading" @click="void refresh(true)">{{ loading ? '刷新中…' : '刷新' }}</button>
    </div>
    <p v-if="error" class="security-error" role="alert">{{ error }}</p>

    <div v-if="expanded && selected" class="approval-detail">
      <div v-if="approvals.length > 1" class="approval-switcher">
        <span class="security-muted">{{ selectedIndex + 1 }} / {{ approvals.length }}</span>
        <select v-model="selectedId" aria-label="选择待确认操作">
          <option v-for="item in approvals" :key="item.id" :value="item.id">{{ sourceLabel(item.request) }} · {{ actionLabel(item.request) }}</option>
        </select>
      </div>
      <article :key="selected.id" class="security-approval-card">
        <div class="security-approval-title"><strong>{{ actionLabel(selected.request) }}</strong><time :datetime="selected.expiresAt">{{ expiryLabel(selected.expiresAt) }}</time></div>
        <dl class="security-approval-meta">
          <div><dt>来源</dt><dd>{{ sourceLabel(selected.request) }}</dd></div>
          <div v-if="selected.request.resource"><dt>目标</dt><dd class="security-resource">{{ resourceLabel(selected.request.resource) }}</dd></div>
          <div><dt>为何确认</dt><dd>{{ reasonLabel(selected) }}</dd></div>
          <div v-if="selected.request.principal.taskId || selected.request.principal.sessionId !== activeSessionId"><dt>所属</dt><dd>{{ ownershipLabel(selected.request) }}</dd></div>
        </dl>
        <details v-if="selected.request.summary" class="approval-operation"><summary>操作详情</summary><p>{{ selected.request.summary }}</p></details>
        <div class="security-approval-actions">
          <select v-model="approvalScope" aria-label="允许范围" :disabled="Boolean(busyId)">
            <option v-for="scope in scopes.filter(scope => scopeAvailable(selected!, scope.value))" :key="scope.value" :value="scope.value">{{ scope.label }}</option>
          </select>
          <button type="button" class="approval-allow" :disabled="Boolean(busyId)" @click="void decide(selected, 'approve', approvalScope)">{{ busyId === selected.id ? '处理中…' : '允许' }}</button>
          <button type="button" class="security-text-button approval-deny" :disabled="Boolean(busyId)" @click="void decide(selected, 'deny')">拒绝</button>
        </div>
        <p v-if="approvalScope !== 'once'" class="scope-note">{{ scopeDescription(selected, approvalScope) }}</p>
      </article>
    </div>

    <details v-if="!pendingOnly" class="security-grants">
      <summary>已经允许的操作 <span>{{ grants.length }} 条</span></summary>
      <p v-if="!grants.length" class="security-muted">暂无可撤销授权。</p>
      <div v-else class="security-grant-list">
        <div v-for="grant in grants" :key="grant.id" class="security-grant-row">
          <div><strong>{{ capabilityLabel(grant.capability) }}</strong><span>{{ grantScopeLabel(grant.scope) }} · {{ grantTargetLabel(grant) }}</span></div>
          <button type="button" class="security-text-button approval-deny" :disabled="Boolean(busyId)" @click="void revoke(grant.id)">撤销</button>
        </div>
      </div>
    </details>
  </section>
</template>

<script setup lang="ts">
import { computed, inject, ref, watch } from "vue";
import { securityApprovalsKey, type Approval, type Grant, type RequestSummary, type Resource, type Scope } from "../app/security-approvals";
const props = defineProps<{ pendingOnly?: boolean; activeSessionId?: string; sessions?: Array<{ id: string; title: string }>; plugins?: Record<string, string> }>();
const state = inject(securityApprovalsKey);
if (!state) throw new Error("Security approvals require the App queue");
const { approvals, grants, loading, busyId, error, refresh, decide, revoke } = state;
const expanded = ref(false), selectedId = ref(""), approvalScope = ref<Scope["value"]>("once");
const selected = computed(() => approvals.value.find(item => item.id === selectedId.value) ?? approvals.value[0]);
const selectedIndex = computed(() => approvals.value.findIndex(item => item.id === selected.value?.id));
watch(() => selected.value?.id, id => { selectedId.value = id ?? ""; approvalScope.value = "once"; if (!id) expanded.value = false; }, { immediate: true });
const scopes: Scope[] = [
  { value: "once", label: "仅这一次", description: "只允许这次操作" },
  { value: "session", label: "这段对话记住", description: "这段对话内，相同来源和目标的相同操作不再询问；重启后失效。" },
  { value: "task", label: "这个任务记住", description: "这个任务内，相同来源和目标的相同操作不再询问；重启后失效。" },
  { value: "project", label: "这个项目记住", description: "保存相同来源、目标和参数的授权，可在权限设置中撤销。" }
];
function scopeDescription(item: Approval, scope: Scope["value"]) {
  if (scope === "project" && item.request.resource?.kind === "task" && ["task.run", "task.schedule"].includes(item.request.capability)) {
    const action = item.request.capability === "task.run" ? "执行" : "安排";
    return `允许此来源在当前项目${action}任务，新增任务和任务内容变化不再重复确认。任务内部的文件、网络等操作仍按各自权限处理，可在权限设置中撤销。`;
  }
  return scopes.find(item => item.value === scope)?.description;
}
function capabilityLabel(value: string) {
  const labels: Record<string, string> = {
    "fs.read": "读取文件", "fs.write": "修改文件", "process.exec": "运行命令", "process.shell": "运行终端脚本",
    "process.spawn": "启动进程", "net.connect": "连接网络", "secret.use": "使用凭据", "browser.control": "控制浏览器",
    "mcp.connect": "连接外部工具服务", "mcp.invoke": "调用外部工具", "plugin.load": "运行插件", "app.load": "运行应用", "codemode.run": "用代码组合工具", "task.run": "运行任务", "task.schedule": "安排任务"
  };
  return labels[value] ?? value;
}
function pluginName(id: string, label?: string) {
  return label || props.plugins?.[id] || approvals.value.flatMap(item => item.request.principal.chain ?? []).find(item => item.kind === "plugin" && item.id === id)?.label || id;
}
function appName(id: string, label?: string) {
  return label || approvals.value.flatMap(item => item.request.principal.chain ?? []).find(item => item.kind === "app" && item.id === id)?.label || id;
}
function sourceLabel(request: RequestSummary) {
  const app = request.principal.chain?.filter(item => item.kind === "app").at(-1);
  const appId = app?.id || request.principal.appId || (request.resource?.kind === "app" ? String(request.resource.app ?? "").split(":")[0] : "");
  if (appId) return '应用 · ' + appName(appId, app?.label);
  const plugin = request.principal.chain?.filter(item => item.kind === "plugin").at(-1);
  const pluginId = plugin?.id || request.principal.pluginId || (request.resource?.kind === "plugin" ? String(request.resource.plugin ?? "").split(":")[0] : "");
  if (pluginId) return '插件 · ' + pluginName(pluginId, plugin?.label);
  const server = request.principal.chain?.find(item => item.kind === "mcp-server");
  const serverId = server?.id || request.principal.mcpServerId;
  if (serverId) return '外部工具 · ' + (server?.label || serverId);
  if (request.source) return ({ pi: "AI 工具", rpc: "终端命令", mcp: "外部工具服务", plugin: "插件（名称未提供）", app: "应用（名称未提供）", codemode: "工具组合代码", task: "后台任务", system: "应用" }[request.source] ?? request.source);
  const principal = request.principal.chain?.find(item => item.kind !== "project");
  return principal?.label || principal?.id || "应用";
}
function actionLabel(request: RequestSummary) {
  return ({ "service.start": request.capability === "app.load" ? "启动应用服务" : "启动插件服务", "plugin.service.network": "开启插件服务网络", "app.service.network": "开启应用服务网络" }[request.operation] ?? capabilityLabel(request.capability));
}
function reasonLabel(item: Approval) {
  const reason = item.decisionReason || item.request.reason;
  if (reason === "默认策略：ask" || !reason) return item.request.capability === "secret.use" ? "使用凭据需要单独授权。" : "这类操作需要单独授权。";
  if (reason === "后台任务") return "后台操作需要单独授权。";
  if (reason === "手动审批模式要求用户确认此操作") return "你设置了这类操作执行前先确认。";
  return reason;
}
function ownershipLabel(request: RequestSummary) {
  if (request.principal.taskId) return '后台任务 ' + request.principal.taskId;
  const id = request.principal.sessionId;
  return id ? id === props.activeSessionId ? "这段对话" : '其他对话 · ' + (props.sessions?.find(item => item.id === id)?.title || id) : "后台运行";
}
function scopeAvailable(item: Approval, scope: Scope["value"]) {
  if (scope === "session") return Boolean(item.request.principal.sessionId);
  if (scope === "task") return Boolean(item.request.principal.taskId);
  if (scope === "project") return Boolean(item.request.principal.projectId);
  return true;
}
function resourceLabel(resource: Resource) {
  switch (resource.kind) {
    case "path": return String(resource.path ?? "路径");
    case "command": return [resource.executable, ...(Array.isArray(resource.arguments) ? resource.arguments : [])].join(" ");
    case "network": return String(resource.host ?? "网络") + (resource.port ? ':' + resource.port : "");
    case "mcp": return String(resource.server ?? "MCP") + (resource.tool ? ' · ' + resource.tool : "");
    case "plugin": { const [id, ...service] = String(resource.plugin ?? "").split(":"); return pluginName(id) + (service.length ? ' / ' + service.join(":") : ""); }
    case "app": { const [id, ...service] = String(resource.app ?? "").split(":"); return appName(id) + (service.length ? ' / ' + service.join(":") : ""); }
    case "task": return String(resource.task ?? "后台任务");
    case "secret": return String(resource.provider ?? "凭据") + " · 已隐藏引用";
    case "browser": return String(resource.origin ?? resource.instance ?? "浏览器");
    default: return String(resource.value ?? resource.kind);
  }
}
function grantTargetLabel(grant: Grant) {
  if (grant.resourcePattern === "*" && ["task.run", "task.schedule"].includes(grant.capability)) return "全部任务";
  return grant.resourcePattern && grant.resourcePattern !== "*" ? grant.resourcePattern : "全部资源";
}
function grantScopeLabel(scope: string) { return scopes.find(item => item.value === scope)?.label ?? ({ installation: "本机", permanent: "永久" }[scope] ?? scope); }
function expiryLabel(value: string) {
  const seconds = Math.ceil((Date.parse(value) - Date.now()) / 1000);
  return seconds <= 0 ? "已过期" : seconds + " 秒后过期";
}
</script>

<style scoped>
.security-approval-panel { --approval-muted: #6b7280; --approval-border: #dde3ec; --approval-surface: #f7f9fc; display: grid; gap: 10px; min-width: 0; margin-top: 16px; color: #273549; font-size: 12px; }
.approval-notice { display: flex; align-items: center; gap: 10px; min-width: 0; padding: 9px 12px; border: 1px solid var(--approval-border); border-radius: 9px; background: var(--approval-surface); }
.approval-dot { flex: 0 0 auto; width: 7px; height: 7px; border-radius: 50%; background: #d69a29; }
.approval-notice-text { display: flex; align-items: center; gap: 10px; flex: 1; min-width: 0; }
.approval-notice-text strong { flex-shrink: 0; font-weight: 500; }
.approval-notice-text > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--approval-muted); }
.security-count { font-size: 11px; color: var(--approval-muted); margin-left: 4px; font-variant-numeric: tabular-nums; }
.security-panel-head { display: flex; align-items: center; justify-content: space-between; }
.security-text-button { padding: 4px 5px; border: 0; border-radius: 5px; background: transparent; color: #486eaa; font: inherit; cursor: pointer; flex-shrink: 0; }
.security-text-button:hover { background: color-mix(in srgb, currentColor 8%, transparent); }
button:disabled, select:disabled { opacity: .55; cursor: wait; }
.approval-detail { min-width: 0; }
.approval-switcher { display: flex; align-items: center; gap: 8px; margin-bottom: 9px; }
.approval-switcher select { flex: 1; min-width: 0; width: 0; }
select { height: 30px; padding: 0 7px; border: 1px solid var(--approval-border); border-radius: 6px; background: var(--approval-surface); color: inherit; font: inherit; }
.security-approval-card { display: grid; gap: 10px; min-width: 0; padding: 12px; border: 1px solid var(--approval-border); border-radius: 9px; }
.security-approval-title { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.security-approval-title strong { font-weight: 600; }
.security-approval-title time { color: var(--approval-muted); font-size: 11px; flex-shrink: 0; }
.security-approval-meta { display: grid; gap: 7px; margin: 0; line-height: 1.5; }
.security-approval-meta > div { display: grid; grid-template-columns: 52px minmax(0, 1fr); gap: 8px; }
.security-approval-meta dt { color: var(--approval-muted); }
.security-approval-meta dd { margin: 0; min-width: 0; overflow-wrap: anywhere; }
.security-resource { max-height: 72px; overflow: auto; white-space: pre-wrap; font-family: ui-monospace, SFMono-Regular, Consolas, monospace; }
.security-approval-actions { display: flex; align-items: center; gap: 8px; }
.security-approval-actions select { max-width: 160px; flex: 1; min-width: 0; }
.approval-allow { padding: 6px 16px; border: 1px solid #2563eb; border-radius: 6px; background: #2563eb; color: #fff; font: inherit; cursor: pointer; }
.approval-deny { color: #b74b47; }
.scope-note, .approval-operation p { margin: 0; color: var(--approval-muted); line-height: 1.5; overflow-wrap: anywhere; }
.approval-operation summary { cursor: pointer; color: var(--approval-muted); }
.approval-operation p { margin-top: 7px; white-space: pre-wrap; }
.security-grants { border-top: 1px solid var(--approval-border); padding-top: 13px; }
.security-grants summary { cursor: pointer; list-style: none; display: flex; align-items: center; gap: 8px; }
.security-grants summary::before { content: '›'; color: var(--approval-muted); transition: transform .15s; }
.security-grants[open] summary::before { transform: rotate(90deg); }
.security-grants summary span { margin-left: auto; color: var(--approval-muted); }
.security-grant-list { display: grid; gap: 6px; margin-top: 10px; }
.security-grant-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 8px; border: 1px solid var(--approval-border); border-radius: 6px; }
.security-grant-row > div { display: grid; gap: 3px; min-width: 0; }
.security-grant-row span { overflow-wrap: anywhere; color: var(--approval-muted); }
.security-muted { color: var(--approval-muted); }
.security-error { margin: 0; color: #b74b47; }
.chat-approvals { width: min(560px, 100%); justify-self: end; margin: 0; }
.chat-approvals .approval-detail { width: min(560px, 100%); justify-self: end; max-height: min(30vh, 280px); overflow-y: auto; overscroll-behavior: contain; border-radius: 9px; background: var(--approval-surface); }
:global(.app-shell.dark .security-approval-panel) { --approval-muted: #9aa8bb; --approval-border: #334155; --approval-surface: #182231; color: #d6dfec; }
:global(.app-shell.dark .security-text-button) { color: #91b7f4; }
:global(.app-shell.dark .approval-deny), :global(.app-shell.dark .security-error) { color: #f1a29b; }
@media (max-width: 600px) { .approval-notice-text { display: grid; gap: 3px; } .approval-notice { padding: 7px 10px; } }
</style>
