import { observer } from "mobx-react-lite";
import type { WorkspaceView } from "../app/workspace-controller";
import { clsx as cx } from "clsx";
import { settingsPageKey, workspacePageKey } from "./workspace-bindings";
import { SettingsPageFrame } from "./settings-components";
import { WorkspaceIcon } from "./workspace-components";
import { WorkspaceModelSettings } from "./WorkspaceModelSettings";
import { WorkspaceExtensionSettings } from "./WorkspaceExtensionSettings";
import { WorkspaceProjectSettings } from "./WorkspaceProjectSettings";
import { WorkspaceAppearanceSettings } from "./WorkspaceAppearanceSettings";
import { WorkspacePreferences } from "./WorkspacePreferences";

export const WorkspaceSettings = observer(function WorkspaceSettings({ v }: { v: WorkspaceView }) {
  const page = v.activeSettingsPage;
  if (!page) return null;

  const showPreferenceActions = page === "agent" || page === "applications" || page === "permissions";
  const title = page === "account" ? "账户"
    : page === "appearance" ? "外观"
      : page === "agent" ? "Agent"
        : page === "applications" ? "打开方式"
          : page === "modelManager" ? "模型"
            : page === "skillManager" ? "扩展" : "权限";
  const className = page === "modelManager" ? "model-settings-dialog"
    : page === "skillManager" ? "extension-settings-dialog"
      : page === "appearance" ? "appearance-settings-dialog"
        : page === "account" || page === "agent" || page === "applications" ? "general-settings-dialog" : "permission-settings-dialog";

  return <SettingsPageFrame
    sidebar={<button type="button" aria-label={v.sidebarToggleTitle} title={v.sidebarToggleTitle} onClick={() => v.toggleSidebar()} className="topbar-icon-button">
      <WorkspaceIcon kind="left-panel" />
    </button>}
    footer={page === "account" || page === "appearance" || page === "skillManager" && v.extensionTab === "skills" ? null : <>
      {showPreferenceActions && <>
        {v.settingsSaveError && <span role="alert" className="dialog-status error">{v.settingsSaveError}</span>}
        {(page === "agent" && v.promptSettingsDirty) || (page === "applications" && v.fileAssociationsDirty) || (page === "permissions" && v.executionPolicyDirty)
          ? <span className="dialog-status">有未保存修改</span> : null}
        <button type="button" disabled={v.isSavingExecutionPolicy || page === "agent" && (v.promptSettingsState.loading || !v.promptSettingsDirty)
          || page === "applications" && (!v.fileAssociationsLoaded || !v.fileAssociationsDirty) || page === "permissions" && !v.executionPolicyDirty}
          onClick={() => { void v.saveExecutionPolicySettings(); }} className="primary dialog-save-button">
          {v.isSavingExecutionPolicy ? "保存中" : "保存设置"}
        </button>
      </>}
      {page === "modelManager" && <>
        {v.modelSaveFeedback && <span className={cx("dialog-status", { error: v.modelSaveFeedback.includes("失败") })}>{v.modelSaveFeedback}</span>}
        <button type="button" disabled={v.modelConfigReadOnly || v.isDeletingModelProvider
          || (!v.showModelDefaults && v.activeModelManagerTab === "chat" ? v.isSavingModelProvider || !v.isChatModelConfigDirty : v.isSavingCapabilityModels || !v.isCapabilityModelConfigDirty)}
          onClick={() => { !v.showModelDefaults && v.activeModelManagerTab === "chat" ? void v.saveModelProvider() : void v.saveCapabilityModels(); }}
          className="primary dialog-save-button">{v.isSavingModelProvider || v.isSavingCapabilityModels ? "保存中" : "保存设置"}</button>
      </>}
      {page === "skillManager" && <>
        {(v.extensionTab === "apps" ? v.appSaveStatus : v.extensionSaveStatus) && <span className={cx("dialog-status", {
          error: (v.extensionTab === "apps" ? v.appSaveStatus : v.extensionSaveStatus).includes("失败"),
        })}>{v.extensionTab === "apps" ? v.appSaveStatus : v.extensionSaveStatus}</span>}
        {!v.skillAddMode && (v.extensionTab === "apps" || v.extensionTab === "plugins") && <button type="button"
          disabled={v.extensionTab === "apps" ? v.appAvailabilityBusy || !v.hasAppDraftChanges : v.isSavingExtensions || !v.hasExtensionDraftChanges}
          onClick={() => { v.extensionTab === "apps" ? void v.saveAppChanges() : void v.saveExtensionChanges(); }}
          className="primary dialog-save-button">{v.isSavingExtensions || v.appAvailabilityBusy ? "保存中" : "保存并重载"}</button>}
      </>}
    </>}
    key={page}
    title={title}
    subtitle={v.activeProject.name}
    returnLabel={v.settingsReturnLabel}
    activePage={settingsPageKey(page)}
    dirtyPages={{ agent: v.promptSettingsDirty, applications: v.fileAssociationsDirty, permissions: v.executionPolicyDirty }}
    pendingCount={v.securityPendingCount}
    busy={Boolean(v.settingsPageBusy)}
    inert={v.uninstallRequest !== null || v.pendingModelNavigation !== null || v.pendingSettingsLeave !== null}
    onNavigate={target => { void v.openSettingsPage(workspacePageKey(target)); }}
    onClose={() => { void v.closeSettingsPage(); }}
    className={className}>
    {page === "modelManager" ? <WorkspaceModelSettings v={v} />
      : page === "skillManager" ? <>
        <nav aria-label="扩展分类" className="extension-category-tabs">
          <button type="button" className={cx({ active: v.extensionTab === "apps" })} onClick={() => v.selectExtensionTab("apps")}>应用</button>
          <button type="button" className={cx({ active: v.extensionTab === "plugins" })} onClick={() => v.selectExtensionTab("plugins")}>插件</button>
          <button type="button" className={cx({ active: v.extensionTab === "skills" })} onClick={() => v.selectExtensionTab("skills")}>Skill</button>
        </nav>
        <WorkspaceExtensionSettings v={v} />
      </>
        : page === "permissions" ? <WorkspaceProjectSettings v={v} />
          : page === "appearance" ? <WorkspaceAppearanceSettings v={v} />
            : <WorkspacePreferences v={v} />}
  </SettingsPageFrame>;
});
