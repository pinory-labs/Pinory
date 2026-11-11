import {observer} from 'mobx-react-lite';
import type {WorkspaceView} from '../app/workspace-controller';
import {Fragment} from 'react';
import {clsx as cx} from 'clsx';
import {workspaceRef} from './workspace-bindings';
import {CapabilityParameterSettings} from './settings-components';

export const WorkspaceModelSettings=observer(function WorkspaceModelSettings({v}:{v:WorkspaceView}) {
const {selectedModelDraft,selectedCapabilityModel,activeCapabilityKind,selectedCapabilityModelIndex}=v;
return (<div inert={v.isDeletingModelProvider || v.isSavingModelProvider || v.isSavingCapabilityModels}
className={cx("manager-layout model-manager")}><aside className={cx("manager-list model-manager-sidebar")}><div className={cx("manager-section-titlebar model-section-titlebar")}><strong >{"供应商与模型"}
</strong>
<button type="button"
title="新增供应商"
disabled={v.modelConfigReadOnly}
onClick={() => { v.startNewProviderDraft(); }}
className={cx("manager-section-action")}>{"新增"}
</button>
</div>
<select value={v.modelConfigScope}
aria-label="模型配置范围"
onChange={event => { v.changeModelConfigScope((event as unknown as Event)); }}
className={cx("model-manager-filter")}><option value="project">{"当前项目"}
</option>
<option value="global">{v.canEditGlobalModels ? '全局' : '全局（只读）'}
</option>
</select>
{(v.modelConfigReadOnly) ? (<p className={cx("settings-note")}>{"当前访问范围仅可查看全局配置；修改需要“不限制”范围。"}
</p>) : (null)}
<input type="search"
placeholder="搜索供应商或模型"
aria-label="搜索供应商或模型"
value={typeof v.modelManagerSearch==='boolean'?String(v.modelManagerSearch):v.modelManagerSearch ?? ''}
onChange={event => {const currentValue=v.modelManagerSearch;v.modelManagerSearch=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}}
className={cx("model-manager-search")} />
<select aria-label="按用途筛选模型"
value={typeof v.modelManagerFilter==='boolean'?String(v.modelManagerFilter):v.modelManagerFilter ?? ''}
onChange={event => {const currentValue=v.modelManagerFilter;v.modelManagerFilter=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}}
className={cx("model-manager-filter")}><option value="all">{"全部用途"}
</option>
<option value="chat">{"聊天"}
</option>
{(v.capabilityManagerTabs).map((tab) => (<option key={tab.id}
value={String(tab.id)}>{tab.label}
</option>))}
</select>
<div className={cx("manager-section-panel model-provider-tree")}>{(v.visibleProviderTreeItems).map((providerItem) => (<Fragment key={providerItem.key}><button type="button"
onClick={() => { v.selectChatProviderTreeItem(providerItem); }}
className={cx("manager-list-item provider-node tree-parent-node",{ active: !v.showModelDefaults && v.activeModelManagerTab === 'chat' && selectedModelDraft === null && providerItem.key === v.activeChatProviderKey })}><strong >{providerItem.label}
</strong>
<em >{providerItem.models.length + v.providerCapabilityNodes(providerItem.key).length}
</em>
</button>
{(providerItem.key === v.activeChatProviderKey) ? (<div className={cx("provider-model-list tree-child-list")}>{(providerItem.models).map((model,index) => (<Fragment key={'chat:' + index}>{(v.matchesModelFilter('chat', model.id, model.name, providerItem.label)) ? (<button type="button"
onClick={() => { v.openChatModelManager();
v.selectModelDraft(index); }}
className={cx("manager-list-item child model-node tree-child-node",{ active: !v.showModelDefaults && v.activeModelManagerTab === 'chat' && index === v.selectedModelIndex })}><span className={cx("model-kind-badge")}>{"聊天"}
</span>
<strong >{model.name || model.id || '新模型'}
</strong>
</button>) : (null)}
</Fragment>))}
{(v.providerCapabilityNodes(providerItem.key)).map((node) => (<Fragment key={node.kind + ':' + node.index}>{(v.matchesModelFilter(node.kind, node.model.id, node.model.name, providerItem.label)) ? (<button type="button"
onClick={() => { v.selectProviderCapability(node.kind, node.index); }}
className={cx("manager-list-item child model-node capability-model-node tree-child-node",{ active: !v.showModelDefaults && activeCapabilityKind === node.kind && selectedCapabilityModelIndex === node.index })}><span className={cx("model-kind-badge")}>{node.label}
</span>
<strong >{v.capabilityModelTitle(node.model)}
</strong>
</button>) : (null)}
</Fragment>))}
</div>) : (null)}
</Fragment>))}
{(v.standaloneCapabilityNodes.length) ? (<><strong className={cx("model-tree-group-label")}>{"独立连接"}
</strong>
{(v.standaloneCapabilityNodes).map((node) => (<button key={node.kind + ':' + node.index}
type="button"
onClick={() => { v.selectCapabilityModel(node.kind, node.index); }}
className={cx("manager-list-item child capability-model-node",{ active: !v.showModelDefaults && activeCapabilityKind === node.kind && selectedCapabilityModelIndex === node.index })}><span className={cx("model-kind-badge")}>{node.label}
</span>
<strong >{v.capabilityModelTitle(node.model)}
</strong>
</button>))}
</>) : (null)}
</div>
<button type="button"
onClick={() => { v.openModelDefaults(); }}
className={cx("manager-list-item model-defaults-node",{ active: v.showModelDefaults })}><strong >{"默认用途与工具"}
</strong>
</button>
</aside>
<section inert={v.modelConfigReadOnly}
className={cx("manager-detail")}>{(v.showModelDefaults) ? (<section className={cx("model-defaults-panel")}><div className={cx("manager-title")}><strong >{"默认用途与工具"}
</strong>
</div>
<p className={cx("settings-note")}>{"默认模型用于新会话和未指定模型的功能调用。工具开关仅影响当前助手。"}
</p>
<label className={cx("field-line")}>{"默认聊天模型 "}
<select aria-label="默认聊天模型"
value={typeof v.defaultChatModelDraft==='boolean'?String(v.defaultChatModelDraft):v.defaultChatModelDraft ?? ''}
onChange={event => {const currentValue=v.defaultChatModelDraft;v.defaultChatModelDraft=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}}><option value="">{"自动选择"}
</option>
{(v.defaultChatModelOptions).map((option) => (<option key={option.key}
value={String(option.key)}>{option.label}
</option>))}
</select>
</label>
{(v.capabilityManagerTabs).map((tab) => (<div key={tab.id}
className={cx("model-default-row")}><label className={cx("field-line")}>{tab.label}
{"默认模型 "}
<select disabled={!v.capabilityModelDrafts[tab.id].models.length}
value={typeof v.capabilityModelDrafts[tab.id].defaultModel==='boolean'?String(v.capabilityModelDrafts[tab.id].defaultModel):v.capabilityModelDrafts[tab.id].defaultModel ?? ''}
onChange={event => {const currentValue=v.capabilityModelDrafts[tab.id].defaultModel;v.capabilityModelDrafts[tab.id].defaultModel=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}}><option value="">{"未配置"}
</option>
{(v.capabilityModelDrafts[tab.id].models.filter(item => item.id.trim())).map((model) => (<option key={v.capabilityModelKey(model)}
value={String(v.capabilityModelKey(model))}>{v.capabilityProvider(model)?.displayName || model.provider || '独立连接'}
{" / "}
{v.capabilityModelTitle(model)}
</option>))}
</select>
</label>
{(v.isExecutableCapabilityKind(tab.id)) ? (<label className={cx("capability-tool-toggle")}><input type="checkbox"
checked={v.isCapabilityToolEnabled(tab.id)}
disabled={v.modelConfigScope === 'global'}
onChange={event => { v.handleCapabilityToolEnabledChange(tab.id, (event as unknown as Event)); }} />
{"启用工具 "}
</label>) : (null)}
<button type="button"
onClick={() => { v.openCapabilityModelManager(tab.id); }}
className={cx("manager-secondary")}>{"配置模型"}
</button>
</div>))}
</section>) : ((v.activeModelManagerTab === 'chat' && selectedModelDraft === null) ? (<><div className={cx("manager-title")}><span className={cx("manager-heading")}><strong >{"供应商"}
</strong>
</span>
<span className={cx("manager-title-actions")}>{(v.selectedProviderName) ? (<button type="button"
disabled={v.isDeletingModelProvider || v.isSavingModelProvider || v.isFetchingProviderModels || !!v.testingModelKey || v.selectedModelProviderSource !== v.modelConfigScope}
onClick={() => { void v.deleteModelProvider(); }}
className={cx("manager-danger")}>{v.isDeletingModelProvider ? '删除中' : '删除供应商'}
</button>) : (null)}
<button type="button"
disabled={v.isFetchingProviderModels || !v.providerSupportsChat}
onClick={() => { v.fetchProviderModels(); }}
className={cx("manager-secondary")}>{v.isFetchingProviderModels ? '拉取中' : '拉取模型'}
</button>
<button type="button"
disabled={!v.providerSupportsChat}
onClick={() => { v.addManualModel(); }}
className={cx("manager-secondary")}>{"添加聊天模型"}
</button>
<select aria-label="添加功能模型"
onChange={event => { v.handleAddProviderCapability((event as unknown as Event)); }}
className={cx("manager-add-capability")}><option value="">{"添加功能模型…"}
</option>
{(v.capabilityManagerTabs).map((tab) => (<option key={tab.id}
value={String(tab.id)}>{tab.label}
</option>))}
</select>
</span>
</div>
{(v.modelSetupHint) ? (<section className={cx("manager-empty detail")}>{v.modelSetupHint}
</section>) : (null)}
{(!v.providerSupportsChat) ? (<p className={cx("settings-note")}>{"此供应商用于功能模型。保存连接后，到相应功能中选择模型。"}
</p>) : (null)}
<section className={cx("model-auth-card")}><div className={cx("provider-grid")}><label className={cx("field-line wide-field")}>{" 供应商类型 "}
<select aria-label="供应商类型"
value={typeof v.providerProfileDraft==='boolean'?String(v.providerProfileDraft):v.providerProfileDraft ?? ''}
onChange={event => {const currentValue=v.providerProfileDraft;v.providerProfileDraft=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;(() => { v.applyProviderProfile(); })();}}>{(v.providerProfiles).map((profile) => (<option key={profile.id}
value={String(profile.id)}>{profile.label}
</option>))}
</select>
</label>
<label className={cx("field-line")}>{" 显示名称（可选） "}
<input type="text"
placeholder="例如：工作账号 / 本地中转"
value={typeof v.providerDisplayNameDraft==='boolean'?String(v.providerDisplayNameDraft):v.providerDisplayNameDraft ?? ''}
onChange={event => {const currentValue=v.providerDisplayNameDraft;v.providerDisplayNameDraft=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}} />
</label>
<label className={cx("field-line wide-field")}>{" 默认 API 地址 "}
<input type="text"
placeholder="http://127.0.0.1:8090/v1"
value={typeof v.providerBaseUrl==='boolean'?String(v.providerBaseUrl):v.providerBaseUrl ?? ''}
onChange={event => {const currentValue=v.providerBaseUrl;v.providerBaseUrl=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}} />
</label>
<label className={cx("field-line secret-field")}>{" API Key "}
<span className={cx("secret-input")}><input ref={workspaceRef(v,"apiKeyInput")}
type={v.showApiKey ? 'text' : 'password'}
placeholder="sk-... 或 $NEWAPI_API_KEY"
value={typeof v.providerApiKey==='boolean'?String(v.providerApiKey):v.providerApiKey ?? ''}
onChange={event => {const currentValue=v.providerApiKey;v.providerApiKey=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}} />
<button type="button"
title={v.showApiKey ? '隐藏 API Key' : '显示 API Key'}
onClick={() => { v.showApiKey = !v.showApiKey; }}>{(v.showApiKey) ? (<svg viewBox="0 0 24 24"
aria-hidden="true"><path d="M3 3l18 18" />
<path d="M10.6 10.6a2 2 0 0 0 2.8 2.8" />
<path d="M9.9 4.2A10.7 10.7 0 0 1 12 4c5 0 8.6 4.2 10 8a13.5 13.5 0 0 1-3.1 4.5" />
<path d="M6.6 6.6A13.5 13.5 0 0 0 2 12c1.4 3.8 5 8 10 8 1.7 0 3.3-.5 4.6-1.3" />
</svg>) : (<svg viewBox="0 0 24 24"
aria-hidden="true"><path d="M2 12s3.6-8 10-8 10 8 10 8-3.6 8-10 8-10-8-10-8z" />
<circle cx="12"
cy="12"
r="3" />
</svg>)}
</button>
</span>
</label>
</div>
<div className={cx("provider-grid")}><label className={cx("field-line")}>{" 供应商标识（Provider ID） "}
<input type="text"
required={true}
placeholder="自动填入，可修改"
value={typeof v.providerNameDraft==='boolean'?String(v.providerNameDraft):v.providerNameDraft ?? ''}
onChange={event => {const currentValue=v.providerNameDraft;v.providerNameDraft=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}} />
</label>
{(v.providerSupportsChat) ? (<label className={cx("field-line")}>{" 默认聊天接口 "}
<select aria-label="默认聊天接口"
value={typeof v.providerApiType==='boolean'?String(v.providerApiType):v.providerApiType ?? ''}
onChange={event => {const currentValue=v.providerApiType;v.providerApiType=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}}>{(v.apiOptions).map((api) => (<option key={api.id}
value={String(api.id)}>{api.label}
</option>))}
</select>
</label>) : (null)}
</div>
<p className={cx("settings-note")}>{"标识自动生成，用于稳定引用。地址和密钥共用于该供应商的聊天与功能模型。"}
</p>
<div className={cx("provider-grid")}><label className={cx("field-line")}>{"认证覆盖 "}
<select aria-label="认证覆盖"
value={typeof v.providerAuthHeader==='boolean'?String(v.providerAuthHeader):v.providerAuthHeader ?? ''}
onChange={event => {const currentValue=v.providerAuthHeader;v.providerAuthHeader=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}}><option value={String(false)}>{"自动（按协议与供应商）"}
</option>
<option value={String(true)}>{"额外发送 Bearer 认证头"}
</option>
</select>
</label>
{(v.providerSupportsChat) ? (<label className={cx("field-line")}>{"默认消息角色 "}
<select aria-label="默认消息角色"
value={typeof v.providerDeveloperRoleMode==='boolean'?String(v.providerDeveloperRoleMode):v.providerDeveloperRoleMode ?? ''}
onChange={event => {const currentValue=v.providerDeveloperRoleMode;v.providerDeveloperRoleMode=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}}><option value="inherit">{"自动（按协议与模型）"}
</option>
<option value="supported">{"使用 developer"}
</option>
<option value="unsupported">{"使用 system"}
</option>
</select>
</label>) : (null)}
</div>
</section>
{(v.selectedProviderAuth?.oauthSupported) ? (<section className={cx("model-oauth-card")}><div className={cx("model-oauth-head")}><div ><strong >{"Pi OAuth"}
</strong>
<span >{v.selectedProviderAuth?.oauthName || '由 Pi 管理的供应商登录'}
</span>
</div>
<span className={cx("model-oauth-status",{ connected: v.selectedProviderAuth.oauthConfigured })}>{v.selectedProviderAuth.oauthConfigured ? '已登录' : '未登录'}
</span>
</div>
<p className={cx("settings-note")}>{" OAuth 凭据由 Pi 保存并自动刷新，Pinory 只负责发起登录和显示状态，不会读取或展示 Token。 "}
</p>
<div className={cx("model-oauth-actions")}>{(!v.selectedProviderAuth.oauthConfigured) ? (<button type="button"
disabled={v.modelAuthBusy || v.isSavingModelProvider || !v.modelAuthProviderId}
onClick={() => { void v.startModelOAuthLogin(); }}
className={cx("manager-primary")}>{v.modelAuthBusy ? '登录处理中…' : (v.selectedProviderAuth.oauthLoginLabel || '使用 Pi OAuth 登录')}
</button>) : (<button type="button"
disabled={v.modelAuthBusy}
onClick={() => { void v.logoutModelOAuth(); }}
className={cx("manager-secondary")}>{v.modelAuthBusy ? '处理中…' : '退出 OAuth'}
</button>)}
{(v.selectedProviderAuth?.oauthSubscription) ? (<span className={cx("model-oauth-subscription")}>{"订阅登录"}
</span>) : (null)}
</div>
{(v.modelAuthOperation) ? (<div className={cx("model-oauth-progress")}><div className={cx("model-oauth-progress-head")}><strong >{v.modelAuthOperation.status === 'waiting_for_prompt' ? '等待授权输入' : v.modelAuthOperation.status === 'succeeded' ? '登录完成' : v.modelAuthOperation.status === 'failed' ? '登录失败' : '正在登录'}
</strong>
<span >{v.modelAuthOperation.providerId}
</span>
</div>
{(v.modelAuthEvents.length) ? (<div className={cx("model-oauth-events")}>{(v.modelAuthEvents).map((event,index) => (<div key={index}
className={cx("model-oauth-event")}>{(event.type === 'auth_url') ? (<><span >{event.instructions || '请打开授权页面完成登录。'}
</span>
<a href={event.url}
target="_blank"
rel="noreferrer">{"打开授权页面"}
</a>
</>) : ((event.type === 'device_code') ? (<><span >{"设备码："}
<code >{event.userCode}
</code>
</span>
<a href={event.verificationUri}
target="_blank"
rel="noreferrer">{"打开验证页面"}
</a>
</>) : (<span >{event.message}
</span>))}
</div>))}
</div>) : (null)}
{(v.modelAuthOperation.status === 'waiting_for_prompt' && v.modelAuthOperation.prompt) ? (<form onSubmit={event => { event.preventDefault();void v.submitModelAuthPrompt(); }}
className={cx("model-oauth-prompt")}>{(v.modelAuthOperation.prompt.type !== 'select') ? (<label className={cx("field-line")}>{v.modelAuthOperation.prompt.message}
<input type={v.modelAuthOperation.prompt.type === 'secret' ? 'password' : 'text'}
placeholder={v.modelAuthOperation.prompt.placeholder || ''}
autoComplete="off"
autoFocus={true}
value={typeof v.modelAuthPromptValue==='boolean'?String(v.modelAuthPromptValue):v.modelAuthPromptValue ?? ''}
onChange={event => {const currentValue=v.modelAuthPromptValue;v.modelAuthPromptValue=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}} />
</label>) : (<label className={cx("field-line")}>{v.modelAuthOperation.prompt.message}
<select value={typeof v.modelAuthPromptValue==='boolean'?String(v.modelAuthPromptValue):v.modelAuthPromptValue ?? ''}
onChange={event => {const currentValue=v.modelAuthPromptValue;v.modelAuthPromptValue=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}}><option value=""
disabled={true}>{"请选择"}
</option>
{(v.modelAuthOperation.prompt.options).map((option) => (<option key={option.id}
value={String(option.id)}>{option.label}
{option.description ? ` · ${option.description}` : ''}
</option>))}
</select>
</label>)}
<button type="submit"
disabled={!v.modelAuthPromptValue.trim()}
className={cx("manager-primary")}>{"提交"}
</button>
</form>) : (null)}
{(v.modelAuthError) ? (<p className={cx("model-oauth-error")}>{v.modelAuthError}
</p>) : (null)}
</div>) : ((v.modelAuthError) ? (<p className={cx("model-oauth-error")}>{v.modelAuthError}
</p>) : (null))}
</section>) : (null)}
{(v.hasFetchedProviderModels) ? (<section className={cx("fetched-models-panel")}><div className={cx("fetched-models-head")}><strong >{"模型目录"}
</strong>
<span >{v.selectedFetchedModelCount}
{" / "}
{v.fetchedProviderModelIds.length}
{" 个模型将保存"}
</span>
</div>
<p className={cx("settings-note")}>{v.catalogStatusLabel(v.providerCatalogStatus ?? undefined)}
</p>
{(v.providerCatalogStatus?.warning) ? (<p className={cx("model-catalog-warning")}>{v.providerCatalogStatus.warning}
</p>) : (null)}
<p className={cx("settings-note")}>{"目录不代表当前账号可调用；添加后可单独测试模型。"}
</p>
<div className={cx("model-catalog-toolbar")}><input type="search"
placeholder="搜索目录模型"
aria-label="搜索目录模型"
value={typeof v.providerModelSearch==='boolean'?String(v.providerModelSearch):v.providerModelSearch ?? ''}
onChange={event => {const currentValue=v.providerModelSearch;v.providerModelSearch=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}} />
<button type="button"
onClick={() => { v.selectFilteredFetchedModels(true); }}>{"选择筛选结果"}
</button>
<button type="button"
onClick={() => { v.selectFilteredFetchedModels(false); }}>{"取消筛选结果"}
</button>
<button type="button"
onClick={() => { v.applyFetchedModelSelection(); }}>{"添加所选模型"}
</button>
</div>
{(v.fetchedProviderModelIds.length > 0) ? (<div className={cx("fetched-model-list")}>{(v.filteredFetchedProviderModels).map((modelId) => (<label key={modelId}
className={cx("fetched-model-row")}><input checked={v.selectedFetchedModelIds[modelId] ?? false}
disabled={v.modelDrafts.some(model => model.id === modelId)}
type="checkbox"
onChange={event => { v.setFetchedModelSelected(modelId, (event as unknown as Event)); }} />
<span >{modelId}
</span>
</label>))}
</div>) : (<div className={cx("manager-empty detail")}>{"供应商没有返回模型。"}
</div>)}
</section>) : (null)}
</>) : ((v.activeModelManagerTab === 'chat' && selectedModelDraft) ? (<section className={cx("model-section")}><div className={cx("model-section-head")}><span ><strong >{"模型"}
</strong>
</span>
<span className={cx("model-section-actions")}><select aria-label="模型测试内容"
disabled={Boolean(v.testingModelKey)}
value={typeof v.modelTestKind==='boolean'?String(v.modelTestKind):v.modelTestKind ?? ''}
onChange={event => {const currentValue=v.modelTestKind;v.modelTestKind=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}}><option value="generation">{"文字生成"}
</option>
<option value="tools">{"工具调用"}
</option>
</select>
<button type="button"
disabled={Boolean(v.testingModelKey)}
onClick={() => { void v.testSelectedModel(); }}>{v.testingModelKey ? '测试中' : '测试模型'}
</button>
<button type="button"
onClick={() => { v.removeManualModel(v.selectedModelIndex ?? 0); }}
className={cx("model-danger")}>{"移除"}
</button>
</span>
</div>
{(v.modelTestResult) ? (<div className={cx("model-test-result",{ ok: v.modelTestResult.ok, error: !v.modelTestResult.ok })}><strong >{v.modelTestResult.ok ? '测试通过' : '测试失败'}
</strong>
<span >{v.modelTestResult.message}
</span>
{(v.modelTestResult.latencyMs) ? (<em >{v.modelTestResult.latencyMs}
{"ms"}
</em>) : (null)}
</div>) : (null)}
<p className={cx("settings-note")}>{"测试发送少量请求，按供应商计费；工具测试仅检查返回参数，不执行工具。"}
</p>
<p className={cx("model-availability",{ ok: v.selectedModelAvailability?.ok, error: v.selectedModelAvailability && !v.selectedModelAvailability.ok })}>{v.selectedModelAvailability ? (v.selectedModelAvailability.ok ? '已通过' : '测试失败') + ' · ' + new Date(v.selectedModelAvailability.checkedAt).toLocaleString() : '当前配置未测试'}
</p>
<p className={cx("model-effective-connection")}>{" 使用 "}
{v.selectedProviderDisplayName}
{" · "}
{v.apiOptions.find(item => item.id === v.selectedModelConnection.api)?.label || v.selectedModelConnection.api}
{" · "}
{v.selectedModelConnection.addressInherited ? '地址继承供应商' : '单独地址'}
{(selectedModelDraft.api || selectedModelDraft.baseUrl) ? (<button type="button"
onClick={() => { v.resetChatConnection(selectedModelDraft); }}>{"恢复继承"}
</button>) : (null)}
</p>
<article className={cx("model-card")}><h3 className={cx("model-form-heading")}>{"模型与连接"}
</h3>
<div className={cx("model-card-grid")}><label className={cx("field-line")}>{" 模型 ID "}
<input type="text"
placeholder="gpt-5.5"
value={typeof selectedModelDraft.id==='boolean'?String(selectedModelDraft.id):selectedModelDraft.id ?? ''}
onChange={event => {const currentValue=selectedModelDraft.id;selectedModelDraft.id=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}} />
</label>
<label className={cx("field-line")}>{" 显示名称 "}
<input type="text"
placeholder="可空，默认用模型 ID"
value={typeof selectedModelDraft.name==='boolean'?String(selectedModelDraft.name):selectedModelDraft.name ?? ''}
onChange={event => {const currentValue=selectedModelDraft.name;selectedModelDraft.name=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}} />
</label>
</div>
<div className={cx("model-card-grid")}><label className={cx("field-line")}>{" 聊天接口 "}
<select aria-label="聊天接口"
value={typeof selectedModelDraft.api==='boolean'?String(selectedModelDraft.api):selectedModelDraft.api ?? ''}
onChange={event => {const currentValue=selectedModelDraft.api;selectedModelDraft.api=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}}><option value="">{"继承供应商（"}
{v.apiOptions.find(api => api.id === v.providerApiType)?.label || v.providerApiType}
{"）"}
</option>
{(v.apiOptions).map((api) => (<option key={api.id}
value={String(api.id)}>{api.label}
</option>))}
</select>
</label>
<label className={cx("field-line")}>{" API 地址（可选） "}
<input type="text"
placeholder="留空继承供应商地址"
value={typeof selectedModelDraft.baseUrl==='boolean'?String(selectedModelDraft.baseUrl):selectedModelDraft.baseUrl ?? ''}
onChange={event => {const currentValue=selectedModelDraft.baseUrl;selectedModelDraft.baseUrl=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}} />
</label>
</div>
<h3 className={cx("model-form-heading")}>{"能力与限制"}
</h3>
<div className={cx("model-card-grid")}><label className={cx("field-line")}>{"思考能力 "}
<select aria-label="思考能力"
value={typeof selectedModelDraft.reasoningMode==='boolean'?String(selectedModelDraft.reasoningMode):selectedModelDraft.reasoningMode ?? ''}
onChange={event => {const currentValue=selectedModelDraft.reasoningMode;selectedModelDraft.reasoningMode=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}}><option value="auto">{"自动 · "}
{v.capabilityStateLabel(selectedModelDraft.catalog?.reasoning ?? null)}
</option>
<option value="supported">{"支持"}
</option>
<option value="unsupported">{"不支持"}
</option>
</select>
</label>
<label className={cx("field-line")}>{"图像输入 "}
<select aria-label="图像输入"
value={typeof selectedModelDraft.visionMode==='boolean'?String(selectedModelDraft.visionMode):selectedModelDraft.visionMode ?? ''}
onChange={event => {const currentValue=selectedModelDraft.visionMode;selectedModelDraft.visionMode=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}}><option value="auto">{"自动 · "}
{v.capabilityStateLabel(selectedModelDraft.catalog?.vision ?? null)}
</option>
<option value="supported">{"支持"}
</option>
<option value="unsupported">{"不支持"}
</option>
</select>
</label>
<label className={cx("field-line")}>{"单次输入预算（token） "}
<input type="number"
min="1"
step="1"
placeholder="留空使用默认策略"
value={typeof selectedModelDraft.inputTokenLimit==='boolean'?String(selectedModelDraft.inputTokenLimit):selectedModelDraft.inputTokenLimit ?? ''}
onChange={event => {const currentValue=selectedModelDraft.inputTokenLimit;selectedModelDraft.inputTokenLimit=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value === '' ? '' : Number(event.currentTarget.value))) as typeof currentValue;}} />
</label>
<label className={cx("field-line")}>{"单次回复输出上限（token） "}
<input type="number"
min="1"
step="1"
placeholder={selectedModelDraft.catalog?.maxTokens ? '自动 · ' + selectedModelDraft.catalog.maxTokens : '自动 · 资料未知'}
value={typeof selectedModelDraft.maxTokens==='boolean'?String(selectedModelDraft.maxTokens):selectedModelDraft.maxTokens ?? ''}
onChange={event => {const currentValue=selectedModelDraft.maxTokens;selectedModelDraft.maxTokens=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value === '' ? '' : Number(event.currentTarget.value))) as typeof currentValue;}} />
</label>
</div>
{(selectedModelDraft.reasoning) ? (<p className={cx("settings-note")}>{"思考等级："}
{v.selectedModelThinkingSummary}
{"。在聊天输入框中选择；请求参数自动适配接口。"}
</p>) : (null)}
<p className={cx("settings-note")}>{"输入预算包含系统提示、工具、历史、图片和缓存输入，也适用于总结请求。准确计数超过预算时会先缩减并重新检查。模型总容量还要留出回复空间。留空时使用默认总结策略，不额外计数。"}
</p>
<p className={cx("settings-note")}>{"优先使用供应商 SDK 计数；接口不支持时自动使用默认估算并预留余量，无法精确保证价格档位。"}
</p>
{(selectedModelDraft.inputTokenLimit && v.selectedModelInputCounting) ? (<p className={cx("settings-note")}>{"当前计数："}
{v.selectedModelInputCounting.note}
</p>) : (null)}
{(v.selectedModelCapabilityState.reasoning === null || v.selectedModelCapabilityState.vision === null) ? (<p className={cx("settings-note")}>{"缺少能力资料时使用保守默认；可获取模型目录或手动指定。"}
</p>) : (null)}
<details className={cx("capability-advanced-panel")}><summary >{"高级设置"}
</summary>
<p className={cx("settings-note")}>{"通常使用自动设置。特殊代理需要时可覆盖；已有手动配置会继续保留。"}
</p>
<div className={cx("model-card-options model-compat-grid")}><label className={cx("field-line")}>{"模型总容量（token） "}
<input type="number"
min="1"
step="1"
placeholder={selectedModelDraft.catalog?.contextWindow ? '自动 · ' + selectedModelDraft.catalog.contextWindow : '自动 · 资料未知'}
value={typeof selectedModelDraft.contextWindow==='boolean'?String(selectedModelDraft.contextWindow):selectedModelDraft.contextWindow ?? ''}
onChange={event => {const currentValue=selectedModelDraft.contextWindow;selectedModelDraft.contextWindow=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value === '' ? '' : Number(event.currentTarget.value))) as typeof currentValue;}} />
</label>
<label title="请求上游严格按工具 Schema 生成参数。默认关闭，不影响本地参数校验。"><input type="checkbox"
checked={Boolean(selectedModelDraft.strictTools)}
onChange={event => {const currentValue=selectedModelDraft.strictTools;selectedModelDraft.strictTools=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.checked)) as typeof currentValue;}} />
{" 严格工具参数（可选） "}
</label>
<p className={cx("settings-note")}>{"连接级认证和默认消息角色在供应商页设置。"}
</p>
{(v.selectedModelUsesOpenAICompat) ? (<>{(v.selectedModelUsesOpenAICompletions && selectedModelDraft.reasoning) ? (<label >{" 思考参数格式 "}
<select value={typeof selectedModelDraft.thinkingCompat==='boolean'?String(selectedModelDraft.thinkingCompat):selectedModelDraft.thinkingCompat ?? ''}
onChange={event => {const currentValue=selectedModelDraft.thinkingCompat;selectedModelDraft.thinkingCompat=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}}>{(v.thinkingCompatOptions).map((item) => (<option key={item.id || 'default'}
value={String(item.id)}>{item.label}
</option>))}
</select>
</label>) : (null)}
<label >{" 会话标识格式 "}
<select value={typeof selectedModelDraft.sessionAffinityFormat==='boolean'?String(selectedModelDraft.sessionAffinityFormat):selectedModelDraft.sessionAffinityFormat ?? ''}
onChange={event => {const currentValue=selectedModelDraft.sessionAffinityFormat;selectedModelDraft.sessionAffinityFormat=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}}>{(v.sessionAffinityOptions).map((item) => (<option key={item.id || 'default'}
value={String(item.id)}>{item.label}
</option>))}
</select>
</label>
{(v.selectedModelUsesOpenAICompletions) ? (<label >{" 输出长度字段 "}
<select value={typeof selectedModelDraft.maxTokensField==='boolean'?String(selectedModelDraft.maxTokensField):selectedModelDraft.maxTokensField ?? ''}
onChange={event => {const currentValue=selectedModelDraft.maxTokensField;selectedModelDraft.maxTokensField=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}}><option value="">{"自动（按接口）"}
</option>
<option value="max_completion_tokens">{"max_completion_tokens"}
</option>
<option value="max_tokens">{"max_tokens"}
</option>
</select>
</label>) : (null)}
<label >{" 模型消息角色 "}
<select value={typeof selectedModelDraft.developerRoleMode==='boolean'?String(selectedModelDraft.developerRoleMode):selectedModelDraft.developerRoleMode ?? ''}
onChange={event => {const currentValue=selectedModelDraft.developerRoleMode;selectedModelDraft.developerRoleMode=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}}><option value="inherit">{"自动 / 继承供应商覆盖"}
</option>
<option value="supported">{"使用 developer"}
</option>
<option value="unsupported">{"使用 system"}
</option>
</select>
</label>
</>) : (null)}
</div>
{(selectedModelDraft.reasoning) ? (<details className={cx("thinking-map-panel")}><summary >{"高级选项：思考等级"}
</summary>
<p className={cx("settings-note")}>{"通常不用修改，Pinory 会按模型资料自动匹配。"}
</p>
<div className={cx("thinking-map-grid")}>{(v.thinkingLevels).map((level) => (<div key={level.id}
className={cx("thinking-map-row")}><span >{level.label}
</span>
<select value={v.thinkingLevelMode(selectedModelDraft, level.id)}
onChange={event => { v.handleThinkingLevelModeChange(selectedModelDraft, level.id, (event as unknown as Event)); }}><option value="inherit">{"自动"}
</option>
<option value="disabled">{"禁用"}
</option>
<option value="mapped">{"映射为"}
</option>
</select>
<input disabled={v.thinkingLevelMode(selectedModelDraft, level.id) !== 'mapped'}
value={v.thinkingLevelValue(selectedModelDraft, level.id)}
type="text"
placeholder="例如 high / max"
onInput={event => { v.handleThinkingLevelValueInput(selectedModelDraft, level.id, (event as unknown as Event)); }} />
</div>))}
</div>
</details>) : (null)}
</details>
<details className={cx("model-price-section")}><summary >{"价格（可选）"}
</summary>
<div className={cx("model-price-title")}><strong >{"文字模型 Token 价格"}
</strong>
<span >{"美元 / 100 万 Token · 留空使用模型目录价格"}
</span>
</div>
<div className={cx("model-price-grid")}><label className={cx("field-line")}>{" 输入 "}
<input type="number"
min="0"
step="0.0001"
placeholder="未设置"
value={typeof selectedModelDraft.cost.input==='boolean'?String(selectedModelDraft.cost.input):selectedModelDraft.cost.input ?? ''}
onChange={event => {const currentValue=selectedModelDraft.cost.input;selectedModelDraft.cost.input=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value === '' ? '' : Number(event.currentTarget.value))) as typeof currentValue;}} />
</label>
<label className={cx("field-line")}>{" 输出 "}
<input type="number"
min="0"
step="0.0001"
placeholder="未设置"
value={typeof selectedModelDraft.cost.output==='boolean'?String(selectedModelDraft.cost.output):selectedModelDraft.cost.output ?? ''}
onChange={event => {const currentValue=selectedModelDraft.cost.output;selectedModelDraft.cost.output=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value === '' ? '' : Number(event.currentTarget.value))) as typeof currentValue;}} />
</label>
<label className={cx("field-line")}>{" 缓存读取 "}
<input type="number"
min="0"
step="0.0001"
placeholder="未设置"
value={typeof selectedModelDraft.cost.cacheRead==='boolean'?String(selectedModelDraft.cost.cacheRead):selectedModelDraft.cost.cacheRead ?? ''}
onChange={event => {const currentValue=selectedModelDraft.cost.cacheRead;selectedModelDraft.cost.cacheRead=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value === '' ? '' : Number(event.currentTarget.value))) as typeof currentValue;}} />
</label>
<label className={cx("field-line")}>{" 缓存写入 "}
<input type="number"
min="0"
step="0.0001"
placeholder="未设置"
value={typeof selectedModelDraft.cost.cacheWrite==='boolean'?String(selectedModelDraft.cost.cacheWrite):selectedModelDraft.cost.cacheWrite ?? ''}
onChange={event => {const currentValue=selectedModelDraft.cost.cacheWrite;selectedModelDraft.cost.cacheWrite=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value === '' ? '' : Number(event.currentTarget.value))) as typeof currentValue;}} />
</label>
</div>
</details>
</article>
</section>) : ((activeCapabilityKind && v.activeCapabilityGroup) ? (<section className={cx("capability-model-manager")}><div className={cx("manager-title")}><span className={cx("manager-heading")}><strong >{v.activeCapabilityLabel}
</strong>
<em >{v.activeCapabilityDescription}
</em>
</span>
<span className={cx("manager-title-actions")}>{(v.isExecutableCapabilityKind(activeCapabilityKind)) ? (<label className={cx("capability-tool-toggle")}><input checked={v.isCapabilityToolEnabled(activeCapabilityKind)}
type="checkbox"
onChange={event => { v.handleCapabilityToolEnabledChange(activeCapabilityKind, (event as unknown as Event)); }} />
<span >{"启用内置工具"}
</span>
</label>) : (null)}
<button type="button"
onClick={() => { v.addCapabilityModel(activeCapabilityKind); }}
className={cx("manager-secondary")}>{"添加模型"}
</button>
</span>
</div>
{(v.activeCapabilityGroup.models.length === 0) ? (<section className={cx("manager-empty detail")}>{" 当前没有配置 "}
{v.activeCapabilityLabel}
{" 模型。添加后，相关插件和工具才能在自己的配置里选择它。 "}
</section>) : ((selectedCapabilityModel && selectedCapabilityModelIndex !== null) ? (<section className={cx("capability-model-list")}><article className={cx("capability-model-card")}><div className={cx("model-card-head")}><span ><strong >{v.capabilityModelTitle(selectedCapabilityModel)}
</strong>
<em >{selectedCapabilityModel.provider || 'custom'}
{" / "}
{selectedCapabilityModel.id || '未填写模型 ID'}
</em>
</span>
<button type="button"
onClick={() => { v.removeCapabilityModel(activeCapabilityKind, selectedCapabilityModelIndex); }}>{"移除"}
</button>
</div>
<div className={cx("model-card-grid capability-model-grid")}><label className={cx("field-line")}>{" 供应商 "}
<select value={selectedCapabilityModel.provider}
onChange={event => { v.handleCapabilityProviderChange(activeCapabilityKind, selectedCapabilityModel, (event as unknown as Event)); }}><option value="">{"自定义"}
</option>
{(v.capabilityProviderOptions).map((provider) => (<option key={provider.name}
value={String(provider.name)}>{provider.displayName || provider.name}
</option>))}
</select>
</label>
<div onFocus={() => { v.showCapabilityModelPicker(activeCapabilityKind, selectedCapabilityModelIndex); }}
onBlur={event => { v.hideCapabilityModelPickerSoon(activeCapabilityKind, selectedCapabilityModelIndex, (event as unknown as FocusEvent)); }}
className={cx("field-line capability-model-id-field")}>{" 模型 ID "}
<span className={cx("capability-model-id-row")}><input type="text"
placeholder="例如 text-embedding-3-large / gpt-image-1"
value={typeof selectedCapabilityModel.id==='boolean'?String(selectedCapabilityModel.id):selectedCapabilityModel.id ?? ''}
onChange={event => {const currentValue=selectedCapabilityModel.id;selectedCapabilityModel.id=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;(() => { v.resetCapabilityModelDetails(selectedCapabilityModel); })();}} />
<button type="button"
disabled={v.capabilityFetchingKey === v.capabilityFetchKey(activeCapabilityKind, selectedCapabilityModelIndex)}
onClick={() => { void v.fetchCapabilityModels(activeCapabilityKind, selectedCapabilityModel, selectedCapabilityModelIndex); }}>{v.capabilityFetchingKey === v.capabilityFetchKey(activeCapabilityKind, selectedCapabilityModelIndex) ? '拉取中' : '拉取'}
</button>
</span>
{(v.activeCapabilityPickerKey === v.capabilityFetchKey(activeCapabilityKind, selectedCapabilityModelIndex)) ? (<div role="radiogroup"
className={cx("capability-model-picker")}><input type="search"
placeholder="搜索目录模型"
aria-label="搜索功能模型目录"
value={typeof v.capabilityModelSearch==='boolean'?String(v.capabilityModelSearch):v.capabilityModelSearch ?? ''}
onChange={event => {const currentValue=v.capabilityModelSearch;v.capabilityModelSearch=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}} />
{(v.capabilityFetchedModels(activeCapabilityKind, selectedCapabilityModelIndex).length === 0) ? (<span className={cx("settings-note")}>{"没有匹配的模型，可直接输入模型 ID。"}
</span>) : (null)}
{(v.capabilityFetchedModels(activeCapabilityKind, selectedCapabilityModelIndex)).map((modelId) => (<label key={modelId}
className={cx("capability-model-choice",{ active: selectedCapabilityModel.id === modelId })}><input type="radio"
checked={selectedCapabilityModel.id===modelId}
onChange={event => {const currentValue=selectedCapabilityModel.id;selectedCapabilityModel.id=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(modelId)) as typeof currentValue;(() => { v.resetCapabilityModelDetails(selectedCapabilityModel);
v.activeCapabilityPickerKey = ''; })();}} />
<span >{modelId}
</span>
</label>))}
</div>) : (null)}
</div>
<label className={cx("field-line")}>{" 显示名称 "}
<input type="text"
placeholder="可空，默认用模型 ID"
value={typeof selectedCapabilityModel.name==='boolean'?String(selectedCapabilityModel.name):selectedCapabilityModel.name ?? ''}
onChange={event => {const currentValue=selectedCapabilityModel.name;selectedCapabilityModel.name=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}} />
</label>
{(activeCapabilityKind === 'embedding') ? (<label className={cx("field-line")}>{" 向量维度 "}
<input type="number"
min="1"
step="1"
placeholder="可空"
value={typeof selectedCapabilityModel.dimensions==='boolean'?String(selectedCapabilityModel.dimensions):selectedCapabilityModel.dimensions ?? ''}
onChange={event => {const currentValue=selectedCapabilityModel.dimensions;selectedCapabilityModel.dimensions=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value === '' ? '' : Number(event.currentTarget.value))) as typeof currentValue;}} />
</label>) : (null)}
</div>
<p className={cx("model-effective-connection")}>{" 使用 "}
{v.capabilityProvider(selectedCapabilityModel)?.displayName || selectedCapabilityModel.provider || '独立连接'}
{" · "}
{v.capabilityProtocolTitle(v.capabilityConnection(selectedCapabilityModel, activeCapabilityKind).api, activeCapabilityKind)}
{" · "}
{v.capabilityConnection(selectedCapabilityModel, activeCapabilityKind).addressInherited ? '地址继承供应商' : '单独地址'}
{(selectedCapabilityModel.provider && (selectedCapabilityModel.protocolMode !== 'auto' || selectedCapabilityModel.baseUrl || selectedCapabilityModel.apiKey)) ? (<button type="button"
onClick={() => { v.resetCapabilityConnection(selectedCapabilityModel, activeCapabilityKind); }}>{"恢复继承"}
</button>) : (null)}
</p>
<p className={cx("settings-note")}>{"当前模型尚未进行实际生成测试。"}
</p>
{(v.capabilityCatalogStatus[v.capabilityFetchKey(activeCapabilityKind, selectedCapabilityModelIndex)]) ? (<p className={cx("settings-note")}>{v.catalogStatusLabel(v.capabilityCatalogStatus[v.capabilityFetchKey(activeCapabilityKind, selectedCapabilityModelIndex)])}
</p>) : (null)}
{(v.capabilityCatalogStatus[v.capabilityFetchKey(activeCapabilityKind, selectedCapabilityModelIndex)]?.warning) ? (<p className={cx("model-catalog-warning")}>{v.capabilityCatalogStatus[v.capabilityFetchKey(activeCapabilityKind, selectedCapabilityModelIndex)].warning}
</p>) : (null)}
{(selectedCapabilityModel.api === 'openai-responses-images') ? (<p className={cx("settings-note")}>{"此处模型 ID 填支持 image_generation 工具的聊天模型；图片模型与格式在默认参数中设置。"}
</p>) : (null)}
<section className={cx("model-connection-panel")}><h3 className={cx("model-form-heading")}>{"连接与协议"}
</h3>
<div className={cx("model-card-grid capability-model-grid")}><label className={cx("field-line")}>{" 协议 "}
<select value={selectedCapabilityModel.protocolMode === 'auto' ? '' : selectedCapabilityModel.api}
aria-label="协议"
onChange={event => { v.changeCapabilityProtocol(activeCapabilityKind, selectedCapabilityModel, (event as unknown as Event)); }}><option value="">{"自动 · "}
{v.capabilityProtocolTitle(v.capabilityProtocolRecommendation(activeCapabilityKind, selectedCapabilityModel), activeCapabilityKind)}
</option>
<optgroup label="当前供应商推荐"><option value={String(v.capabilityProtocolRecommendation(activeCapabilityKind, selectedCapabilityModel))}>{v.capabilityProtocolTitle(v.capabilityProtocolRecommendation(activeCapabilityKind, selectedCapabilityModel), activeCapabilityKind)}
{"（固定使用）"}
</option>
</optgroup>
<optgroup label="其它已支持协议">{(v.capabilityVisibleProtocolOptions(activeCapabilityKind, selectedCapabilityModel)).map((api) => (<option key={api.id}
value={String(api.id)}>{api.label}
</option>))}
</optgroup>
</select>
</label>
<label className={cx("field-line wide-field")}>{" API 地址 "}
<input type="text"
placeholder="留空继承供应商地址"
value={typeof selectedCapabilityModel.baseUrl==='boolean'?String(selectedCapabilityModel.baseUrl):selectedCapabilityModel.baseUrl ?? ''}
onChange={event => {const currentValue=selectedCapabilityModel.baseUrl;selectedCapabilityModel.baseUrl=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}} />
</label>
<label className={cx("field-line")}>{" API Key "}
<input type="password"
placeholder="留空继承供应商密钥；可用 $ENV"
value={typeof selectedCapabilityModel.apiKey==='boolean'?String(selectedCapabilityModel.apiKey):selectedCapabilityModel.apiKey ?? ''}
onChange={event => {const currentValue=selectedCapabilityModel.apiKey;selectedCapabilityModel.apiKey=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}} />
</label>
<label className={cx("field-line")}>{" 超时（秒） "}
<input type="number"
min="1"
step="1"
placeholder="留空使用系统超时"
value={typeof v.capabilityTimeoutSeconds==='boolean'?String(v.capabilityTimeoutSeconds):v.capabilityTimeoutSeconds ?? ''}
onChange={event => {const currentValue=v.capabilityTimeoutSeconds;v.capabilityTimeoutSeconds=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value === '' ? '' : Number(event.currentTarget.value))) as typeof currentValue;}} />
</label>
</div>
<p className={cx("settings-note")}>{"地址和密钥留空继承供应商。默认生成参数仅作用于当前模型。"}
</p>
</section>
<div className={cx("model-card-options")}><label ><input checked={v.activeCapabilityGroup.defaultModel === v.capabilityModelKey(selectedCapabilityModel)}
name="capability-default-model"
type="radio"
onChange={() => { v.setCapabilityDefaultModel(activeCapabilityKind, v.capabilityModelKey(selectedCapabilityModel)); }} />
{" 默认 "}
</label>
</div>
<CapabilityParameterSettings model={selectedCapabilityModel}
kind={activeCapabilityKind}
onDefaultsChange={event => { selectedCapabilityModel.defaults = event; }} />
{(activeCapabilityKind === 'embedding') ? (<p className={cx("settings-note")}>{"留空使用模型默认维度。已有知识库索引使用的维度应保持一致。"}
</p>) : (null)}
</article>
</section>) : (null))}
</section>) : (null))))}
</section>
</div>);
});
