import { observer } from "mobx-react-lite";
import type { WorkspaceView } from "../app/workspace-controller";
import { OwnerAccountSettings } from "./settings-components";
import { AgentSettings } from "./AgentSettings";

export const WorkspacePreferences = observer(function WorkspacePreferences({ v }: { v: WorkspaceView }) {
  if (v.activeSettingsPage === "account") {
    return <div className="general-settings-content"><OwnerAccountSettings username={v.authStatus?.user?.username ?? ""} /></div>;
  }

  if (v.activeSettingsPage === "agent") {
    return <div className="general-settings-content"><AgentSettings v={v} /></div>;
  }

  if (v.activeSettingsPage !== "applications") return null;
  return <div className="general-settings-content file-open-settings">
    {v.fileAssociationsError && <p role="alert" className="settings-save-error">{v.fileAssociationsError}</p>}
    <section className="file-association-settings" aria-labelledby="file-open-settings-heading">
      <header className="settings-content-heading">
        <div><h2 id="file-open-settings-heading">默认打开方式</h2><p>为文件类型指定默认打开应用；打开文件时仍可临时选择其他应用。</p></div>
      </header>
      {!v.fileAssociationsLoaded ? <p className="settings-inline-status" role="status">正在读取…</p>
        : !Object.keys(v.fileAssociations).length ? <p className="settings-empty-state">尚未设置默认打开方式。</p> : <div className="file-association-list">
          <div className="file-association-header" aria-hidden="true"><span>文件类型</span><span>默认应用</span><span /></div>
          {Object.entries(v.fileAssociations).map(([type, key]) => <div key={type} className="file-association-row">
            <code>{String(type).startsWith("name:") ? String(type).slice(5) : type === "inode/directory" ? "文件夹" : type}</code>
            <select aria-label={`${type} 的默认应用`} disabled={v.isSavingExecutionPolicy}
              value={typeof v.fileAssociations[type] === "boolean" ? String(v.fileAssociations[type]) : v.fileAssociations[type] ?? ""}
              onChange={event => {
                const currentValue = v.fileAssociations[type];
                v.fileAssociations[type] = (typeof currentValue === "boolean" ? event.currentTarget.value === "true" : event.currentTarget.value) as typeof currentValue;
              }}>
              {!v.associationApps(String(type)).some(app => app.key === key) && <option value={String(key)}>{v.apps.find(app => app.key === key)?.label ?? key}（当前不可用）</option>}
              {v.associationApps(String(type)).map(app => <option key={app.key} value={String(app.key)}>{app.label}</option>)}
            </select>
            <button type="button" disabled={v.isSavingExecutionPolicy} onClick={() => v.removeFileAssociation(String(type))}>取消关联</button>
          </div>)}
        </div>}
    </section>
  </div>;
});
