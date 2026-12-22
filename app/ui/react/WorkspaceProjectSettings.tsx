import { observer } from "mobx-react-lite";
import type { WorkspaceView } from "../app/workspace-controller";
import { ConnectedSecurityApprovalPanel } from "./workspace-components";
import { SecurityRunnerSettings, WorkspaceAccessPanel } from "./settings-components";
import { BotHostStorageSettings } from "./BotHostStorageSettings";
import { useTrustedUiText } from "../app/interface-messages";

const executionText = {
  "project-isolated": { name: "projectIsolation", hint: "projectIsolationHint" },
  "host-unrestricted": { name: "fullLocalAccess", hint: "fullLocalAccessHint" },
} as const;
const approvalText = {
  smart: { name: "smartApproval", hint: "smartApprovalHint" },
  manual: { name: "manualApproval", hint: "manualApprovalHint" },
  trusted: { name: "trustedApproval", hint: "trustedApprovalHint" },
  off: { name: "unattendedApproval", hint: "unattendedApprovalHint" },
} as const;

export const WorkspaceProjectSettings = observer(function WorkspaceProjectSettings({ v }: { v: WorkspaceView }) {
  const text = useTrustedUiText();
  const mode = executionText[v.executionMode];
  return <div className="manager-layout settings-manager permissions-manager">
    <section className="manager-detail settings-detail">
      <div className="permission-settings-panel">
        <div className="settings-section permission-settings-section">
          <div className="permission-header">
            <div><p className="permissions-project">{text("currentProject")}</p><strong className="permission-project-name">{v.activeProject.name}</strong></div>
            <span className={`permission-save-state${v.executionPolicyDirty ? " dirty" : ""}`}>{text(v.executionPolicyDirty ? "unsaved" : "saved")}</span>
          </div>
          <p className="permission-settings-intro">{v.canManageHost
            ? text("chooseProjectPermissions")
            : text("permissionsApplyToMembers")}</p>
          <div className="permission-control-list">
            <section className="permission-control-row">
              <div className="permission-control-copy"><span className="permission-step">01</span><div>
                <strong>{text("executionMode")}</strong>
                <p>{text(mode.hint)} {text("executionBoundary")}</p>
              </div></div>
              {v.canManageHost ? <label className="permission-control-input"><span className="sr-only">{text("executionMode")}</span>
                <select disabled={v.isSavingExecutionPolicy} value={v.executionMode} onChange={event => {
                  v.executionMode = event.currentTarget.value as typeof v.executionMode;
                  v.markExecutionPolicyDirty();
                }}>
                  {v.executionModes.map(option => <option key={option.id} value={option.id}>{text(executionText[option.id].name)}</option>)}
                </select>
              </label> : <div className="permission-control-copy permission-control-value">
                <div><strong>{text(mode.name)}</strong><p>{text("managedExecutionMode")}</p></div>
              </div>}
            </section>
            <section className="permission-control-row permission-control-row-approval">
              <div className="permission-control-copy"><span className="permission-step">02</span><div>
                <strong>{text("approvalMode")}</strong>
                <p id="approval-mode-description" className="approval-mode-description">
                  {text(approvalText[v.approvalMode].hint)}
                </p>
              </div></div>
              <label className="permission-control-input"><span className="sr-only">{text("approvalModePicker")}</span>
                <select aria-describedby="approval-mode-description" disabled={v.isSavingExecutionPolicy} value={v.approvalMode} onChange={event => {
                  v.approvalMode = event.currentTarget.value as typeof v.approvalMode;
                  v.markExecutionPolicyDirty();
                }}>
                  {v.approvalMode === "off" && <option value="off" disabled>{text(approvalText.off.name)}</option>}
                  {(["smart", "manual", "trusted"] as const).map(value => <option value={value} key={value}>{text(approvalText[value].name)}</option>)}
                </select>
              </label>
            </section>
            <section className="permission-control-row">
              <div className="permission-control-copy"><span className="permission-step">03</span><div>
                <strong>{text("approvalTimeout")}</strong><p>{text("approvalTimeoutHint")}</p>
              </div></div>
              <label className="permission-control-input"><span className="sr-only">{text("approvalTimeout")}</span>
                <select disabled={v.isSavingExecutionPolicy} value={v.approvalTimeoutMs} onChange={event => {
                  v.approvalTimeoutMs = Number(event.currentTarget.value);
                  v.markExecutionPolicyDirty();
                }}>
                  <option value={30000}>{text("thirtySeconds")}</option><option value={60000}>{text("oneMinuteRecommended")}</option>
                  <option value={120000}>{text("twoMinutes")}</option><option value={300000}>{text("fiveMinutes")}</option>
                </select>
              </label>
            </section>
          </div>
        </div>
        {v.canManageHost && <SecurityRunnerSettings executionMode={v.executionMode} />}
        {v.canManageHost && <BotHostStorageSettings />}
        <WorkspaceAccessPanel projectId={v.activeProjectId} />
        <ConnectedSecurityApprovalPanel activeSessionId={v.activeSessionId} sessions={v.securitySessions}
          plugins={v.securityPlugins} controller={v.securityQueue} />
      </div>
    </section>
  </div>;
});
