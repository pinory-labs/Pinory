import { useUiText } from "../app/interface-messages";
import {observer} from 'mobx-react-lite';
import type {WorkspaceView} from '../app/workspace-controller';
import {clsx as cx} from 'clsx';
import {useState} from 'react';
import {ArrowUpRight, PackagePlus, Store} from 'lucide-react';
import {ExtensionSettingsSummary,ExtensionConfigForm,WorkspaceAccessPanel} from './settings-components';
import {ExtensionPanelFrame} from './ExtensionPanelFrame';
import {ExtensionLanguage} from './ResourceLanguage';

export const WorkspaceExtensionSettings=observer(function WorkspaceExtensionSettings({v}:{v:WorkspaceView}) {
  const text = useUiText();
const {selectedSkillUninstallResource}=v;
const [marketError, setMarketError] = useState('');
const openMarket = async (publication?: { kind: string; extensionId: string; scope?: string }) => {
  setMarketError('');
  const entry = v.apps.find(app => app.packageId === 'pinory-store');
  if (!entry?.enabled || !entry.available) {
    setMarketError(text("marketAppDisabled"));
    return;
  }
  try {
    const opened = await (publication ? v.navigateApp(entry, {
      action: 'publish', ...publication, scope: publication.scope === 'builtin' ? 'system' : publication.scope,
    }) : v.openApp(entry));
    if (!opened) setMarketError(text("marketOpenFailed"));
    else if (publication) v.closeDialog();
  } catch (error) {
    setMarketError(error instanceof Error ? error.message : text("marketOpenFailed"));
  }
};
const publish = (kind: string, extensionId?: string, scope?: string) =>
  extensionId && void openMarket({ kind, extensionId, scope });
const serviceStatus = v.projectServiceStatus;
const failedServices = serviceStatus?.failures.filter(service => v.extensionTab === (service.kind === 'app' ? 'apps' : 'plugins')) ?? [];
return (<div className={cx("manager-layout skill-manager",{ 'resource-import-active': v.skillAddMode })}>
<aside className="manager-list extension-manager-sidebar">
<div className="extension-manager-entries">
{(v.extensionTab === 'apps') ? (<>{(v.apps).map((app) => (<button key={app.key}
type="button"
onClick={() => { v.selectApp(app); }}
className={cx("manager-list-item skill-list-item",{ active: !v.skillAddMode && v.selectedApp?.key === app.key, muted: !app.enabled || !app.available })}><span className={cx("skill-status-dot",{ muted: !app.enabled || !app.available })} />
<strong >{app.label}
</strong>
</button>))}
{(!v.apps.length) ? (<div className={cx("manager-empty")}>{v.appCatalogError || v.appError || text("noScannedApps")}
</div>) : (null)}
</>) : (null)}
{(v.extensionTab === 'skills') ? (<><span className={cx("manager-group-label")}>{"Skill"}
</span>
{(v.isLoadingSkills) ? (<div className={cx("manager-empty")}>{text("loadingSkills")}
</div>) : ((v.skillError) ? (<div className={cx("manager-empty error")}>{v.skillError}
</div>) : (<>{(v.skills).map((skill) => (<button key={skill.filePath}
type="button"
onClick={() => { v.selectedSkillPath = skill.filePath;
v.skillAddMode = false;
v.skillPluginMode = false; }}
className={cx("manager-list-item skill-list-item",{ active: v.selectedSkillPath === skill.filePath, muted: skill.disableModelInvocation })}><span className={cx("skill-status-dot")} />
<strong >{skill.name}
</strong>
</button>))}
{(v.skills.length === 0) ? (<div className={cx("manager-empty")}>{text("noSkills")}
</div>) : (null)}
</>))}
</>) : (null)}
{(v.extensionTab === 'plugins') ? (<><span className={cx("manager-group-label")}>{text("plugins")}
</span>
{(v.extensionResources).map((resource) => (<button key={resource.path}
type="button"
onClick={() => { v.selectExtensionResource(resource); }}
className={cx("manager-list-item skill-list-item",{ active: v.skillPluginMode && v.selectedExtensionPath === resource.path })}><span className={cx("skill-status-dot",{ muted: !resource.enabled })} />
<strong >{resource.name}
</strong>
</button>))}
{(v.extensionResources.length === 0) ? (<div className={cx("manager-empty")}>{text("noScannedPlugins")}
</div>) : (null)}
</>) : (null)}
</div>
<div className="extension-manager-actions" role="group" aria-label={text("extensionActions")}>
<button type="button" className="extension-market-link" onClick={() => void openMarket()}>
  <Store size={15} aria-hidden="true" /><span>{text("extensionMarketplace")}</span><ArrowUpRight size={12} aria-hidden="true" />
</button>
<button type="button" aria-pressed={v.skillAddMode}
onClick={() => { v.skillAddMode = true;
v.skillPluginMode = false;
v.selectedSkillPath = '';
v.setResourceImportKind(v.extensionTab === 'skills' ? 'skill' : v.extensionTab === 'apps' ? 'app' : 'plugin'); }}>
  <PackagePlus size={15} aria-hidden="true" /><span>{v.extensionTab === 'skills' ? text("addSkill") : v.extensionTab === 'apps' ? text("importAppPackage") : text("importPluginPackage")}</span>
</button>
{marketError && <p className="manager-empty error" role="alert">{marketError}</p>}
</div>
</aside>
<section className={cx("manager-detail")}>
{v.extensionTab !== 'skills' && serviceStatus?.reconcileFailed && <p className="manager-empty error" role="status">{text("projectServicesSyncFailed")}</p>}
{failedServices.length > 0 && <p className="manager-empty error" role="status">{text("projectServicesFailed", {
  services: failedServices.map(service => `${service.extensionId}/${service.serviceId}`).join(", "),
})}</p>}
{(v.extensionTab === 'apps' && !v.skillAddMode) ? (<>{(v.appError) ? (<div className={cx("manager-empty error")}>{v.appError}
</div>) : (null)}
{(v.selectedApp) ? (<div className={cx("extension-detail")}><div className={cx("manager-title skill-detail-title")}><span ><strong >{v.selectedApp.label}
</strong>
<em >{{ system: text("builtIn"), global: text("globalInstall"), project: text("projectInstall") }[v.selectedApp.installationScope]}
{" · "}
{v.selectedApp.packageId}
{" · "}
{v.selectedApp.packageVersion || text("unversioned")}
</em>
</span>
<span className={cx("extension-toggle-group")}><button type="button" onClick={() => publish('app', v.selectedApp?.packageId, v.selectedApp?.installationScope)}>{text("publishToMarketplace")}</button>{(v.selectedApp.installationScope !== 'system') ? (<button type="button"
disabled={v.appAvailabilityBusy}
onClick={() => { void v.uninstallApp(v.selectedApp); }}
className={cx("manager-danger")}>{text("uninstall")}
</button>) : (null)}
{(v.selectedApp.hasBackgroundServices) ? (<button type="button"
disabled={v.appAvailabilityBusy || !v.selectedApp.available}
title={text("appBackgroundHint")}
onClick={() => { v.toggleAppBackground(v.selectedApp); }}
className={cx("skill-toggle labeled",{ active: v.appBackgroundEnabled(v.selectedApp) })}><em >{text("backgroundExecution")}
</em>
<span  />
</button>) : (null)}
<button type="button"
disabled={v.appAvailabilityBusy || !v.selectedApp.available}
title={text("currentProjectOnly")}
onClick={() => { v.toggleAppEnabled(v.selectedApp); }}
className={cx("skill-toggle labeled",{ active: v.selectedApp.available && v.appSettingEnabled(v.selectedApp) })}><em >{text("enable")}
</em>
<span  />
</button>
</span>
</div>
<nav role="tablist"
aria-label={text("appSettingsPage")}
onKeyDown={event => { v.handleSettingsTabsKeydown((event as unknown as KeyboardEvent)); }}
className={cx("extension-detail-tabs")}><button id="app-detail-tab-settings"
type="button"
role="tab"
aria-controls="app-detail-panel-settings"
aria-selected={v.extensionDetailTab === 'settings'}
tabIndex={v.extensionDetailTab === 'settings' ? 0 : -1}
onClick={() => { v.extensionDetailTab = 'settings'; }}>{text("settings")}
</button>
<button id="app-detail-tab-permissions"
type="button"
role="tab"
aria-controls="app-detail-panel-permissions"
aria-selected={v.extensionDetailTab === 'permissions'}
tabIndex={v.extensionDetailTab === 'permissions' ? 0 : -1}
onClick={() => { v.extensionDetailTab = 'permissions'; }}>{text("permissions")}
</button>
</nav>
<section id="app-detail-panel-settings"
role="tabpanel"
aria-labelledby="app-detail-tab-settings"
className={cx("extension-settings-panel")}
style={{ display: (v.extensionDetailTab === 'settings') ? undefined : 'none' }}><ExtensionSettingsSummary kind="app"
id={v.selectedApp.packageId}
description={v.selectedApp.description}
displayPath={v.selectedApp.displayPath}
skills={v.selectedApp.skills} />
{v.selectedApp.compatibilityError && <p className="manager-empty error" role="status">{v.selectedApp.compatibilityError}</p>}
<div className={cx("extension-app-actions")}><button type="button"
disabled={!v.selectedApp.available || !v.selectedApp.enabled}
onClick={() => { void v.openApp(v.selectedApp);
v.closeDialog(); }}
className={cx("primary")}>{text("openAction")}
</button>
<button type="button"
onClick={() => { v.togglePinnedApp(v.selectedApp); }}>{v.appIsPinned(v.selectedApp) ? text("unpin") : text("pinToFavorites")}
</button>
</div>
<div className={cx("extension-config-head")}><span ><strong >{text("appConfiguration")}
</strong>
<em >{text("effectiveExtensionSettingsHint")}
</em>
</span>
{(v.hiddenAppFieldCount) ? (<button type="button"
onClick={() => { v.appAdvancedOpen = !v.appAdvancedOpen; }}
className={cx("manager-add compact-add extension-advanced-toggle")}>{v.appAdvancedOpen ? text("collapseAdvancedConfiguration") : text("showAdvancedConfiguration")}
</button>) : (null)}
</div>
<ExtensionLanguage key={v.selectedApp.packageId} kind="app" id={v.selectedApp.packageId} languages={v.selectedApp.languages} />
{(v.selectedApp.configPanel && v.selectedApp.available && v.selectedApp.enabled) ? (<div className={cx("extension-panel-host")}><ExtensionPanelFrame src={v.appConfigPanelUrl(v.selectedApp)}
kind="app" packageId={v.selectedApp.packageId} languages={v.selectedApp.languages}
title={text("appConfigPanel")}
sandbox="allow-scripts allow-forms allow-same-origin allow-modals"
allow="clipboard-write"
className={cx("extension-config-panel-frame")}
style={{ height: `${v.selectedApp.configPanel.height || 640}px` }} />
</div>) : ((v.selectedApp.configPanel && !v.selectedApp.enabled) ? (<p className={cx("manager-empty detail")}>{text("appPanelNeedsEnable")}
</p>) : (null))}
{(v.selectedAppFields.length) ? (<ExtensionConfigForm key={v.selectedApp.packageId}
fields={v.visibleAppFields}
modelOptions={v.pluginModelOptionsForField}
onUpdate={v.updateAppConfigFieldValue} />) : ((!v.selectedApp.configPanel) ? (<div className={cx("manager-empty detail")}>{text("noConfigurableAppSettings")}
</div>) : (null))}
</section>
{(v.extensionDetailTab === 'permissions') ? (<section id="app-detail-panel-permissions"
role="tabpanel"
aria-labelledby="app-detail-tab-permissions"><WorkspaceAccessPanel projectId={v.activeProjectId}
sourceOnly={{ kind: 'app', id: v.selectedApp.packageId }} />
</section>) : (null)}
</div>) : (<div className={cx("manager-empty detail")}>{text("importFirstApp")}
</div>)}
</>) : ((v.extensionTab === 'plugins' && !v.skillAddMode) ? (<>{(v.extensionError) ? (<div className={cx("manager-empty error")}>{v.extensionError}
</div>) : (null)}
{(v.selectedExtension) ? (<div className={cx("extension-detail")}><div className={cx("manager-title skill-detail-title")}><span ><strong >{v.selectedExtension.name}
</strong>
<em >{v.extensionLevelLabel(v.selectedExtension)}
{" · "}
{v.selectedExtension.pluginId || v.selectedExtension.manifest?.id}
{" · "}
{v.selectedExtension.manifest?.version || text("unversioned")}
</em>
</span>
<span className={cx("extension-toggle-group")}><button type="button" onClick={() => publish('plugin', v.selectedExtension?.pluginId || v.selectedExtension?.manifest?.id)}>{text("publishToMarketplace")}</button>{(v.selectedExtension.canUninstall) ? (<button type="button"
disabled={v.isSavingExtensions}
onClick={() => { void v.uninstallExtensionResource(v.selectedExtension); }}
className={cx("manager-danger")}>{text("uninstall")}
</button>) : (null)}
{(v.extensionHasBackground(v.selectedExtension)) ? (<button type="button"
disabled={v.isSavingExtensions || !!v.selectedExtension.compatibilityError}
title={text("pluginBackgroundHint")}
onClick={() => { v.toggleExtensionBackground(v.selectedExtension); }}
className={cx("skill-toggle labeled",{ active: v.extensionBackgroundEnabled(v.selectedExtension) })}><em >{text("backgroundExecution")}
</em>
<span  />
</button>) : (null)}
<button type="button"
disabled={v.isSavingExtensions || !!v.selectedExtension.compatibilityError}
title={text("currentProjectOnly")}
onClick={() => { void v.toggleExtensionResource(v.selectedExtension); }}
className={cx("skill-toggle labeled",{ active: !v.selectedExtension.compatibilityError && v.extensionSettingEnabled(v.selectedExtension) })}><em >{text("enable")}
</em>
<span  />
</button>
</span>
</div>
<nav role="tablist"
aria-label={text("pluginSettingsPage")}
onKeyDown={event => { v.handleSettingsTabsKeydown((event as unknown as KeyboardEvent)); }}
className={cx("extension-detail-tabs")}><button id="plugin-detail-tab-settings"
type="button"
role="tab"
aria-controls="plugin-detail-panel-settings"
aria-selected={v.extensionDetailTab === 'settings'}
tabIndex={v.extensionDetailTab === 'settings' ? 0 : -1}
onClick={() => { v.extensionDetailTab = 'settings'; }}>{text("settings")}
</button>
<button id="plugin-detail-tab-permissions"
type="button"
role="tab"
aria-controls="plugin-detail-panel-permissions"
aria-selected={v.extensionDetailTab === 'permissions'}
tabIndex={v.extensionDetailTab === 'permissions' ? 0 : -1}
onClick={() => { v.extensionDetailTab = 'permissions'; }}>{text("permissions")}
</button>
</nav>
<section id="plugin-detail-panel-settings"
role="tabpanel"
aria-labelledby="plugin-detail-tab-settings"
className={cx("extension-settings-panel")}
style={{ display: (v.extensionDetailTab === 'settings') ? undefined : 'none' }}><ExtensionSettingsSummary kind="plugin"
id={v.selectedExtension.pluginId || v.selectedExtension.manifest?.id || ''}
description={v.selectedExtension.description}
displayPath={v.selectedExtension.displayPath || text("pathUnavailable")}
skills={v.selectedExtension.manifest?.skills || []} />
{v.selectedExtension.compatibilityError && <p className="manager-empty error" role="status">{v.selectedExtension.compatibilityError}</p>}
{(v.selectedExtension.manifest?.mcp?.servers) ? (<div className={cx("extension-mcp-list")}><div className={cx("extension-config-head compact")}><span ><strong >{"MCP"}
</strong>
<em >{text("pluginBackgroundLifecycle")}
</em>
</span>
</div>
{(Object.entries(v.selectedExtension.manifest.mcp.servers)).map(([serverName,server]) => (<div key={serverName}
className={cx("extension-mcp-card")}><span ><strong >{serverName}
</strong>
<em >{server.transport}
</em>
</span>
<code >{v.mcpServerSummary(server)}
</code>
<small title={v.mcpServerRuntimeTitle(v.selectedExtension, serverName)}>{v.mcpServerRuntimeLabel(v.selectedExtension, serverName)}
</small>
</div>))}
</div>) : (null)}
<div className={cx("extension-config-head")}><span ><strong >{text("pluginConfiguration")}
</strong>
<em >{text("effectiveExtensionSettingsHint")}
</em>
</span>
{(v.hiddenExtensionFieldCount > 0) ? (<button type="button"
onClick={() => { v.extensionAdvancedOpen = !v.extensionAdvancedOpen; }}
className={cx("manager-add compact-add extension-advanced-toggle")}>{v.extensionAdvancedOpen ? text("collapseAdvancedConfiguration") : text("showAdvancedConfiguration")}
</button>) : (null)}
</div>
{v.selectedExtension.manifest && <ExtensionLanguage key={v.selectedExtension.manifest.id} kind="plugin" id={v.selectedExtension.manifest.id} languages={v.selectedExtension.manifest.languages} />}
{(v.selectedExtension.manifest?.configPanel && v.selectedExtension.enabled) ? (<div className={cx("extension-panel-host")}><ExtensionPanelFrame src={v.extensionConfigPanelUrl(v.selectedExtension)}
kind="plugin" packageId={v.selectedExtension.manifest.id} languages={v.selectedExtension.manifest.languages}
title={text("pluginConfigPanel")}
sandbox="allow-scripts allow-forms allow-same-origin allow-modals"
allow="clipboard-write"
className={cx("extension-config-panel-frame")}
style={{ height: v.extensionConfigPanelHeight(v.selectedExtension) }} />
</div>) : ((v.selectedExtension.manifest?.configPanel && !v.selectedExtension.enabled) ? (<p className={cx("manager-empty detail")}>{text("pluginPanelNeedsEnable")}
</p>) : (null))}
{(v.selectedExtensionHasConfig) ? (<ExtensionConfigForm key={v.selectedExtension.path}
fields={v.visibleExtensionFields}
modelOptions={v.pluginModelOptionsForField}
onUpdate={v.updateExtensionConfigFieldValue} />) : ((!v.selectedExtension.manifest?.configPanel) ? (<div className={cx("manager-empty detail")}>{text("noConfigurablePluginSettings")}
</div>) : (null))}
</section>
{(v.extensionDetailTab === 'permissions') ? (<section id="plugin-detail-panel-permissions"
role="tabpanel"
aria-labelledby="plugin-detail-tab-permissions">{(v.selectedExtension.pluginId || v.selectedExtension.manifest?.id) ? (<WorkspaceAccessPanel projectId={v.activeProjectId}
sourceOnly={{ kind: 'plugin', id: v.selectedExtension.pluginId || v.selectedExtension.manifest?.id || '' }} />) : (<p className={cx("manager-empty detail")}>{text("standaloneExtensionPermissions")}
</p>)}
</section>) : (null)}
</div>) : (<div className={cx("manager-empty detail")}>{text("noScannedPlugins")}
</div>)}
</>) : ((v.skillAddMode) ? (<><div className={cx("manager-title skill-detail-title")}><span ><strong >{v.extensionTab === 'skills' ? text("addSkill") : v.extensionTab === 'apps' ? text("importAppPackage") : text("importPluginPackage")}
</strong>
</span>
</div>
{(v.extensionTab === 'skills') ? (<nav role="tablist"
aria-label={text("skillImportMethod")}
onKeyDown={event => { v.handleSettingsTabsKeydown((event as unknown as KeyboardEvent)); }}
className={cx("extension-detail-tabs")}><button id="skill-add-tab-search"
type="button"
role="tab"
aria-controls="skill-add-panel-search"
aria-selected={v.skillAddSource === 'search'}
tabIndex={v.skillAddSource === 'search' ? 0 : -1}
onClick={() => { v.skillAddSource = 'search'; }}>{text("searchOnline")}
</button>
<button id="skill-add-tab-local"
type="button"
role="tab"
aria-controls="skill-add-panel-local"
aria-selected={v.skillAddSource === 'local'}
tabIndex={v.skillAddSource === 'local' ? 0 : -1}
onClick={() => { v.skillAddSource = 'local'; }}>{text("localImport")}
</button>
</nav>) : (null)}
{(v.extensionTab === 'skills' && v.skillAddSource === 'search') ? (<section id="skill-add-panel-search"
role="tabpanel"
aria-labelledby="skill-add-tab-search"
className={cx("skill-discovery-panel")}><div className={cx("resource-import-field")}><span id="skill-search-scope-label"
className={cx("resource-import-label")}>{text("installLocation")}
</span>
<div role="group"
aria-labelledby="skill-search-scope-label"
className={cx("skill-scope-tabs")}><button type="button"
aria-pressed={v.skillInstallScope === 'project'}
onClick={() => { v.skillInstallScope = 'project'; }}
className={cx({ active: v.skillInstallScope === 'project' })}>{text("currentProject")}
</button>
<button type="button"
aria-pressed={v.skillInstallScope === 'global'}
onClick={() => { v.skillInstallScope = 'global'; }}
className={cx({ active: v.skillInstallScope === 'global' })}>{text("globalScope")}
</button>
</div>
</div>
<div className={cx("resource-import-field")}><label htmlFor="skill-add-search"
className={cx("resource-import-label")}>{text("searchSkills")}
</label>
<div className={cx("skill-search-row")}><input id="skill-add-search"
type="text"
placeholder={text("skillSearchExample")}
value={typeof v.skillSearchQuery==='boolean'?String(v.skillSearchQuery):v.skillSearchQuery ?? ''}
onKeyDown={event => { if(event.key!=="Enter")return;v.searchSkills(); }}
onChange={event => {const currentValue=v.skillSearchQuery;v.skillSearchQuery=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}} />
<button type="button"
disabled={v.isSearchingSkills || !v.skillSearchQuery.trim()}
onClick={() => { void v.searchSkills(); }}>{v.isSearchingSkills ? text("searching") : text("searchAction")}
</button>
</div>
<p className={cx("resource-import-hint")}>{text("skillSearchHint")}
</p>
</div>
{(v.skillSearchError) ? (<div className={cx("manager-empty error")}>{v.skillSearchError}
</div>) : (null)}
{(v.skillSearchResults.length > 0) ? (<div className={cx("skill-search-results")}>{(v.skillSearchResults).map((result) => (<div key={result.package}
className={cx("skill-search-result")}><span ><strong >{result.package.split('@').pop()}
</strong>
<em >{result.package}
</em>
</span>
<small >{result.installs}
</small>
<button type="button"
disabled={!!v.installingSkillPackage}
onClick={() => { void v.installSkillPackage(result); }}>{v.installingSkillPackage === result.package ? text("installing") : text("installAction")}
</button>
</div>))}
</div>) : (null)}
</section>) : (null)}
{(v.extensionTab !== 'skills' || v.skillAddSource === 'local') ? (<section id={v.extensionTab === 'skills' ? 'skill-add-panel-local' : undefined}
role={v.extensionTab === 'skills' ? 'tabpanel' : undefined}
aria-labelledby={v.extensionTab === 'skills' ? 'skill-add-tab-local' : undefined}
className={cx("resource-import-panel")}><div className={cx("resource-import-field")}><span id="resource-import-scope-label"
className={cx("resource-import-label")}>{text("installLocation")}
</span>
<div role="group"
aria-labelledby="resource-import-scope-label"
className={cx("skill-scope-tabs")}><button type="button"
aria-pressed={v.resourceImportScope === 'project'}
onClick={() => { v.setResourceImportScope('project'); }}
className={cx({ active: v.resourceImportScope === 'project' })}>{text("currentProject")}
</button>
<button type="button"
aria-pressed={v.resourceImportScope === 'global'}
onClick={() => { v.setResourceImportScope('global'); }}
className={cx({ active: v.resourceImportScope === 'global' })}>{text("globalScope")}
</button>
</div>
</div>
<div className={cx("resource-import-field")}><label htmlFor="resource-import-path"
className={cx("resource-import-label")}>{text("sourcePath")}
</label>
<div className={cx("skill-search-row resource-import-row")}><input id="resource-import-path"
type="text"
placeholder={text("fullPathHint")}
aria-describedby="resource-import-path-hint"
spellCheck="false"
value={typeof v.resourceImportPath==='boolean'?String(v.resourceImportPath):v.resourceImportPath ?? ''}
onInput={() => { v.resourceImportPreview = null;
v.resourceImportError = ''; }}
onKeyDown={event => { if(event.key!=="Enter")return;v.previewResourceImport(); }}
onChange={event => {const currentValue=v.resourceImportPath;v.resourceImportPath=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}} />
<button type="button"
disabled={v.isPreviewingResourceImport || !v.resourceImportPath.trim()}
onClick={() => { void v.previewResourceImport(); }}>{v.isPreviewingResourceImport ? text("checkingImport") : text("checkAndPreview")}
</button>
</div>
<p id="resource-import-path-hint"
className={cx("resource-import-hint")}>{v.resourceImportKind === 'app' ? text("appImportHint") : v.resourceImportKind === 'plugin' ? text("pluginImportHint") : text("skillImportHint")}
{text("localImportPathHint")}
</p>
</div>
{(v.resourceImportError) ? (<div className={cx("manager-empty error")}>{v.resourceImportError}
</div>) : (null)}
{(v.resourceImportPreview) ? (<div className={cx("resource-import-preview")}><div className={cx("list-row")}><strong >{text("agentName")}
</strong>
<span >{v.resourceImportPreview.name}
</span>
</div>
<div className={cx("list-row")}><strong >{text("extensionSource")}
</strong>
<span >{v.resourceImportPreview.manifestFormat === 'openclaw' ? 'OpenClaw manifest' : v.resourceImportPreview.kind === 'plugin' ? 'plugin.json' : v.resourceImportPreview.kind === 'app' ? 'app.json' : 'SKILL.md'}
</span>
</div>
<div className={cx("list-row")}><strong >{text("installTo")}
</strong>
<span >{v.resourceImportPreview.targetLabel}
</span>
</div>
{(v.resourceImportPreview.skills.length) ? (<div className={cx("list-row")}><strong >{text("bundledSkills")}
</strong>
<span >{v.resourceImportPreview.skills.join('、')}
</span>
</div>) : (null)}
<div className={cx("resource-import-actions")}>{(v.resourceImportPreview.exists) ? (<label className={cx("check-line compact-check")}><input type="checkbox"
checked={Boolean(v.resourceImportOverwrite)}
onChange={event => {const currentValue=v.resourceImportOverwrite;v.resourceImportOverwrite=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.checked)) as typeof currentValue;}} />
<span >{text("replaceExistingTarget")}
</span>
</label>) : (null)}
<button type="button"
disabled={v.isApplyingResourceImport || (v.resourceImportPreview.exists && !v.resourceImportOverwrite)}
onClick={() => { void v.applyResourceImport(); }}
className={cx("primary")}>{v.isApplyingResourceImport ? text("importing") : text("confirmImport")}
</button>
</div>
{(v.resourceImportPreview.warnings).map((warning) => (<p key={warning}
className={cx("settings-note")}>{warning}
</p>))}
</div>) : (null)}
</section>) : (null)}
</>) : ((v.selectedSkill) ? (<><div className={cx("manager-title skill-detail-title")}><span ><strong >{v.selectedSkill.name}
</strong>
<em >{v.skillSourceLabel(v.selectedSkill)}
</em>
</span>
<span className={cx("extension-toggle-group")}><button type="button" onClick={() => publish('skill', v.selectedSkill?.name)}>{text("publishToMarketplace")}</button>{(selectedSkillUninstallResource) ? (<button type="button"
disabled={v.isSavingExtensions}
onClick={() => { v.uninstallExtensionResource(selectedSkillUninstallResource); }}
className={cx("manager-danger")}>{text("uninstall")}
</button>) : (null)}
<button type="button"
disabled={v.skillTogglePath === v.selectedSkill.filePath || !v.skillCanToggleModelInvocation(v.selectedSkill)}
title={v.skillToggleTitle(v.selectedSkill)}
onClick={() => { void v.toggleSkillModelInvocation(v.selectedSkill); }}
className={cx("skill-toggle labeled",{ active: !v.selectedSkill.disableModelInvocation })}><em >{v.selectedSkill.disableModelInvocation ? text("closeAction") : text("turnOn")}
</em>
<span  />
</button>
</span>
</div>
{(v.skillError) ? (<div className={cx("manager-empty error")}>{v.skillError}
</div>) : (null)}
<div className={cx("skill-detail-block")}><small >{text("pathLabel")}
</small>
<code >{v.selectedSkill.displayPath ?? v.shortPath(v.selectedSkill.filePath)}
</code>
</div>
<div className={cx("skill-detail-block")}><small >{text("descriptionLabel")}
</small>
<p >{v.selectedSkill.description || text("noDescription")}
</p>
</div>
<div className={cx("skill-detail-block")}><small >{text("modelVisibility")}
</small>
<p >{v.selectedSkill.disableModelInvocation ? text("manualSkillVisibility") : text("autoSkillVisibility")}
</p>
</div>
</>) : (<div className={cx("manager-empty detail")}>{text("chooseSkillForDetails")}
</div>))))}
</section>
</div>);
});
