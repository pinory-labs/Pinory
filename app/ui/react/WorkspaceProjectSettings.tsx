import { observer } from "mobx-react-lite";
import type { WorkspaceView } from "../app/workspace-controller";
import { ConnectedSecurityApprovalPanel } from "./workspace-components";
import { SecurityRunnerSettings, WorkspaceAccessPanel } from "./settings-components";

export const WorkspaceProjectSettings = observer(function WorkspaceProjectSettings({ v }: { v: WorkspaceView }) {
  return <div className="manager-layout settings-manager permissions-manager">
    <section className="manager-detail settings-detail">
      {v.fileAssociationsError && <p role="alert" className="settings-save-error">{v.fileAssociationsError}</p>}
      <div className="permission-settings-panel">
        <div className="settings-section permission-settings-section">
          <div className="permission-header">
            <div><p className="permissions-project">当前项目</p><strong className="permission-project-name">{v.activeProject.name}</strong></div>
            <span className={`permission-save-state${v.executionPolicyDirty ? " dirty" : ""}`}>{v.executionPolicyDirty ? "有未保存修改" : "已保存"}</span>
          </div>
          <p className="permission-settings-intro">选择项目隔离或本机完整访问，再决定哪些操作需要先问你。项目隔离包含完整项目和 .pi。</p>
          <div className="permission-control-list">
            <section className="permission-control-row">
              <div className="permission-control-copy"><span className="permission-step">01</span><div>
                <strong>执行模式</strong>
                <p>{v.executionModes.find(option => option.id === v.executionMode)?.description} Agent、App 和插件遵循同一项目边界；隔离不可用时不会降级到本机执行。</p>
              </div></div>
              <label className="permission-control-input"><span className="sr-only">执行模式</span>
                <select disabled={v.isSavingExecutionPolicy} value={v.executionMode} onChange={event => {
                  v.executionMode = event.currentTarget.value as typeof v.executionMode;
                  v.markExecutionPolicyDirty();
                }}>
                  {v.executionModes.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
                </select>
              </label>
            </section>
            <section className="permission-control-row permission-control-row-approval">
              <div className="permission-control-copy"><span className="permission-step">02</span><div>
                <strong>什么时候确认</strong>
                <p id="approval-mode-description" className="approval-mode-description">
                  {v.approvalMode === "smart" ? "普通文件读写、命令、外部工具和已启用扩展自动处理；明确拒绝的能力不会放行，凭据按账号与用途单独授权。"
                    : v.approvalMode === "manual" ? "读取文件无需确认；修改文件、运行命令、调用外部工具和启动扩展等先问你。"
                      : v.approvalMode === "trusted" ? "一般操作无需确认；明确拒绝的能力、文件范围及凭据账号授权仍生效。扩展不能修改宿主的授权规则。"
                        : "不弹出审批；没有授权的操作会停止，适合无人值守任务。"}
                </p>
              </div></div>
              <label className="permission-control-input"><span className="sr-only">哪些操作先问你</span>
                <select aria-describedby="approval-mode-description" disabled={v.isSavingExecutionPolicy} value={v.approvalMode} onChange={event => {
                  v.approvalMode = event.currentTarget.value as typeof v.approvalMode;
                  v.markExecutionPolicyDirty();
                }}>
                  <option value="smart">日常操作自动通过（推荐）</option><option value="manual">涉及修改或外部操作时确认</option>
                  <option value="trusted">一般操作无需确认（高级）</option>
                </select>
              </label>
            </section>
            <section className="permission-control-row">
              <div className="permission-control-copy"><span className="permission-step">03</span><div>
                <strong>审批等待时间</strong><p>你未点击时，操作会在此时间后取消，不会自动执行。</p>
              </div></div>
              <label className="permission-control-input"><span className="sr-only">审批等待时间</span>
                <select disabled={v.isSavingExecutionPolicy} value={v.approvalTimeoutMs} onChange={event => {
                  v.approvalTimeoutMs = Number(event.currentTarget.value);
                  v.markExecutionPolicyDirty();
                }}>
                  <option value={30000}>30 秒</option><option value={60000}>1 分钟（推荐）</option>
                  <option value={120000}>2 分钟</option><option value={300000}>5 分钟</option>
                </select>
              </label>
            </section>
          </div>
        </div>
        <SecurityRunnerSettings executionMode={v.executionMode} />
        <WorkspaceAccessPanel projectId={v.activeProjectId} />
        <ConnectedSecurityApprovalPanel activeSessionId={v.activeSessionId} sessions={v.securitySessions}
          plugins={v.securityPlugins} controller={v.securityQueue} />
      </div>
    </section>
  </div>;
});
