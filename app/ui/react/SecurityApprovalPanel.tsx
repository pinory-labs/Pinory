import { useEffect, useMemo, useState } from "react";
import type { Approval, Grant, RequestSummary, Resource, Scope } from "../app/security-approvals";
import { groupPermissionGrants } from "../app/permission-groups";
import { useInterfaceLanguage } from "../app/interface-language";
import { permissionCategory, permissionOwnerFromChain, type PermissionCategory } from "../../shared/permission-categories";
import { extensionPermission } from "../../shared/permission-settings";
import { resourceUninstallCapability, resourceUninstallOperation } from "../../shared/extension-uninstall";
import { useTrustedUiText, type InterfaceMessage, type UiText } from "../app/interface-messages";
import type { SecurityApprovalError } from "../app/security-approvals-controller";
import "./security-approval-panel.css";

type Session = { id: string; title: string };
export type SecurityApprovalPanelProps = {
  pendingOnly?: boolean;
  hideEmpty?: boolean;
  activeSessionId?: string;
  sessions?: Session[];
  plugins?: Record<string, string>;
  approvals: Approval[];
  grants: Grant[];
  loading: boolean;
  busyId: string;
  error: SecurityApprovalError | null;
  notice: boolean;
  onDismissNotice: () => void;
  onRefresh: (includeGrants?: boolean) => void | Promise<void>;
  onDecide: (item: Approval, action: "approve" | "deny" | "ignore", scope?: Scope["value"]) => void | Promise<void>;
  onRevoke: (ids: string[]) => void | Promise<void>;
};

const scopes = [
  { value: "once", label: "onlyOnce", description: "scopeOnceDescription" },
  { value: "session", label: "rememberSession", description: "scopeSessionDescription" },
  { value: "task", label: "rememberTask", description: "scopeTaskDescription" },
  { value: "project", label: "rememberProject", description: "scopeProjectDescription" },
] as const;
const categoryMessages: Record<PermissionCategory, InterfaceMessage> = {
  "files-read":"readFilesPermission", "files-write":"writeFilesPermission", "file-sharing":"fileSharingPermission", "project-config":"projectConfigPermission",
  execution:"executionPermission", network:"networkPermission", "network-listen":"listenPermission", credentials:"credentialPermission",
  browser:"toolsPermission", "external-tools":"toolsPermission", "agent-cooperation":"agentCooperationPermission",
  extensions:"extensionsPermission", "resource-uninstall":"uninstallPermission", "agent-use":"agentPermission", system:"systemPermission",
};
const ownerMessages = new Map<string, InterfaceMessage>([["app","app"],["plugin","plugin"],["runtime","runtime"],
  ["user","user"],["channel-worker","channel"],["principal","policyPrincipal"]]);

function categoryLabel(text: UiText, value: string) {
  return Object.hasOwn(categoryMessages, value) ? text(categoryMessages[value as PermissionCategory]) : value;
}

function capabilityLabel(text: UiText, value: string) {
  return categoryLabel(text, permissionCategory(value) ?? value);
}

function ownerKindLabel(text: UiText, kind: string) {
  const key = ownerMessages.get(kind);
  return key ? text(key) : kind === "skill" ? "Skill" : kind;
}

function sourceLabel(text: UiText, request: RequestSummary, approvals: Approval[], plugins?: Record<string, string>) {
  const owner = permissionOwnerFromChain(request.principal.chain ?? []);
  const label = owner.kind === "plugin"
    ? owner.label !== owner.id ? owner.label : plugins?.[owner.id] || approvals.flatMap(item => item.request.principal.chain ?? []).find(item => item.kind === "plugin" && item.id === owner.id)?.label || owner.id
    : owner.label;
  return `${ownerKindLabel(text, owner.kind)} · ${label}`;
}

function uninstallLabel(text: UiText, operation?: string) {
  for (const scope of ["project", "global"] as const) for (const deleteData of [false, true]) {
    if (operation === resourceUninstallOperation(scope, deleteData)) {
      return text(deleteData ? "approveUninstallDeleteData" : "approveUninstallKeepData", {
        scope: text(scope === "global" ? "uninstallScopeGlobal" : "uninstallScopeProject")
      });
    }
  }
}

function actionLabel(text: UiText, request: RequestSummary) {
  if (request.capability === resourceUninstallCapability) return uninstallLabel(text, request.operation) ?? text("uninstallPermission");
  switch (request.operation) {
    case "service.start": return text(request.capability === "app.load" ? "startAppService" : "startPluginService");
    case "plugin.service.network": return text("pluginServiceNetwork");
    case "app.service.network": return text("appServiceNetwork");
    case "bot.dispatch": return text("dispatchBot");
    case "bot.dispatch-own": return text("dispatchOwnBot");
    default: return capabilityLabel(text, request.capability);
  }
}

function reasonLabel(text: UiText, item: Approval) {
  const reason = item.decisionReason || item.request.reason;
  if (reason === "默认策略：ask" || !reason) return text(item.request.capability === "secret.use" ? "credentialApprovalRequired" : "approvalRequired");
  if (reason === "后台任务") return text("approvalInBackground");
  if (reason === "手动审批模式要求用户确认此操作") return text("manualApprovalRequired");
  return reason;
}

function ownershipLabel(text: UiText, request: RequestSummary, activeSessionId?: string, sessions?: Session[]) {
  if (request.principal.taskId) return text("accountTask", { name: request.principal.taskId });
  const id = request.principal.sessionId;
  return id ? id === activeSessionId ? text("activeSession") : text("otherSession", { name: sessions?.find(item => item.id === id)?.title || id })
    : text(request.interactive === true ? "foregroundOperation" : request.interactive === false ? "backgroundOperation" : "currentProject");
}

function scopeAvailable(item: Approval, scope: Scope["value"]) {
  if (item.onceOnly) return scope === "once";
  if (item.deferred && ["once", "session"].includes(scope)) return false;
  if (scope === "session") return Boolean(item.request.principal.sessionId);
  if (scope === "task") return Boolean(item.request.principal.taskId);
  if (scope === "project") return Boolean(item.request.principal.projectId);
  return true;
}

function resourceLabel(text: UiText, resource: Resource, approvals: Approval[], plugins?: Record<string, string>) {
  switch (resource.kind) {
    case "path": return String(resource.path ?? text("filesystemPath"));
    case "command": return [resource.executable, ...(Array.isArray(resource.arguments) ? resource.arguments : [])].map(value => String(value)).join(" ");
    case "network": return String(resource.host ?? text("network")) + (resource.port ? `:${String(resource.port)}` : "");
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
    case "task": return String(resource.task ?? text("backgroundTask"));
    case "secret": return text("hiddenCredential", { name: String(resource.provider ?? text("credential")) });
    case "browser": return String(resource.origin ?? resource.instance ?? text("browser"));
    default: return String(resource.value ?? resource.kind);
  }
}

function expiryLabel(text: UiText, value: string | null) {
  if (!value) return text("approvalNoDeadline");
  const seconds = Math.ceil((Date.parse(value) - Date.now()) / 1000);
  return seconds <= 0 ? text("expired") : text("expiresSeconds", { count: seconds });
}

export function SecurityApprovalPanel(props: SecurityApprovalPanelProps) {
  const text = useTrustedUiText();
  const [expanded, setExpanded] = useState(false);
  const [selectedId, setSelectedId] = useState("");
  const [approvalScope, setApprovalScope] = useState<Scope["value"]>("once");
  const [expandedGrantDetails, setExpandedGrantDetails] = useState<Record<string, boolean>>({});
  const selected = props.approvals.find(item => item.id === selectedId) ?? props.approvals[0];
  const rememberedPermission = selected && !selected.onceOnly && selected.request.capability !== "secret.use" && extensionPermission(selected.request);
  const selectedIndex = props.approvals.findIndex(item => item.id === selected?.id);
  const locale = useInterfaceLanguage();
  const grantGroups = useMemo(() => groupPermissionGrants(props.grants, locale), [props.grants, locale]);

  useEffect(() => {
    setSelectedId(selected?.id ?? "");
    setApprovalScope(selected?.deferred ? selected.request.principal.taskId ? "task" : "project" : "once");
    if (!selected) setExpanded(false);
    else setExpanded(true);
  }, [selected?.id]);

  const toggleGrantDetails = (key: string) => setExpandedGrantDetails(current => ({ ...current, [key]: !current[key] }));
  const grantScopeLabel = (scope: string) => {
    const key = scopes.find(item => item.value === scope)?.label;
    return key ? text(key) : scope === "installation" ? text("local") : scope === "permanent" ? text("permanent") : scope;
  };
  const grantLabel = (grant: Grant, category: string) => {
    if (grant.credentialAction) return text("namedCredentialQuery", { name: grant.credentialAction.definition.name });
    const name = (grant.capability === resourceUninstallCapability && uninstallLabel(text, grant.operation)) || categoryLabel(text, category);
    return grant.effect === "deny" ? text("deniedPermission", { name }) : name;
  };
  const selectedScope = scopes.find(item => item.value === approvalScope);

  if (props.pendingOnly && !props.approvals.length && !props.notice) return null;
  return <section className={`security-approval-panel${props.pendingOnly ? " chat-approvals" : ""}${expanded ? " expanded" : ""}`} aria-label={text("approvalWaitingRegion")}>
    {props.approvals.length > 0 && selected && <button type="button" className="approval-notice" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
      <span className="approval-dot" aria-hidden="true" />
      <span className="approval-notice-text" role="status">
        <strong>{text("approvalWaiting")} <span className="security-count">{props.approvals.length}</span></strong>
        <span title={`${sourceLabel(text, selected.request, props.approvals, props.plugins)} · ${actionLabel(text, selected.request)}`}>{sourceLabel(text, selected.request, props.approvals, props.plugins)} · {actionLabel(text, selected.request)}</span>
      </span>
      <span className="security-text-button">{text(expanded ? "collapse" : "view")}</span>
    </button>}
    {props.notice && <div className="approval-status approval-expired" role="status">
      <span>{text("approvalExpiredNotice")}</span>
      <button type="button" className="security-text-button" aria-label={text("dismissApproval")} onClick={props.onDismissNotice}>{text("closeAction")}</button>
    </div>}
    {!props.notice && !props.pendingOnly && !props.hideEmpty && !props.approvals.length && <div className="security-panel-head">
      <span className="security-muted">{text("noPendingApprovals")}</span>
      <button type="button" className="security-text-button" disabled={props.loading} onClick={() => void props.onRefresh(true)}>{text(props.loading ? "refreshing" : "refresh")}</button>
    </div>}
    {props.error && <p className="security-error" role="alert">{props.error.type === "refresh" ? text("approvalsRefreshFailed") : props.error.message}</p>}

    {expanded && selected && <div className="approval-detail">
      {props.approvals.length > 1 && <div className="approval-switcher">
        <span className="security-muted">{selectedIndex + 1} / {props.approvals.length}</span>
        <select value={selectedId} aria-label={text("pickPendingApproval")} onChange={event => setSelectedId(event.target.value)}>
          {props.approvals.map(item => <option key={item.id} value={item.id}>{sourceLabel(text, item.request, props.approvals, props.plugins)} · {actionLabel(text, item.request)}</option>)}
        </select>
      </div>}
      <article key={selected.id} className="security-approval-card">
        <div className="security-approval-title"><strong>{actionLabel(text, selected.request)}</strong><time dateTime={selected.expiresAt ?? undefined}>{expiryLabel(text, selected.expiresAt)}</time></div>
        <dl className="security-approval-meta">
          <div><dt>{text("requestSource")}</dt><dd>{sourceLabel(text, selected.request, props.approvals, props.plugins)}</dd></div>
          {selected.request.resource && <div><dt>{text("requestTarget")}</dt><dd className="security-resource">{resourceLabel(text, selected.request.resource, props.approvals, props.plugins)}</dd></div>}
          <div><dt>{text("approvalReason")}</dt><dd>{reasonLabel(text, selected)}</dd></div>
          {(selected.request.principal.taskId || selected.request.principal.sessionId !== props.activeSessionId) && <div><dt>{text("requestOwner")}</dt><dd>{ownershipLabel(text, selected.request, props.activeSessionId, props.sessions)}</dd></div>}
        </dl>
        {selected.request.summary && (selected.onceOnly || selected.request.capability === resourceUninstallCapability
          ? <pre className="security-resource" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{selected.request.summary}</pre>
          : <details className="approval-operation"><summary>{text("operationDetails")}</summary><p>{selected.request.summary}</p></details>)}
        <div className="security-approval-actions">
          {!rememberedPermission && !selected.onceOnly && <select value={approvalScope} aria-label={text("allowScope")} disabled={Boolean(props.busyId)} onChange={event => setApprovalScope(event.target.value as Scope["value"])}>
            {scopes.filter(scope => scopeAvailable(selected, scope.value)).map(scope => <option key={scope.value} value={scope.value}>{text(scope.label)}</option>)}
          </select>}
          <button type="button" className="approval-allow" disabled={Boolean(props.busyId)} onClick={() => void props.onDecide(selected, "approve", approvalScope)}>{text(props.busyId === selected.id ? "workingApproval" : "allow")}</button>
          {rememberedPermission && <button type="button" className="security-text-button" disabled={Boolean(props.busyId)} onClick={() => void props.onDecide(selected, "ignore")}>{text("ignorePermissionOnce")}</button>}
          <button type="button" className="security-text-button approval-deny" disabled={Boolean(props.busyId)} onClick={() => void props.onDecide(selected, "deny")}>{text(extensionPermission(selected.request) ? "disallow" : "deny")}</button>
        </div>
        {rememberedPermission
          ? <p className="scope-note">{text("approvalRemembered")}</p>
          : approvalScope !== "once" && <p className="scope-note">{selected.request.capability === "secret.use" ? text("credentialScopeNote") : selected.request.capability === resourceUninstallCapability ? text("uninstallApprovalScopeNote") : `${selectedScope ? text(selectedScope.description) : ""} ${text("scopedApprovalNote", { name: capabilityLabel(text, selected.request.capability) })}`}</p>}
      </article>
    </div>}

    {!props.pendingOnly && <details className="security-grants">
      <summary>{text("savedPermissions")} <span>{text("permissionSourceCount", { count: grantGroups.length })}</span></summary>
      {props.grants.length === 0 && <p className="security-muted">{text("noRevokePermissions")}</p>}
      {props.grants.length > 0 && <div className="security-grant-list">
        {grantGroups.map(group => <section key={group.key} className="security-grant-group">
          <div className="security-group-title"><strong>{group.label}</strong><span>{ownerKindLabel(text, group.kind)}{group.label !== group.id && group.kind !== "runtime" ? ` · ${group.id}` : ""}</span></div>
          {group.permissions.map(permission => <div key={permission.key} className="security-grant-row">
            <div><strong>{grantLabel(permission.grants[0], permission.category)}</strong><span>{[...new Set(permission.grants.map(grant => grantScopeLabel(grant.scope)))].join(" · ")}</span>
              {permission.grants.some(grant => grant.sessionId || grant.taskId || grant.resourcePattern || grant.operation) && <>
                <button type="button" className="security-grant-scope-toggle" aria-expanded={Boolean(expandedGrantDetails[permission.key])} onClick={() => toggleGrantDetails(permission.key)}>{text("scopeDetails")}</button>
                {expandedGrantDetails[permission.key] && <div className="security-grant-scope-detail">
                  {permission.grants.map(grant => <p key={grant.id}>{[
                    grantScopeLabel(grant.scope),
                    grant.sessionId && text("namedSession", { name: props.sessions?.find(session => session.id === grant.sessionId)?.title || grant.sessionId }),
                    grant.taskId && text("namedTask", { name: grant.taskId }),
                    grant.resourcePattern && text("namedTarget", { name: grant.resourcePattern }),
                    grant.credentialAction?.definition.url ?? (grant.capability === resourceUninstallCapability ? uninstallLabel(text, grant.operation) : grant.operation),
                  ].filter(Boolean).join(" · ")}</p>)}
                </div>}
              </>}
            </div>
            <button type="button" className="security-text-button approval-deny" disabled={Boolean(props.busyId)} onClick={() => void props.onRevoke(permission.grants.map(grant => grant.id))}>{text("revoke")}</button>
          </div>)}
        </section>)}
      </div>}
    </details>}
  </section>;
}
