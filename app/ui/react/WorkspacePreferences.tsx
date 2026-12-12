import { observer } from "mobx-react-lite";
import { Globe, Mail } from "lucide-react";
import { version as pinoryVersion } from "../../../package.json";
import { BrandMark } from "./BrandMark";
import type { WorkspaceView } from "../app/workspace-controller";
import { OwnerAccountSettings } from "./settings-components";
import { AgentSettings } from "./AgentSettings";
import { BrowserProviderSettings } from "./BrowserProviderSettings";
import { setInterfaceLanguage, useInterfaceLanguagePreference } from "../app/interface-language";
import { interfaceLanguages, isInterfaceLanguage } from "../app/interface-catalogs";
import { useUiText } from "../app/interface-messages";

export function DeviceLanguageSettings() {
  const preference = useInterfaceLanguagePreference();
  const text = useUiText();
  return <div className="account-language-row">
    <div><label htmlFor="device-language">{text("language")}</label><small id="device-language-scope">{text("languageScope")}</small></div>
    <select id="device-language" aria-describedby="device-language-scope" value={preference} onChange={event => {
      const value = event.currentTarget.value;
      if (value === "system" || isInterfaceLanguage(value)) setInterfaceLanguage(value);
    }}>
      <option value="system">{text("system")}</option>
      {Object.entries(interfaceLanguages).map(([tag, { name }]) => <option key={tag} value={tag} lang={tag}>{name}</option>)}
    </select>
  </div>;
}

function AboutPinory() {
  const text = useUiText();
  return <section className="pinory-about" aria-labelledby="pinory-about-heading">
    <BrandMark size={36} />
    <div>
      <h2 id="pinory-about-heading">{text("aboutPinory")} <span>v{pinoryVersion}</span></h2>
      <div className="pinory-about-contact">
        <span>{text("pinoryAuthor", { name: "LiuXuan" })}</span>
        <a href="mailto:loyos@foxmail.com"><Mail size={14} aria-hidden="true" />loyos@foxmail.com</a>
        <a href="https://pinory.org/" target="_blank" rel="noopener noreferrer"><Globe size={14} aria-hidden="true" />pinory.org</a>
      </div>
    </div>
  </section>;
}

export const WorkspacePreferences = observer(function WorkspacePreferences({ v }: { v: WorkspaceView }) {
  const text = useUiText();
  if (v.activeSettingsPage === "account") {
    const accountServices = v.canEditGlobalSettings && v.activeProjectId ? v.authStatus?.accountServices : undefined;
    return <div className="general-settings-content"><OwnerAccountSettings key={`${v.activeProjectId}:${!!accountServices}`}
      projectId={v.activeProjectId} accountServices={accountServices} managedCenterUrl={v.authStatus?.externalLogin?.systemsUrl}
      devicePreference={<DeviceLanguageSettings />} user={v.authStatus?.user}
      onNameChanged={username => {
        const auth = v.authStatus;
        if (auth?.user?.provider === "local-owner") v.authStatus = { ...auth, user: { ...auth.user, username } };
      }} onServicesChanged={v.refreshServiceModels} />
      <AboutPinory />
    </div>;
  }

  if (v.activeSettingsPage === "agent") {
    return <div className="general-settings-content"><AgentSettings v={v} /></div>;
  }

  if (v.activeSettingsPage !== "applications") return null;
  return <div className="general-settings-content file-open-settings">
    {v.activeProjectId && v.authStatus?.user?.provider === "local-owner" && <BrowserProviderSettings key={v.activeProjectId} projectId={v.activeProjectId} />}
    {v.fileAssociationsError && <p role="alert" className="settings-save-error">{v.fileAssociationsError}</p>}
    <section className="file-association-settings" aria-labelledby="file-open-settings-heading">
      <header className="settings-content-heading">
        <div><h2 id="file-open-settings-heading">{text("defaultAppsHeading")}</h2><p>{text("defaultAppsHint")}</p></div>
      </header>
      {!v.fileAssociationsLoaded ? <p className="settings-inline-status" role="status">{text("reading")}</p>
        : !Object.keys(v.fileAssociations).length ? <p className="settings-empty-state">{text("noDefaultApps")}</p> : <div className="file-association-list">
          <div className="file-association-header" aria-hidden="true"><span>{text("fileType")}</span><span>{text("defaultApp")}</span><span /></div>
          {Object.entries(v.fileAssociations).map(([type, key]) => <div key={type} className="file-association-row">
            <code>{String(type).startsWith("name:") ? String(type).slice(5) : type === "inode/directory" ? text("folder") : type}</code>
            <select aria-label={text("defaultAppForType", { name: type })} disabled={v.isSavingExecutionPolicy}
              value={typeof v.fileAssociations[type] === "boolean" ? String(v.fileAssociations[type]) : v.fileAssociations[type] ?? ""}
              onChange={event => {
                const currentValue = v.fileAssociations[type];
                v.fileAssociations[type] = (typeof currentValue === "boolean" ? event.currentTarget.value === "true" : event.currentTarget.value) as typeof currentValue;
              }}>
              {!v.associationApps(String(type)).some(app => app.key === key) && <option value={String(key)}>{text("unavailableAppName", { name: String(v.apps.find(app => app.key === key)?.label ?? key) })}</option>}
              {v.associationApps(String(type)).map(app => <option key={app.key} value={String(app.key)}>{app.label}</option>)}
            </select>
            <button type="button" disabled={v.isSavingExecutionPolicy} onClick={() => v.removeFileAssociation(String(type))}>{text("removeAssociation")}</button>
          </div>)}
        </div>}
    </section>
  </div>;
});
