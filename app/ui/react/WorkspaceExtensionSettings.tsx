import {observer} from 'mobx-react-lite';
import type {WorkspaceView} from '../app/workspace-controller';
import {clsx as cx} from 'clsx';
import {ExtensionSettingsSummary,ExtensionConfigForm,WorkspaceAccessPanel} from './settings-components';

export const WorkspaceExtensionSettings=observer(function WorkspaceExtensionSettings({v}:{v:WorkspaceView}) {
const {selectedSkillUninstallResource}=v;
return (<div className={cx("manager-layout skill-manager",{ 'resource-import-active': v.skillAddMode })}><aside className={cx("manager-list")}>{(v.extensionTab === 'apps') ? (<>{(v.apps).map((app) => (<button key={app.key}
type="button"
onClick={() => { v.selectApp(app); }}
className={cx("manager-list-item skill-list-item",{ active: v.selectedApp?.key === app.key, muted: !app.enabled || !app.available })}><span className={cx("skill-status-dot",{ muted: !app.enabled || !app.available })} />
<strong >{app.label}
</strong>
</button>))}
{(!v.apps.length) ? (<div className={cx("manager-empty")}>{v.appCatalogError || v.appError || '没有扫描到应用。导入含 app.json 的应用包后即可使用。'}
</div>) : (null)}
</>) : (null)}
{(v.extensionTab === 'skills') ? (<><span className={cx("manager-group-label")}>{"Skill"}
</span>
{(v.isLoadingSkills) ? (<div className={cx("manager-empty")}>{"正在加载 Skill..."}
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
{(v.skills.length === 0) ? (<div className={cx("manager-empty")}>{"当前没有 Skill。"}
</div>) : (null)}
</>))}
</>) : (null)}
{(v.extensionTab === 'plugins') ? (<><span className={cx("manager-group-label")}>{"插件"}
</span>
{(v.extensionResources).map((resource) => (<button key={resource.path}
type="button"
onClick={() => { v.selectExtensionResource(resource); }}
className={cx("manager-list-item skill-list-item",{ active: v.skillPluginMode && v.selectedExtensionPath === resource.path })}><span className={cx("skill-status-dot",{ muted: !resource.enabled })} />
<strong >{resource.name}
</strong>
</button>))}
{(v.extensionResources.length === 0) ? (<div className={cx("manager-empty")}>{"没有扫描到插件。"}
</div>) : (null)}
</>) : (null)}
<button type="button"
onClick={() => { v.skillAddMode = true;
v.skillPluginMode = false;
v.selectedSkillPath = '';
v.setResourceImportKind(v.extensionTab === 'skills' ? 'skill' : v.extensionTab === 'apps' ? 'app' : 'plugin'); }}
className={cx("manager-list-item skill-add-item",{ active: v.skillAddMode })}><strong >{v.extensionTab === 'skills' ? '添加 Skill' : v.extensionTab === 'apps' ? '导入应用包' : '导入插件包'}
</strong>
</button>
</aside>
<section className={cx("manager-detail")}>{(v.extensionTab === 'apps' && !v.skillAddMode) ? (<>{(v.appError) ? (<div className={cx("manager-empty error")}>{v.appError}
</div>) : (null)}
{(v.selectedApp) ? (<div className={cx("extension-detail")}><div className={cx("manager-title skill-detail-title")}><span ><strong >{v.selectedApp.label}
</strong>
<em >{{ system: '内置', global: '全局安装', project: '项目安装' }[v.selectedApp.installationScope]}
{" · "}
{v.selectedApp.packageId}
{" · "}
{v.selectedApp.packageVersion || '未标记版本'}
</em>
</span>
<span className={cx("extension-toggle-group")}>{(v.selectedApp.installationScope !== 'system') ? (<button type="button"
disabled={v.appAvailabilityBusy}
onClick={() => { void v.uninstallApp(v.selectedApp); }}
className={cx("manager-danger")}>{"卸载"}
</button>) : (null)}
{(v.selectedApp.hasBackgroundServices) ? (<button type="button"
disabled={v.appAvailabilityBusy}
title="允许当前项目定时工作或消息监听；关闭后仍可手动使用应用"
onClick={() => { v.toggleAppBackground(v.selectedApp); }}
className={cx("skill-toggle labeled",{ active: v.appBackgroundEnabled(v.selectedApp) })}><em >{"后台运行"}
</em>
<span  />
</button>) : (null)}
<button type="button"
disabled={v.appAvailabilityBusy}
title="仅影响当前项目"
onClick={() => { v.toggleAppEnabled(v.selectedApp); }}
className={cx("skill-toggle labeled",{ active: v.appSettingEnabled(v.selectedApp) })}><em >{"启用"}
</em>
<span  />
</button>
</span>
</div>
<nav role="tablist"
aria-label="应用设置页面"
onKeyDown={event => { v.handleSettingsTabsKeydown((event as unknown as KeyboardEvent)); }}
className={cx("extension-detail-tabs")}><button id="app-detail-tab-settings"
type="button"
role="tab"
aria-controls="app-detail-panel-settings"
aria-selected={v.extensionDetailTab === 'settings'}
tabIndex={v.extensionDetailTab === 'settings' ? 0 : -1}
onClick={() => { v.extensionDetailTab = 'settings'; }}>{"设置"}
</button>
<button id="app-detail-tab-permissions"
type="button"
role="tab"
aria-controls="app-detail-panel-permissions"
aria-selected={v.extensionDetailTab === 'permissions'}
tabIndex={v.extensionDetailTab === 'permissions' ? 0 : -1}
onClick={() => { v.extensionDetailTab = 'permissions'; }}>{"权限"}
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
<div className={cx("extension-app-actions")}><button type="button"
disabled={!v.selectedApp.available || !v.selectedApp.enabled}
onClick={() => { void v.openApp(v.selectedApp);
v.closeDialog(); }}
className={cx("primary")}>{"打开"}
</button>
<button type="button"
onClick={() => { v.togglePinnedApp(v.selectedApp); }}>{v.appIsPinned(v.selectedApp) ? '取消固定' : '固定到常用'}
</button>
</div>
<div className={cx("extension-config-head")}><span ><strong >{"应用配置"}
</strong>
<em >{"当前项目的有效配置；按系统、全局、项目依次覆盖，保存时只写项目差异"}
</em>
</span>
{(v.hiddenAppFieldCount) ? (<button type="button"
onClick={() => { v.appAdvancedOpen = !v.appAdvancedOpen; }}
className={cx("manager-add compact-add extension-advanced-toggle")}>{v.appAdvancedOpen ? '收起高级配置' : '显示高级配置'}
</button>) : (null)}
</div>
{(v.selectedApp.configPanel && v.selectedApp.enabled) ? (<div className={cx("extension-panel-host")}><iframe src={v.appConfigPanelUrl(v.selectedApp)}
title="应用配置面板"
sandbox="allow-scripts allow-forms allow-same-origin allow-modals"
allow="clipboard-write"
className={cx("extension-config-panel-frame")}
style={{ height: `${v.selectedApp.configPanel.height || 640}px` }} />
</div>) : ((v.selectedApp.configPanel && !v.selectedApp.enabled) ? (<p className={cx("manager-empty detail")}>{"启用并保存后可使用应用面板。"}
</p>) : (null))}
{(v.selectedAppFields.length) ? (<ExtensionConfigForm key={v.selectedApp.packageId}
fields={v.visibleAppFields}
modelOptions={v.pluginModelOptionsForField}
onUpdate={v.updateAppConfigFieldValue} />) : ((!v.selectedApp.configPanel) ? (<div className={cx("manager-empty detail")}>{"这个应用没有声明可配置项。"}
</div>) : (null))}
</section>
{(v.extensionDetailTab === 'permissions') ? (<section id="app-detail-panel-permissions"
role="tabpanel"
aria-labelledby="app-detail-tab-permissions"><WorkspaceAccessPanel projectId={v.activeProjectId}
sourceOnly={{ kind: 'app', id: v.selectedApp.packageId }} />
</section>) : (null)}
</div>) : (<div className={cx("manager-empty detail")}>{"导入应用包以添加应用。"}
</div>)}
</>) : ((v.extensionTab === 'plugins' && !v.skillAddMode) ? (<>{(v.extensionError) ? (<div className={cx("manager-empty error")}>{v.extensionError}
</div>) : (null)}
{(v.selectedExtension) ? (<div className={cx("extension-detail")}><div className={cx("manager-title skill-detail-title")}><span ><strong >{v.selectedExtension.name}
</strong>
<em >{v.extensionLevelLabel(v.selectedExtension)}
{" · "}
{v.selectedExtension.pluginId || v.selectedExtension.manifest?.id}
{" · "}
{v.selectedExtension.manifest?.version || '未标记版本'}
</em>
</span>
<span className={cx("extension-toggle-group")}>{(v.selectedExtension.canUninstall) ? (<button type="button"
disabled={v.isSavingExtensions}
onClick={() => { void v.uninstallExtensionResource(v.selectedExtension); }}
className={cx("manager-danger")}>{"卸载"}
</button>) : (null)}
{(v.extensionHasBackground(v.selectedExtension)) ? (<button type="button"
disabled={v.isSavingExtensions}
title="允许当前项目定时工作或消息监听；关闭后仍可手动使用插件"
onClick={() => { v.toggleExtensionBackground(v.selectedExtension); }}
className={cx("skill-toggle labeled",{ active: v.extensionBackgroundEnabled(v.selectedExtension) })}><em >{"后台运行"}
</em>
<span  />
</button>) : (null)}
<button type="button"
disabled={v.isSavingExtensions}
title="仅影响当前项目"
onClick={() => { void v.toggleExtensionResource(v.selectedExtension); }}
className={cx("skill-toggle labeled",{ active: v.extensionSettingEnabled(v.selectedExtension) })}><em >{"启用"}
</em>
<span  />
</button>
</span>
</div>
<nav role="tablist"
aria-label="插件设置页面"
onKeyDown={event => { v.handleSettingsTabsKeydown((event as unknown as KeyboardEvent)); }}
className={cx("extension-detail-tabs")}><button id="plugin-detail-tab-settings"
type="button"
role="tab"
aria-controls="plugin-detail-panel-settings"
aria-selected={v.extensionDetailTab === 'settings'}
tabIndex={v.extensionDetailTab === 'settings' ? 0 : -1}
onClick={() => { v.extensionDetailTab = 'settings'; }}>{"设置"}
</button>
<button id="plugin-detail-tab-permissions"
type="button"
role="tab"
aria-controls="plugin-detail-panel-permissions"
aria-selected={v.extensionDetailTab === 'permissions'}
tabIndex={v.extensionDetailTab === 'permissions' ? 0 : -1}
onClick={() => { v.extensionDetailTab = 'permissions'; }}>{"权限"}
</button>
</nav>
<section id="plugin-detail-panel-settings"
role="tabpanel"
aria-labelledby="plugin-detail-tab-settings"
className={cx("extension-settings-panel")}
style={{ display: (v.extensionDetailTab === 'settings') ? undefined : 'none' }}><ExtensionSettingsSummary kind="plugin"
id={v.selectedExtension.pluginId || v.selectedExtension.manifest?.id || ''}
description={v.selectedExtension.description}
displayPath={v.selectedExtension.displayPath || '路径暂不可用'}
skills={v.selectedExtension.manifest?.skills || []} />
{(v.selectedExtension.manifest?.mcp?.servers) ? (<div className={cx("extension-mcp-list")}><div className={cx("extension-config-head compact")}><span ><strong >{"MCP"}
</strong>
<em >{"随插件启用加载，停用时不启动、不注册工具"}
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
<div className={cx("extension-config-head")}><span ><strong >{"插件配置"}
</strong>
<em >{"当前项目的有效配置；按系统、全局、项目依次覆盖，保存时只写项目差异"}
</em>
</span>
{(v.hiddenExtensionFieldCount > 0) ? (<button type="button"
onClick={() => { v.extensionAdvancedOpen = !v.extensionAdvancedOpen; }}
className={cx("manager-add compact-add extension-advanced-toggle")}>{v.extensionAdvancedOpen ? '收起高级配置' : '显示高级配置'}
</button>) : (null)}
</div>
{(v.selectedExtension.manifest?.configPanel && v.selectedExtension.enabled) ? (<div className={cx("extension-panel-host")}><iframe src={v.extensionConfigPanelUrl(v.selectedExtension)}
title="插件配置面板"
sandbox="allow-scripts allow-forms allow-same-origin allow-modals"
allow="clipboard-write"
className={cx("extension-config-panel-frame")}
style={{ height: v.extensionConfigPanelHeight(v.selectedExtension) }} />
</div>) : ((v.selectedExtension.manifest?.configPanel && !v.selectedExtension.enabled) ? (<p className={cx("manager-empty detail")}>{"启用并保存后可使用插件面板。"}
</p>) : (null))}
{(v.selectedExtensionHasConfig) ? (<ExtensionConfigForm key={v.selectedExtension.path}
fields={v.visibleExtensionFields}
modelOptions={v.pluginModelOptionsForField}
onUpdate={v.updateExtensionConfigFieldValue} />) : ((!v.selectedExtension.manifest?.configPanel) ? (<div className={cx("manager-empty detail")}>{"这个插件没有声明可配置项。"}
</div>) : (null))}
</section>
{(v.extensionDetailTab === 'permissions') ? (<section id="plugin-detail-panel-permissions"
role="tabpanel"
aria-labelledby="plugin-detail-tab-permissions">{(v.selectedExtension.pluginId || v.selectedExtension.manifest?.id) ? (<WorkspaceAccessPanel projectId={v.activeProjectId}
sourceOnly={{ kind: 'plugin', id: v.selectedExtension.pluginId || v.selectedExtension.manifest?.id || '' }} />) : (<p className={cx("manager-empty detail")}>{"此扩展没有独立的应用或插件身份，操作沿用 Agent 权限。"}
</p>)}
</section>) : (null)}
</div>) : (<div className={cx("manager-empty detail")}>{"没有扫描到插件。"}
</div>)}
</>) : ((v.skillAddMode) ? (<><div className={cx("manager-title skill-detail-title")}><span ><strong >{v.extensionTab === 'skills' ? '添加 Skill' : v.extensionTab === 'apps' ? '导入应用包' : '导入插件包'}
</strong>
</span>
</div>
{(v.extensionTab === 'skills') ? (<nav role="tablist"
aria-label="添加 Skill 方式"
onKeyDown={event => { v.handleSettingsTabsKeydown((event as unknown as KeyboardEvent)); }}
className={cx("extension-detail-tabs")}><button id="skill-add-tab-search"
type="button"
role="tab"
aria-controls="skill-add-panel-search"
aria-selected={v.skillAddSource === 'search'}
tabIndex={v.skillAddSource === 'search' ? 0 : -1}
onClick={() => { v.skillAddSource = 'search'; }}>{"在线搜索"}
</button>
<button id="skill-add-tab-local"
type="button"
role="tab"
aria-controls="skill-add-panel-local"
aria-selected={v.skillAddSource === 'local'}
tabIndex={v.skillAddSource === 'local' ? 0 : -1}
onClick={() => { v.skillAddSource = 'local'; }}>{"本地导入"}
</button>
</nav>) : (null)}
{(v.extensionTab === 'skills' && v.skillAddSource === 'search') ? (<section id="skill-add-panel-search"
role="tabpanel"
aria-labelledby="skill-add-tab-search"
className={cx("skill-discovery-panel")}><div className={cx("resource-import-field")}><span id="skill-search-scope-label"
className={cx("resource-import-label")}>{"安装位置"}
</span>
<div role="group"
aria-labelledby="skill-search-scope-label"
className={cx("skill-scope-tabs")}><button type="button"
aria-pressed={v.skillInstallScope === 'project'}
onClick={() => { v.skillInstallScope = 'project'; }}
className={cx({ active: v.skillInstallScope === 'project' })}>{"当前项目"}
</button>
<button type="button"
aria-pressed={v.skillInstallScope === 'global'}
onClick={() => { v.skillInstallScope = 'global'; }}
className={cx({ active: v.skillInstallScope === 'global' })}>{"全局"}
</button>
</div>
</div>
<div className={cx("resource-import-field")}><label htmlFor="skill-add-search"
className={cx("resource-import-label")}>{"搜索 Skill"}
</label>
<div className={cx("skill-search-row")}><input id="skill-add-search"
type="text"
placeholder="例如 react、测试、部署"
value={typeof v.skillSearchQuery==='boolean'?String(v.skillSearchQuery):v.skillSearchQuery ?? ''}
onKeyDown={event => { if(event.key!=="Enter")return;v.searchSkills(); }}
onChange={event => {const currentValue=v.skillSearchQuery;v.skillSearchQuery=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}} />
<button type="button"
disabled={v.isSearchingSkills || !v.skillSearchQuery.trim()}
onClick={() => { void v.searchSkills(); }}>{v.isSearchingSkills ? '搜索中' : '搜索'}
</button>
</div>
<p className={cx("resource-import-hint")}>{"从 skills.sh 搜索并安装。"}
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
onClick={() => { void v.installSkillPackage(result); }}>{v.installingSkillPackage === result.package ? '安装中' : '安装'}
</button>
</div>))}
</div>) : (null)}
</section>) : (null)}
{(v.extensionTab !== 'skills' || v.skillAddSource === 'local') ? (<section id={v.extensionTab === 'skills' ? 'skill-add-panel-local' : undefined}
role={v.extensionTab === 'skills' ? 'tabpanel' : undefined}
aria-labelledby={v.extensionTab === 'skills' ? 'skill-add-tab-local' : undefined}
className={cx("resource-import-panel")}><div className={cx("resource-import-field")}><span id="resource-import-scope-label"
className={cx("resource-import-label")}>{"安装位置"}
</span>
<div role="group"
aria-labelledby="resource-import-scope-label"
className={cx("skill-scope-tabs")}><button type="button"
aria-pressed={v.resourceImportScope === 'project'}
onClick={() => { v.setResourceImportScope('project'); }}
className={cx({ active: v.resourceImportScope === 'project' })}>{"当前项目"}
</button>
<button type="button"
aria-pressed={v.resourceImportScope === 'global'}
onClick={() => { v.setResourceImportScope('global'); }}
className={cx({ active: v.resourceImportScope === 'global' })}>{"全局"}
</button>
</div>
</div>
<div className={cx("resource-import-field")}><label htmlFor="resource-import-path"
className={cx("resource-import-label")}>{"来源路径"}
</label>
<div className={cx("skill-search-row resource-import-row")}><input id="resource-import-path"
type="text"
placeholder="填写文件或文件夹的完整路径"
aria-describedby="resource-import-path-hint"
spellCheck="false"
value={typeof v.resourceImportPath==='boolean'?String(v.resourceImportPath):v.resourceImportPath ?? ''}
onInput={() => { v.resourceImportPreview = null;
v.resourceImportError = ''; }}
onKeyDown={event => { if(event.key!=="Enter")return;v.previewResourceImport(); }}
onChange={event => {const currentValue=v.resourceImportPath;v.resourceImportPath=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}} />
<button type="button"
disabled={v.isPreviewingResourceImport || !v.resourceImportPath.trim()}
onClick={() => { void v.previewResourceImport(); }}>{v.isPreviewingResourceImport ? '检查中…' : '检查并预览'}
</button>
</div>
<p id="resource-import-path-hint"
className={cx("resource-import-hint")}>{v.resourceImportKind === 'app' ? '应用目录内需有 app.json。' : v.resourceImportKind === 'plugin' ? '支持插件目录或单个 .ts / .js 文件。' : '支持 SKILL.md 文件或所在目录。'}
{"使用运行 Pinory 的电脑上的路径。"}
</p>
</div>
{(v.resourceImportError) ? (<div className={cx("manager-empty error")}>{v.resourceImportError}
</div>) : (null)}
{(v.resourceImportPreview) ? (<div className={cx("resource-import-preview")}><div className={cx("list-row")}><strong >{"名称"}
</strong>
<span >{v.resourceImportPreview.name}
</span>
</div>
<div className={cx("list-row")}><strong >{"来源"}
</strong>
<span >{v.resourceImportPreview.manifestFormat === 'openclaw' ? 'OpenClaw manifest' : v.resourceImportPreview.kind === 'plugin' ? 'plugin.json' : v.resourceImportPreview.kind === 'app' ? 'app.json' : 'SKILL.md'}
</span>
</div>
<div className={cx("list-row")}><strong >{"安装到"}
</strong>
<span >{v.resourceImportPreview.targetLabel}
</span>
</div>
{(v.resourceImportPreview.skills.length) ? (<div className={cx("list-row")}><strong >{"附带 Skill"}
</strong>
<span >{v.resourceImportPreview.skills.join('、')}
</span>
</div>) : (null)}
<div className={cx("resource-import-actions")}>{(v.resourceImportPreview.exists) ? (<label className={cx("check-line compact-check")}><input type="checkbox"
checked={Boolean(v.resourceImportOverwrite)}
onChange={event => {const currentValue=v.resourceImportOverwrite;v.resourceImportOverwrite=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.checked)) as typeof currentValue;}} />
<span >{"覆盖已存在目标"}
</span>
</label>) : (null)}
<button type="button"
disabled={v.isApplyingResourceImport || (v.resourceImportPreview.exists && !v.resourceImportOverwrite)}
onClick={() => { void v.applyResourceImport(); }}
className={cx("primary")}>{v.isApplyingResourceImport ? '导入中' : '确认导入'}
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
<span className={cx("extension-toggle-group")}>{(selectedSkillUninstallResource) ? (<button type="button"
disabled={v.isSavingExtensions}
onClick={() => { v.uninstallExtensionResource(selectedSkillUninstallResource); }}
className={cx("manager-danger")}>{"卸载"}
</button>) : (null)}
<button type="button"
disabled={v.skillTogglePath === v.selectedSkill.filePath || !v.skillCanToggleModelInvocation(v.selectedSkill)}
title={v.skillToggleTitle(v.selectedSkill)}
onClick={() => { void v.toggleSkillModelInvocation(v.selectedSkill); }}
className={cx("skill-toggle labeled",{ active: !v.selectedSkill.disableModelInvocation })}><em >{v.selectedSkill.disableModelInvocation ? '关闭' : '开启'}
</em>
<span  />
</button>
</span>
</div>
{(v.skillError) ? (<div className={cx("manager-empty error")}>{v.skillError}
</div>) : (null)}
<div className={cx("skill-detail-block")}><small >{"路径"}
</small>
<code >{v.selectedSkill.displayPath ?? v.shortPath(v.selectedSkill.filePath)}
</code>
</div>
<div className={cx("skill-detail-block")}><small >{"描述"}
</small>
<p >{v.selectedSkill.description || '无描述'}
</p>
</div>
<div className={cx("skill-detail-block")}><small >{"模型可见性"}
</small>
<p >{v.selectedSkill.disableModelInvocation ? '默认不放进模型提示词，只能手动 /skill:name 调用。' : '会出现在模型提示词里，模型可以自动选择调用。'}
</p>
</div>
</>) : (<div className={cx("manager-empty detail")}>{"选择左侧 Skill 查看详情。"}
</div>))))}
</section>
</div>);
});
