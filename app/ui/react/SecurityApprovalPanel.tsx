import { useEffect, useMemo, useState } from "react";
import type { Approval, Grant, RequestSummary, Resource, Scope } from "../app/security-approvals";
import { groupPermissionGrants } from "../app/permission-groups";
import { permissionCategory, permissionCategoryLabel, permissionOwnerFromChain } from "../../shared/permission-categories";
import { extensionPermission } from "../../shared/permission-settings";
import "./security-approval-panel.css";

type Session = { id: string; title: string };
export type SecurityApprovalPanelProps = {
  pendingOnly?: boolean;
  activeSessionId?: string;
  sessions?: Session[];
  plugins?: Record<string, string>;
  approvals: Approval[];
  grants: Grant[];
  loading: boolean;
  busyId: string;
  error: string;
  notice: string;
  onDismissNotice: () => void;
  onRefresh: (includeGrants?: boolean) => void | Promise<void>;
  onDecide: (item: Approval, action: "approve" | "deny", scope?: Scope["value"]) => void | Promise<void>;
  onRevoke: (ids: string[]) => void | Promise<void>;
};

const scopes: Scope[] = [
  { value: "once", label: "仅这一次", description: "只允许这次操作" },
  { value: "session", label: "这个会话记住", description: "这个会话内，此来源的同类能力不再询问；重启后失效。" },
  { value: "task", label: "这个任务记住", description: "这个任务内，此来源的同类能力不再询问；重启后失效。" },
  { value: "project", label: "这个项目记住", description: "保存此来源在项目内的同类能力授权，可在权限设置中撤销。" },
];

function capabilityLabel(value: string) {
  return permissionCategoryLabel(permissionCategory(value) ?? value);
}

function ownerKindLabel(kind: string) {
  return ({ app: "应用", plugin: "插件", skill: "Skill", runtime: "宿主", user: "用户", "channel-worker": "渠道", principal: "策略主体" } as Record<string, string>)[kind] ?? kind;
}

function sourceLabel(request: RequestSummary, approvals: Approval[], plugins?: Record<string, string>) {
  const owner = permissionOwnerFromChain(request.principal.chain ?? []);
  const label = owner.kind === "plugin"
    ? owner.label !== owner.id ? owner.label : plugins?.[owner.id] || approvals.flatMap(item => item.request.principal.chain ?? []).find(item => item.kind === "plugin" && item.id === owner.id)?.label || owner.id
    : owner.label;
  return `${ownerKindLabel(owner.kind)} · ${label}`;
}

function actionLabel(request: RequestSummary) {
  return ({
    "service.start": request.capability === "app.load" ? "启动应用服务" : "启动插件服务",
    "plugin.service.network": "开启插件服务网络",
    "app.service.network": "开启应用服务网络",
  } as Record<string, string>)[request.operation] ?? capabilityLabel(request.capability);
}

function reasonLabel(item: Approval) {
  const reason = item.decisionReason || item.request.reason;
  if (reason === "默认策略：ask" || !reason) return item.request.capability === "secret.use" ? "使用凭据需要单独授权。" : "这类操作需要单独授权。";
  if (reason === "后台任务") return "后台操作需要单独授权。";
  if (reason === "手动审批模式要求用户确认此操作") return "你设置了这类操作执行前先确认。";
  return reason;
}

function ownershipLabel(request: RequestSummary, activeSessionId?: string, sessions?: Session[]) {
  if (request.principal.taskId) return `后台任务 ${request.principal.taskId}`;
  const id = request.principal.sessionId;
  return id ? id === activeSessionId ? "当前会话" : `其他会话 · ${sessions?.find(item => item.id === id)?.title || id}`
    : request.interactive === true ? "前台操作" : request.interactive === false ? "后台运行" : "当前项目";
}

function scopeAvailable(item: Approval, scope: Scope["value"]) {
  if (item.deferred && ["once", "session"].includes(scope)) return false;
  if (scope === "session") return Boolean(item.request.principal.sessionId);
  if (scope === "task") return Boolean(item.request.principal.taskId);
  if (scope === "project") return Boolean(item.request.principal.projectId);
  return true;
}

function resourceLabel(resource: Resource, approvals: Approval[], plugins?: Record<string, string>) {
  switch (resource.kind) {
    case "path": return String(resource.path ?? "路径");
    case "command": return [resource.executable, ...(Array.isArray(resource.arguments) ? resource.arguments : [])].map(value => String(value)).join(" ");
    case "network": return String(resource.host ?? "网络") + (resource.port ? `:${String(resource.port)}` : "");
    case "mcp": return String(resource.server ?? "MCP") + (resource.tool ? ` · ${String(resource.tool)}` : "");
    case "plugin": {
      const [id, ...service] = String(resource.plugin ?? "").split(":");
      return (plugins?.[id] || approvals.flatMap(item => item.request.principal.chain ?? []).find(item => item.kind === "plugin" && item.id === id)?.label || id) + (service.length ? ` / ${service.join(":")}` : "");
    }
    case "app": {
      const [id, ...service] = String(resource.app ?? "").split(":");
      const label = approvals.flatMap(item => item.request.principal.chain ?? []).find(item => item.kind === "app" && item.id === id)?.label || id;
      return label + (service.length ? ` / ${service.join(":")}` : "");
    }
    case "task": return String(resource.task ?? "后台任务");
    case "secret": return String(resource.provider ?? "凭据") + " · 已隐藏引用";
    case "browser": return String(resource.origin ?? resource.instance ?? "浏览器");
    default: return String(resource.value ?? resource.kind);
  }
}

function expiryLabel(value: string | null) {
  if (!value) return "等待确认 · 不限时";
  const seconds = Math.ceil((Date.parse(value) - Date.now()) / 1000);
  return seconds <= 0 ? "已过期" : `${seconds} 秒后过期`;
}

export function SecurityApprovalPanel(props: SecurityApprovalPanelProps) {
  const [expanded, setExpanded] = useState(false);
  const [selectedId, setSelectedId] = useState("");
  const [approvalScope, setApprovalScope] = useState<Scope["value"]>("once");
  const [expandedGrantDetails, setExpandedGrantDetails] = useState<Record<string, boolean>>({});
  const selected = props.approvals.find(item => item.id === selectedId) ?? props.approvals[0];
  const rememberedPermission = selected && selected.request.capability !== "secret.use" && extensionPermission(selected.request);
  const selectedIndex = props.approvals.findIndex(item => item.id === selected?.id);
  const grantGroups = useMemo(() => groupPermissionGrants(props.grants), [props.grants]);

  useEffect(() => {
    setSelectedId(selected?.id ?? "");
    setApprovalScope(selected?.deferred ? selected.request.principal.taskId ? "task" : "project" : "once");
    if (!selected) setExpanded(false);
  }, [selected?.id]);

  const toggleGrantDetails = (key: string) => setExpandedGrantDetails(current => ({ ...current, [key]: !current[key] }));
  const grantScopeLabel = (scope: string) => scopes.find(item => item.value === scope)?.label ?? ({ installation: "本机", permanent: "永久" } as Record<string, string>)[scope] ?? scope;

  if (props.pendingOnly && !props.approvals.length && !props.notice) return null;
  return <section className={`security-approval-panel${props.pendingOnly ? " chat-approvals" : ""}${expanded ? " expanded" : ""}`} aria-label="等待你确认">
    {props.approvals.length > 0 && selected && <button type="button" className="approval-notice" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
      <span className="approval-dot" aria-hidden="true" />
      <span className="approval-notice-text" role="status">
        <strong>等待确认 <span className="security-count">{props.approvals.length}</span></strong>
        <span title={`${sourceLabel(selected.request, props.approvals, props.plugins)} · ${actionLabel(selected.request)}`}>{sourceLabel(selected.request, props.approvals, props.plugins)} · {actionLabel(selected.request)}</span>
      </span>
      <span className="security-text-button">{expanded ? "收起" : "查看"}</span>
    </button>}
    {props.notice && <div className="approval-status approval-expired" role="status">
      <span>{props.notice}</span>
      <button type="button" className="security-text-button" aria-label="关闭审批提示" onClick={props.onDismissNotice}>关闭</button>
    </div>}
    {!props.notice && !props.pendingOnly && !props.approvals.length && <div className="security-panel-head">
      <span className="security-muted">没有等待确认的操作</span>
      <button type="button" className="security-text-button" disabled={props.loading} onClick={() => void props.onRefresh(true)}>{props.loading ? "刷新中…" : "刷新"}</button>
    </div>}
    {props.error && <p className="security-error" role="alert">{props.error}</p>}

    {expanded && selected && <div className="approval-detail">
      {props.approvals.length > 1 && <div className="approval-switcher">
        <span className="security-muted">{selectedIndex + 1} / {props.approvals.length}</span>
        <select value={selectedId} aria-label="选择待确认操作" onChange={event => setSelectedId(event.target.value)}>
          {props.approvals.map(item => <option key={item.id} value={item.id}>{sourceLabel(item.request, props.approvals, props.plugins)} · {actionLabel(item.request)}</option>)}
        </select>
      </div>}
      <article key={selected.id} className="security-approval-card">
        <div className="security-approval-title"><strong>{actionLabel(selected.request)}</strong><time dateTime={selected.expiresAt ?? undefined}>{expiryLabel(selected.expiresAt)}</time></div>
        <dl className="security-approval-meta">
          <div><dt>来源</dt><dd>{sourceLabel(selected.request, props.approvals, props.plugins)}</dd></div>
          {selected.request.resource && <div><dt>目标</dt><dd className="security-resource">{resourceLabel(selected.request.resource, props.approvals, props.plugins)}</dd></div>}
          <div><dt>为何确认</dt><dd>{reasonLabel(selected)}</dd></div>
          {(selected.request.principal.taskId || selected.request.principal.sessionId !== props.activeSessionId) && <div><dt>所属</dt><dd>{ownershipLabel(selected.request, props.activeSessionId, props.sessions)}</dd></div>}
        </dl>
        {selected.request.summary && <details className="approval-operation"><summary>操作详情</summary><p>{selected.request.summary}</p></details>}
        <div className="security-approval-actions">
          {!rememberedPermission && <select value={approvalScope} aria-label="允许范围" disabled={Boolean(props.busyId)} onChange={event => setApprovalScope(event.target.value as Scope["value"])}>
            {scopes.filter(scope => scopeAvailable(selected, scope.value)).map(scope => <option key={scope.value} value={scope.value}>{scope.label}</option>)}
          </select>}
          <button type="button" className="approval-allow" disabled={Boolean(props.busyId)} onClick={() => void props.onDecide(selected, "approve", approvalScope)}>{props.busyId === selected.id ? "处理中…" : "允许"}</button>
          <button type="button" className="security-text-button approval-deny" disabled={Boolean(props.busyId)} onClick={() => void props.onDecide(selected, "deny")}>{extensionPermission(selected.request) ? "不允许" : "拒绝"}</button>
        </div>
        {rememberedPermission
          ? <p className="scope-note">记住此应用或插件在当前项目的这项权限，可在权限页或其设置中修改。</p>
          : approvalScope !== "once" && <p className="scope-note">{selected.request.capability === "secret.use" ? "只记住这个账号、字段、用途和目标的授权，扩大范围会再次确认。" : `${scopes.find(item => item.value === approvalScope)?.description} 授权类别：${capabilityLabel(selected.request.capability)}。目标、内容和参数变化不再审批；目录及隔离限制仍生效。`}</p>}
      </article>
    </div>}

    {!props.pendingOnly && <details className="security-grants">
      <summary>已保存的权限 <span>{grantGroups.length} 个来源</span></summary>
      {props.grants.length === 0 && <p className="security-muted">暂无可撤销授权。</p>}
      {props.grants.length > 0 && <div className="security-grant-list">
        {grantGroups.map(group => <section key={group.key} className="security-grant-group">
          <div className="security-group-title"><strong>{group.label}</strong><span>{ownerKindLabel(group.kind)}{group.label !== group.id && group.kind !== "runtime" ? ` · ${group.id}` : ""}</span></div>
          {group.permissions.map(permission => <div key={permission.key} className="security-grant-row">
            <div><strong>{permission.label}</strong><span>{[...new Set(permission.grants.map(grant => grantScopeLabel(grant.scope)))].join(" · ")}</span>
              {permission.grants.some(grant => grant.sessionId || grant.taskId || grant.resourcePattern || grant.operation) && <>
                <button type="button" className="security-grant-scope-toggle" aria-expanded={Boolean(expandedGrantDetails[permission.key])} onClick={() => toggleGrantDetails(permission.key)}>授权范围详情</button>
                {expandedGrantDetails[permission.key] && <div className="security-grant-scope-detail">
                  {permission.grants.map(grant => <p key={grant.id}>{grantScopeLabel(grant.scope)}{grant.sessionId ? ` · 会话 ${props.sessions?.find(session => session.id === grant.sessionId)?.title || grant.sessionId}` : ""}{grant.taskId ? ` · 任务 ${grant.taskId}` : ""}{grant.resourcePattern ? ` · 指定目标 ${grant.resourcePattern}` : ""}{grant.operation ? ` · ${grant.operation}` : ""}</p>)}
                </div>}
              </>}
            </div>
            <button type="button" className="security-text-button approval-deny" disabled={Boolean(props.busyId)} onClick={() => void props.onRevoke(permission.grants.map(grant => grant.id))}>撤销</button>
          </div>)}
        </section>)}
      </div>}
    </details>}
  </section>;
}
