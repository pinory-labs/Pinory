import type { ReactNode } from "react";
import { observer } from "mobx-react-lite";
import type { WorkspaceViews } from "../../../resources/extension-runtime/workspace-theme-views";
import type { WorkspaceView } from "../app/workspace-controller";
import { clsx as cx } from "clsx";
import { settingsPageKey, workspacePageKey } from "./workspace-bindings";
import { SettingsPageFrame } from "./SettingsPageFrame";
import { useUiText } from "../app/interface-messages";
import { WorkspaceIcon } from "./workspace-components";
import { WorkspaceModelSettings } from "./WorkspaceModelSettings";
import { WorkspaceExtensionSettings } from "./WorkspaceExtensionSettings";
import { WorkspaceProjectSettings } from "./WorkspaceProjectSettings";
import { ProjectStorageSettings } from "./ProjectStorageSettings";
import { WorkspaceThemeSettings } from "./WorkspaceThemeSettings";
import { WorkspacePreferences } from "./WorkspacePreferences";

export const WorkspaceSettings = observer(function WorkspaceSettings({ v, inWindow, composed, personalLayout, views }: { v: WorkspaceView; inWindow?: boolean; composed?: boolean; personalLayout?: ReactNode; views?: WorkspaceViews }) {
  const text = useUiText();
  const page = v.activeSettingsPage;
  const extensionStatus = v.extensionTab === "apps" ? v.appSaveStatus : v.extensionSaveStatus;
  if (!page) return null;

  const showPreferenceActions = page === "agent" || page === "applications" || page === "permissions";
  const activePage = settingsPageKey(page);
  const className = page === "modelManager" ? "model-settings-dialog"
    : page === "skillManager" ? "extension-settings-dialog"
      : page === "appearance" ? "appearance-settings-dialog"
        : page === "projectStorage" ? "storage-settings-dialog"
        : page === "account" || page === "agent" || page === "applications" ? "general-settings-dialog" : "permission-settings-dialog";

  return <SettingsPageFrame
    inWindow={inWindow}
    views={views}
    sidebar={!inWindow && !composed && <button type="button" aria-label={text(v.sidebarToggleLabelKey)} title={text(v.sidebarToggleLabelKey)} onClick={() => v.toggleSidebar()} className="topbar-icon-button">
      <WorkspaceIcon kind="left-panel" />
    </button>}
    footer={page === "account" || page === "appearance" || page === "projectStorage" || page === "skillManager" && v.extensionTab === "skills" ? null : <>
      {showPreferenceActions && <>
        {v.settingsSaveError && <span role="alert" className="dialog-status error">{v.settingsSaveError}</span>}
        {(page === "agent" && v.promptSettingsDirty) || (page === "applications" && v.fileAssociationsDirty) || (page === "permissions" && v.executionPolicyDirty)
          ? <span className="dialog-status">{text("unsaved")}</span> : null}
        <button type="button" disabled={v.isSavingExecutionPolicy || page === "agent" && (v.promptSettingsState.loading || !v.promptSettingsDirty)
          || page === "applications" && (!v.fileAssociationsLoaded || !v.fileAssociationsDirty) || page === "permissions" && !v.executionPolicyDirty}
          onClick={() => { void v.saveExecutionPolicySettings(); }} className="primary dialog-save-button">
          {text(v.isSavingExecutionPolicy ? "savingSettings" : "saveSettings")}
        </button>
      </>}
      {page === "modelManager" && <>
        {v.modelSaveFeedback && <span className={cx("dialog-status", { error: v.modelSaveFeedback.tone === "error" })}>{text(v.modelSaveFeedback.key, v.modelSaveFeedback.args)}</span>}
        <button type="button" disabled={!v.modelsConfig || v.isLoadingModelScope || v.isDeletingModelProvider
          || v.isSavingModelProvider || v.isSavingCapabilityModels || (v.modelsConfig.activeScope === v.modelConfigScope && (v.editingModelTypes ? !v.isChatModelConfigDirty && !v.isCapabilityModelConfigDirty : !v.showModelDefaults && v.activeModelManagerTab === 'chat' ? !v.isChatModelConfigDirty : !v.isCapabilityModelConfigDirty))}
          onClick={() => { v.editingModelTypes ? void v.saveTypedModels() : v.isChatModelConfigDirty && !v.showModelDefaults && v.activeModelManagerTab === 'chat' ? void v.saveModelProvider() : void v.saveCapabilityModels(); }}
          className="primary dialog-save-button">{text(v.isSavingModelProvider || v.isSavingCapabilityModels ? "savingSettings" : "saveSettings")}</button>
      </>}
      {page === "skillManager" && <>
        {extensionStatus && <span className={cx("dialog-status", { error: extensionStatus.tone === "error" })}>{text(extensionStatus.key, extensionStatus.args)}</span>}
        {!v.skillAddMode && (v.extensionTab === "apps" || v.extensionTab === "plugins") && <button type="button"
          disabled={v.extensionTab === "apps" ? v.appAvailabilityBusy || !v.hasAppDraftChanges : v.isSavingExtensions || !v.hasExtensionDraftChanges}
          onClick={() => { v.extensionTab === "apps" ? void v.saveAppChanges() : void v.saveExtensionChanges(); }}
          className="primary dialog-save-button">{text(v.isSavingExtensions || v.appAvailabilityBusy ? "savingSettings" : "saveAndReload")}</button>}
      </>}
    </>}
    key={page}
    title={text(activePage)}
    subtitle={inWindow ? undefined : v.activeProject.name}
    returnLabel={v.settingsReturnLabel ? text("returnToNamedApp", { name: v.settingsReturnLabel }) : text("returnToConversation")}
    activePage={activePage}
    dirtyPages={{ agent: v.promptSettingsDirty, applications: v.fileAssociationsDirty, permissions: v.executionPolicyDirty }}
    pendingCount={v.securityPendingCount}
    busy={Boolean(v.settingsPageBusy)}
    inert={v.uninstallRequest !== null || v.pendingModelNavigation !== null || v.pendingSettingsLeave !== null}
    onNavigate={target => { void v.openSettingsPage(workspacePageKey(target)); }}
    onClose={() => { void v.closeSettingsPage(); }}
    className={className}>
    {page === "modelManager" ? <WorkspaceModelSettings v={v} />
      : page === "skillManager" ? <>
        <nav aria-label={text("extensionCategories")} className="extension-category-tabs">
          <button type="button" className={cx({ active: v.extensionTab === "apps" })} onClick={() => v.selectExtensionTab("apps")}>{text("apps")}</button>
          <button type="button" className={cx({ active: v.extensionTab === "plugins" })} onClick={() => v.selectExtensionTab("plugins")}>{text("plugins")}</button>
          <button type="button" className={cx({ active: v.extensionTab === "skills" })} onClick={() => v.selectExtensionTab("skills")}>Skill</button>
        </nav>
        <WorkspaceExtensionSettings v={v} />
      </>
        : page === "projectStorage" ? <ProjectStorageSettings key={v.activeProjectId} projectId={v.activeProjectId} projectName={v.activeProject.name} />
        : page === "permissions" ? <WorkspaceProjectSettings v={v} />
          : page === "appearance" ? <WorkspaceThemeSettings personalLayout={personalLayout} narrow={v.isMobileLayout} />
            : <WorkspacePreferences v={v} />}
  </SettingsPageFrame>;
});
