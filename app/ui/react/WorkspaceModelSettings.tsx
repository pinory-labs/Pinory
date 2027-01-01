import { useUiText } from "../app/interface-messages";
import { capabilityWords } from "../app/model-capabilities";
import { useInterfaceLanguage } from "../app/interface-language";
import {observer} from 'mobx-react-lite';
import type {WorkspaceView} from '../app/workspace-controller';
import {Fragment, useRef} from 'react';
import {clsx as cx} from 'clsx';
import {workspaceRef} from './workspace-bindings';
import {CapabilityParameterSettings} from './settings-components';
import type {ModelManagerTab} from '../app/workspace-types';

const ProviderCatalog = observer(function ProviderCatalog({v}: {v: WorkspaceView}) {
  const text = useUiText();
  const panel = useRef<HTMLElement>(null);
  const rows = v.filteredFetchedProviderModels;
  const selected = rows.filter(row => row.pending);
  const options = (canChat: boolean) => <>
    <option value="chat" disabled={!v.providerSupportsChat || !canChat}>{text('chatLabel')}</option>
    {v.capabilityManagerTabs.map(tab => <option key={tab.id} value={tab.id}>{text(capabilityWords[tab.id][0])}</option>)}
  </>;
  const fetchModels = async () => {
    await v.fetchProviderModels();
    if (v.hasFetchedProviderModels || v.providerCatalogError)
      requestAnimationFrame(() => panel.current?.scrollIntoView({block: 'nearest'}));
  };
  return <section className="fetched-models-panel" ref={panel}>
    <div className="manager-title fetched-models-head">
      <strong>{text('modelCatalog')}{v.hasFetchedProviderModels && ` (${v.fetchedProviderModelIds.length})`}</strong>
      <div className="manager-title-actions">
        <button type="button" className="manager-primary" disabled={v.isFetchingProviderModels || !v.providerSupportsChat}
          onClick={() => void fetchModels()}>{text(v.isFetchingProviderModels ? 'fetchingModels' : 'fetchModels')}</button>
        <select aria-label={text('addManualModel')} value="" disabled={v.modelConfigReadOnly}
          onChange={event => v.addManualModel(event.currentTarget.value as ModelManagerTab)}>
          <option value="" disabled>{text('addManualModel')}</option>
          {options(true)}
        </select>
      </div>
    </div>
    {v.providerCatalogError && <p role="alert" className="model-catalog-warning">{text('modelCatalogFailed', {detail: v.providerCatalogError})}</p>}
    {v.hasFetchedProviderModels && <>
      <div className="model-catalog-source">{v.catalogStatusLabel(v.providerCatalogStatus ?? undefined)}</div>
      {!v.providerCatalogError && v.providerCatalogStatus?.warning && <p className="model-catalog-warning">{v.providerCatalogStatus.warning}</p>}
      {v.fetchedProviderModelIds.length ? <>
        <div className="model-catalog-toolbar">
          <input type="search" placeholder={text('searchModelCatalog')} aria-label={text('searchModelCatalog')}
            value={v.providerModelSearch} onChange={event => { v.providerModelSearch = event.currentTarget.value; }} />
          <button type="button" disabled={v.modelConfigReadOnly || !rows.some(row => !row.kind)}
            onClick={() => v.selectFilteredFetchedModels(true)}>{text('selectModelMatches')}</button>
          <button type="button" disabled={v.modelConfigReadOnly || !selected.length}
            onClick={() => v.selectFilteredFetchedModels(false)}>{text('clearModelMatches')}</button>
          <select aria-label={text('batchModelType')} value="" disabled={v.modelConfigReadOnly || !selected.length}
            onChange={event => v.changeCatalogModelType(event.currentTarget.value as ModelManagerTab)}>
            <option value="" disabled>{text('batchModelType')}{selected.length ? ` (${selected.length})` : ''}</option>
            {options(selected.every(row => row.canChat))}
          </select>
        </div>
        <div className="fetched-model-list">
          {rows.map(({id, kind, pending, canChat}) => <div key={id} className={cx('fetched-model-row', {pending})}>
            <label>
              <input type="checkbox" checked={!!kind} disabled={v.modelConfigReadOnly || !!kind && !pending}
                onChange={event => v.setFetchedModelSelected(id, event.currentTarget.checked)} />
              <span title={id}>{id}</span>
            </label>
            <small>{kind && text(pending ? 'catalogModelPending' : 'catalogModelConfigured')}</small>
            <select aria-label={text('catalogModelType', {id})} value={kind ?? 'chat'} disabled={v.modelConfigReadOnly}
              onChange={event => v.changeCatalogModelType(event.currentTarget.value as ModelManagerTab, id)}>
              {options(canChat)}
            </select>
          </div>)}
          {!rows.length && <div className="manager-empty detail">{text('noCatalogMatches')}</div>}
        </div>
      </> : <div className="manager-empty detail">{text('providerReturnedNoModels')}</div>}
    </>}
  </section>;
});

export const WorkspaceModelSettings=observer(function WorkspaceModelSettings({v}:{v:WorkspaceView}) {
  const text = useUiText();
  const locale = useInterfaceLanguage();
const {selectedModelDraft,selectedCapabilityModel,activeCapabilityKind,selectedCapabilityModelIndex}=v;
const accountModel = v.selectedModelProviderSource === 'account';
const showingChatModel = !v.showModelDefaults && v.activeModelManagerTab === 'chat' && !!selectedModelDraft;
const typeSelector = (kind: ModelManagerTab) => <select aria-label={text('modelType')}
  value={kind} disabled={v.modelConfigReadOnly} onChange={event => v.editModelType(event.currentTarget.value as ModelManagerTab)}>
  <option value="chat" disabled={!v.providerSupportsChat || !!selectedCapabilityModel && (!selectedCapabilityModel.provider || !!selectedCapabilityModel.apiKey
    || selectedCapabilityModel.credentialConfigured && !selectedCapabilityModel.clearApiKey)}>{text('chatLabel')}</option>
  {v.capabilityManagerTabs.map(tab => <option key={tab.id} value={tab.id}>{text(capabilityWords[tab.id][0])}</option>)}
</select>;
return (<div inert={v.isDeletingModelProvider || v.isSavingModelProvider || v.isSavingCapabilityModels}
className={cx("manager-layout model-manager")}><aside className={cx("manager-list model-manager-sidebar")}><div className={cx("manager-section-titlebar model-section-titlebar")}><strong >{text("modelProviders")}
</strong>
<button type="button"
title={text("addProvider")}
disabled={v.modelConfigReadOnly}
onClick={() => { v.startNewProviderDraft(); }}
className={cx("manager-section-action")}>{text("addNew")}
</button>
</div>
{v.modelsConfig?.scopeMode !== "managed" && <label className="model-scope-toggle"><input type="checkbox" checked={v.modelConfigScope === 'global'}
disabled={!v.modelsConfig || v.isLoadingModelScope || v.modelAuthBusy || v.isSavingModelProvider || v.isSavingCapabilityModels || v.isDeletingModelProvider || v.isFetchingProviderModels || !!v.testingModelKey}
onChange={event => { void v.changeModelConfigScope(event.currentTarget.checked); }} />
<span>{text('useGlobalModels')}</span>
{v.modelConfigReadOnly && <span className="model-scope-status">{text('globalModelsReadOnly')}</span>}
</label>}
{v.modelsConfig?.scopeMode === "managed" && v.modelsConfig.hasProjectModels &&
  <button type="button" className="manager-section-action" disabled={v.isLoadingModelScope || v.isSavingModelProvider || v.isSavingCapabilityModels || v.isDeletingModelProvider}
    onClick={() => { void v.saveCapabilityModels(false, true); }}>{text("managedProjectModels")}</button>}
<select aria-label={text("filterByModelPurpose")}
value={typeof v.modelManagerFilter==='boolean'?String(v.modelManagerFilter):v.modelManagerFilter ?? ''}
onChange={event => {const currentValue=v.modelManagerFilter;v.modelManagerFilter=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}}
className={cx("model-manager-filter")}><option value="all">{text("allModelPurposes")}
</option>
<option value="chat">{text("chatLabel")}
</option>
{(v.capabilityManagerTabs).map((tab) => (<option key={tab.id}
value={String(tab.id)}>{text(capabilityWords[tab.id][0])}
</option>))}
</select>
<div className={cx("manager-section-panel model-provider-tree")}>{(v.visibleProviderTreeItems).map((providerItem) => (<Fragment key={providerItem.key}><button type="button"
onClick={() => { v.selectChatProviderTreeItem(providerItem); }}
className={cx("manager-list-item provider-node tree-parent-node",{ active: !v.showModelDefaults && v.activeModelManagerTab === 'chat' && selectedModelDraft === null && providerItem.key === v.activeChatProviderKey })}><strong >{providerItem.label}
</strong>
<em >{providerItem.models.length + v.providerCapabilityNodes(providerItem.key).length}
</em>
</button>
{(providerItem.key === v.activeChatProviderKey) ? (<div className={cx("provider-model-list tree-child-list")}>{(providerItem.models).map((model,index) => (<Fragment key={'chat:' + index}>{(v.matchesModelFilter('chat')) ? (<button type="button"
onClick={() => { v.openChatModelManager();
v.selectModelDraft(index); }}
className={cx("manager-list-item child model-node tree-child-node",{ active: !v.showModelDefaults && v.activeModelManagerTab === 'chat' && index === v.selectedModelIndex })}><span className={cx("model-kind-badge")}>{text("chatLabel")}
</span>
<strong >{model.name || model.id || text("newModel")}
</strong>
</button>) : (null)}
</Fragment>))}
{(v.providerCapabilityNodes(providerItem.key)).map((node) => (<Fragment key={node.kind + ':' + node.index}>{(v.matchesModelFilter(node.kind)) ? (<button type="button"
onClick={() => { v.selectProviderCapability(node.kind, node.index); }}
className={cx("manager-list-item child model-node capability-model-node tree-child-node",{ active: !v.showModelDefaults && activeCapabilityKind === node.kind && selectedCapabilityModelIndex === node.index })}><span className={cx("model-kind-badge")}>{text(capabilityWords[node.kind][0])}
</span>
<strong >{v.capabilityModelTitle(node.model)}
</strong>
</button>) : (null)}
</Fragment>))}
</div>) : (null)}
</Fragment>))}
{(v.standaloneCapabilityNodes.length) ? (<><strong className={cx("model-tree-group-label")}>{text("standaloneConnection")}
</strong>
{(v.standaloneCapabilityNodes).map((node) => (<button key={node.kind + ':' + node.index}
type="button"
onClick={() => { v.selectCapabilityModel(node.kind, node.index); }}
className={cx("manager-list-item child capability-model-node",{ active: !v.showModelDefaults && activeCapabilityKind === node.kind && selectedCapabilityModelIndex === node.index })}><span className={cx("model-kind-badge")}>{text(capabilityWords[node.kind][0])}
</span>
<strong >{v.capabilityModelTitle(node.model)}
</strong>
</button>))}
</>) : (null)}
</div>
<button type="button"
onClick={() => { v.openModelDefaults(); }}
className={cx("manager-list-item model-defaults-node",{ active: v.showModelDefaults })}><strong >{text("modelDefaultsAndTools")}
</strong>
</button>
</aside>
<section inert={v.isLoadingModelScope || v.modelConfigReadOnly && !showingChatModel && !v.showModelDefaults}
className={cx("manager-detail")}>{(v.showModelDefaults) ? (<section className={cx("model-defaults-panel")}><div className={cx("manager-title")}><strong >{text("modelDefaultsAndTools")}
</strong>
</div>
<p className={cx("settings-note")}>{text("modelDefaultsHint")}
</p>
<label className={cx("field-line")}>{text("defaultChatModel")}
<select disabled={v.modelConfigReadOnly} aria-label={text("defaultChatModel")}
value={typeof v.defaultChatModelDraft==='boolean'?String(v.defaultChatModelDraft):v.defaultChatModelDraft ?? ''}
onChange={event => {v.defaultChatModelDraft=event.currentTarget.value;}}><option value="">{text("inheritDefaultOrFirst")}
</option>
{v.defaultChatModelDraft && !v.defaultChatModelOptions.some(option => option.key === v.defaultChatModelDraft) &&
  <option value={v.defaultChatModelDraft}>{text("savedDefaultUnavailable")}</option>}
{(v.defaultChatModelOptions).map((option) => (<option key={option.key}
value={String(option.key)}>{option.label}
</option>))}
</select>
</label>
{(v.capabilityManagerTabs).map((tab) => (<div key={tab.id}
className={cx("model-default-row")}><label className={cx("field-line")}>{text(capabilityWords[tab.id][0])}
{text("defaultModel")}
<select disabled={v.modelConfigReadOnly || !v.capabilityModelDrafts[tab.id].models.length}
value={typeof v.capabilityModelDrafts[tab.id].defaultModel==='boolean'?String(v.capabilityModelDrafts[tab.id].defaultModel):v.capabilityModelDrafts[tab.id].defaultModel ?? ''}
onChange={event => {const currentValue=v.capabilityModelDrafts[tab.id].defaultModel;v.capabilityModelDrafts[tab.id].defaultModel=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}}><option value="">{text("notConfigured")}
</option>
{(v.capabilityModelDrafts[tab.id].models.filter(item => item.id.trim())).map((model) => (<option key={v.capabilityModelKey(model)}
value={String(v.capabilityModelKey(model))}>{v.capabilityProvider(model)?.displayName || model.provider || text("standaloneConnection")}
{" / "}
{v.capabilityModelTitle(model)}
</option>))}
</select>
</label>
{(v.isExecutableCapabilityKind(tab.id)) ? (<label className={cx("capability-tool-toggle")}><input type="checkbox"
checked={v.isCapabilityToolEnabled(tab.id)}
onChange={event => { v.handleCapabilityToolEnabledChange(tab.id, (event as unknown as Event)); }} />
{text("enableTool")}
</label>) : (null)}
<button type="button"
onClick={() => { v.openCapabilityModelManager(tab.id); }}
className={cx("manager-secondary")}>{text("configureModel")}
</button>
</div>))}
</section>) : ((v.activeModelManagerTab === 'chat' && selectedModelDraft === null) ? (accountModel ? <section className="model-section">
<div className="manager-title"><strong>{v.selectedProviderDisplayName}</strong></div>
<p className="settings-note">{text("accountProviderHint")}</p>
</section> : <><div className={cx("manager-title")}><span className={cx("manager-heading")}><strong >{text("provider")}
</strong>
</span>
<span className={cx("manager-title-actions")}>{(v.selectedProviderName) ? (<button type="button"
disabled={v.modelConfigReadOnly || v.isDeletingModelProvider || v.isSavingModelProvider || v.isFetchingProviderModels || !!v.testingModelKey || v.selectedModelProviderSource !== v.modelConfigScope || v.modelsConfig?.activeScope !== v.modelConfigScope}
onClick={() => { void v.deleteModelProvider(); }}
className={cx("manager-danger")}>{v.isDeletingModelProvider ? text("deletingProvider") : text("deleteProvider")}
</button>) : (null)}
</span>
</div>
{(v.modelSetupHint) ? (<section className={cx("manager-empty detail")}>{v.modelSetupHint}
</section>) : (null)}
{(!v.providerSupportsChat) ? (<p className={cx("settings-note")}>{text("capabilityProviderHint")}
</p>) : (null)}
<fieldset className={cx("model-auth-card", "model-settings-fields")} disabled={v.modelConfigReadOnly}><div className={cx("provider-grid")}><label className={cx("field-line")}>{text("providerType")}
<select aria-label={text("providerType")}
value={typeof v.providerProfileDraft==='boolean'?String(v.providerProfileDraft):v.providerProfileDraft ?? ''}
onChange={event => {const currentValue=v.providerProfileDraft;v.providerProfileDraft=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;(() => { v.applyProviderProfile(); })();}}>{(v.providerProfiles).map((profile) => (<option key={profile.id}
value={String(profile.id)}>{profile.label}
</option>))}
</select>
</label>
<label className={cx("field-line")}>{text("optionalDisplayName")}
<input type="text"
placeholder={text("providerNameExample")}
value={typeof v.providerDisplayNameDraft==='boolean'?String(v.providerDisplayNameDraft):v.providerDisplayNameDraft ?? ''}
onChange={event => {const currentValue=v.providerDisplayNameDraft;v.providerDisplayNameDraft=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}} />
</label>
<label className={cx("field-line wide-field")}>{text("defaultApiUrl")}
<input type="text"
placeholder="http://127.0.0.1:8090/v1"
value={typeof v.providerBaseUrl==='boolean'?String(v.providerBaseUrl):v.providerBaseUrl ?? ''}
onChange={event => {const currentValue=v.providerBaseUrl;v.providerBaseUrl=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}} />
</label>
<div className={cx("field-line secret-field")}>{" API Key "}
<span className={cx("secret-input")}><input ref={workspaceRef(v,"apiKeyInput")}
aria-label="API Key"
type={v.showApiKey ? 'text' : 'password'}
placeholder={text(v.modelsConfig?.providers.some(item => item.name === v.selectedProviderName && item.credentialConfigured)
  ? "keepSavedModelKey" : "apiKeyExample")}
value={typeof v.providerApiKey==='boolean'?String(v.providerApiKey):v.providerApiKey ?? ''}
onChange={event => { v.providerApiKey = event.currentTarget.value; }} />
<button type="button"
title={v.showApiKey ? text("hideApiKey") : text("showApiKey")}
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
{!v.providerApiKey && v.modelsConfig?.providers.filter(provider => provider.name === v.selectedProviderName).map(provider => {
  const inherited = provider.credentialSource === "global";
  if (!inherited && !provider.connectionUnavailable) return null;
  const sameTarget = provider.baseUrl === v.providerBaseUrl && provider.api === v.providerApiType && provider.name === v.providerNameDraft;
  return <small key={provider.name} className="model-scope-status">{text(!inherited || !sameTarget ? "modelAuthenticationPending"
    : provider.connectionUnavailable ? "globalConnectionUnavailable" : "usingGlobalConnection")}</small>;
})}
</div>
</div>
<div className={cx("provider-grid")}><label className={cx("field-line")}>{text("providerIdentifier")}
<input type="text"
required={true}
placeholder={text("editableAutomaticValue")}
value={typeof v.providerNameDraft==='boolean'?String(v.providerNameDraft):v.providerNameDraft ?? ''}
onChange={event => {const currentValue=v.providerNameDraft;v.providerNameDraft=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}} />
</label>
{(v.providerSupportsChat) ? (<label className={cx("field-line")}>{text("defaultChatApi")}
<select aria-label={text("defaultChatApi")}
value={typeof v.providerApiType==='boolean'?String(v.providerApiType):v.providerApiType ?? ''}
onChange={event => {const currentValue=v.providerApiType;v.providerApiType=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}}>{(v.apiOptions).map((api) => (<option key={api.id}
value={String(api.id)}>{api.label}
</option>))}
</select>
</label>) : (null)}
</div>
<p className={cx("settings-note")}>{text("providerIdentifierHint")}
</p>
<details className="capability-advanced-panel">
<summary>{text("advancedSettings")}</summary>
<div className={cx("provider-grid")}><label className={cx("field-line")}>{text("credentialOverride")}
<select aria-label={text("credentialOverride")}
value={typeof v.providerAuthHeader==='boolean'?String(v.providerAuthHeader):v.providerAuthHeader ?? ''}
onChange={event => {const currentValue=v.providerAuthHeader;v.providerAuthHeader=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}}><option value={String(false)}>{text("autoProviderProtocol")}
</option>
<option value={String(true)}>{text("addBearerHeader")}
</option>
</select>
</label>
{(v.providerSupportsChat) ? (<label className={cx("field-line")}>{text("defaultMessageRole")}
<select aria-label={text("defaultMessageRole")}
value={typeof v.providerDeveloperRoleMode==='boolean'?String(v.providerDeveloperRoleMode):v.providerDeveloperRoleMode ?? ''}
onChange={event => {const currentValue=v.providerDeveloperRoleMode;v.providerDeveloperRoleMode=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}}><option value="inherit">{text("autoModelProtocol")}
</option>
<option value="supported">{text("useDeveloperRole")}
</option>
<option value="unsupported">{text("useSystemRole")}
</option>
</select>
</label>) : (null)}
</div>
</details>
</fieldset>
{(v.selectedProviderAuth?.oauthSupported) ? (<section className={cx("model-oauth-card")}><div className={cx("model-oauth-head")}><div ><strong >{"Pi OAuth"}
</strong>
<span >{v.selectedProviderAuth?.oauthName || text("piManagedProviderLogin")}
</span>
</div>
<span className={cx("model-oauth-status",{ connected: v.selectedProviderAuth.oauthConfigured })}>{v.selectedProviderAuth.oauthConfigured ? text("providerSignedIn") : text("providerSignedOut")}
</span>
</div>
<p className={cx("settings-note")}>{text("piOAuthHint")}
</p>
<div className={cx("model-oauth-actions")}>{(!v.selectedProviderAuth.oauthConfigured || v.selectedProviderAuth.inherited) ? (<button type="button"
disabled={v.modelConfigReadOnly || v.modelAuthBusy || v.isSavingModelProvider || !v.modelAuthProviderId || v.modelsConfig?.activeScope !== v.modelConfigScope}
onClick={() => { void v.startModelOAuthLogin(); }}
className={cx("manager-primary")}>{v.modelAuthBusy ? text("providerSignInPending") : v.selectedProviderAuth.inherited ? text("projectOAuthLogin") : (v.selectedProviderAuth.oauthLoginLabel || text("signInWithPiOAuth"))}
</button>) : (<button type="button"
disabled={v.modelConfigReadOnly || v.modelAuthBusy || v.modelsConfig?.activeScope !== v.modelConfigScope}
onClick={() => { void v.logoutModelOAuth(); }}
className={cx("manager-secondary")}>{v.modelAuthBusy ? text("workingApproval") : text("signOutOfOAuth")}
</button>)}
{(v.selectedProviderAuth?.oauthSubscription) ? (<span className={cx("model-oauth-subscription")}>{text("subscriptionSignIn")}
</span>) : (null)}
</div>
{(v.modelAuthOperation) ? (<div className={cx("model-oauth-progress")}><div className={cx("model-oauth-progress-head")}><strong >{v.modelAuthOperation.status === 'waiting_for_prompt' ? text("awaitingOAuthInput") : v.modelAuthOperation.status === 'succeeded' ? text("providerSignInSucceeded") : v.modelAuthOperation.status === 'failed' ? text("providerSignInFailed") : text("providerSigningIn")}
</strong>
<span >{v.modelAuthOperation.providerId}
</span>
</div>
{(v.modelAuthEvents.length) ? (<div className={cx("model-oauth-events")}>{(v.modelAuthEvents).map((event,index) => (<div key={index}
className={cx("model-oauth-event")}>{(event.type === 'auth_url') ? (<><span >{event.instructions || text("openOAuthPageHint")}
</span>
<a href={event.url}
target="_blank"
rel="noreferrer">{text("openOAuthPage")}
</a>
</>) : ((event.type === 'device_code') ? (<><span >{text("deviceCode")}
<code >{event.userCode}
</code>
</span>
<a href={event.verificationUri}
target="_blank"
rel="noreferrer">{text("openVerificationPage")}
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
disabled={true}>{text("chooseOption")}
</option>
{(v.modelAuthOperation.prompt.options).map((option) => (<option key={option.id}
value={String(option.id)}>{option.label}
{option.description ? ` · ${option.description}` : ''}
</option>))}
</select>
</label>)}
<button type="submit"
disabled={!v.modelAuthPromptValue.trim()}
className={cx("manager-primary")}>{text("submit")}
</button>
</form>) : (null)}
{(v.modelAuthError) ? (<p className={cx("model-oauth-error")}>{v.modelAuthError}
</p>) : (null)}
</div>) : ((v.modelAuthError) ? (<p className={cx("model-oauth-error")}>{v.modelAuthError}
</p>) : (null))}
</section>) : (null)}
<ProviderCatalog v={v} />
</>) : ((v.activeModelManagerTab === 'chat' && selectedModelDraft) ? (<section className={cx("model-section")}><div className={cx("model-section-head")}><span ><strong >{text("models")}
</strong>
</span>
<span className={cx("model-section-actions")}><select aria-label={text("modelTestContent")}
disabled={Boolean(v.testingModelKey)}
value={typeof v.modelTestKind==='boolean'?String(v.modelTestKind):v.modelTestKind ?? ''}
onChange={event => {const currentValue=v.modelTestKind;v.modelTestKind=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}}><option value="generation">{text("textGeneration")}
</option>
<option value="tools">{text("toolCalling")}
</option>
</select>
<button type="button"
disabled={Boolean(v.testingModelKey)}
onClick={() => { void v.testSelectedModel(); }}>{v.testingModelKey ? text("testingModel") : text("testModel")}
</button>
{!accountModel && <button type="button" disabled={v.modelConfigReadOnly}
onClick={() => { v.removeManualModel(v.selectedModelIndex ?? 0); }}
className={cx("model-danger")}>{text("remove")}
</button>}
</span>
</div>
{(v.modelTestResult) ? (<div className={cx("model-test-result",{ ok: v.modelTestResult.ok, error: !v.modelTestResult.ok })}><strong >{v.modelTestResult.ok ? text("modelTestPassed") : text("modelTestFailed")}
</strong>
<span >{v.modelTestResult.message}
</span>
{(v.modelTestResult.latencyMs) ? (<em >{v.modelTestResult.latencyMs}
{"ms"}
</em>) : (null)}
</div>) : (null)}
<p className={cx("settings-note")}>{text("modelTestHint")}
</p>
<p className={cx("model-availability",{ ok: v.selectedModelAvailability?.ok, error: v.selectedModelAvailability && !v.selectedModelAvailability.ok })}>{v.selectedModelAvailability ? (v.selectedModelAvailability.ok ? text("modelPassed") : text("modelTestFailed")) + ' · ' + new Date(v.selectedModelAvailability.checkedAt).toLocaleString(locale) : text("configurationNotTested")}
</p>
<p className={cx("model-effective-connection")}>{text("useAction")}
{v.selectedProviderDisplayName}
{" · "}
{v.apiOptions.find(item => item.id === v.selectedModelConnection.api)?.label || v.selectedModelConnection.api}
{" · "}
{accountModel ? text("accountManagedConnection") : v.selectedModelConnection.addressInherited ? text("inheritProviderUrl") : text("customModelUrl")}
{!accountModel && !v.modelConfigReadOnly && (selectedModelDraft.api || selectedModelDraft.baseUrl) ? (<button type="button"
onClick={() => { v.resetChatConnection(selectedModelDraft); }}>{text("resetToInherited")}
</button>) : (null)}
</p>
<article className={cx("model-card")}><fieldset className="model-settings-fields" disabled={v.modelConfigReadOnly && !accountModel}>
<h3 className={cx("model-form-heading")}>{accountModel ? text("pinoryModelUseSettings") : text("modelAndConnection")}
</h3>
<div className={cx("model-card-grid")}>{!accountModel && <label className="field-line">{text('modelType')}{typeSelector('chat')}</label>}{!accountModel && <label className={cx("field-line")}>{text("modelId")}
<input type="text"
placeholder="gpt-5.5"
value={typeof selectedModelDraft.id==='boolean'?String(selectedModelDraft.id):selectedModelDraft.id ?? ''}
onChange={event => {const currentValue=selectedModelDraft.id;selectedModelDraft.id=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}} />
</label>}
<label className={cx("field-line")}>{text("displayName")}
<input type="text"
placeholder={text("displayNameDefaultsToId")}
value={typeof selectedModelDraft.name==='boolean'?String(selectedModelDraft.name):selectedModelDraft.name ?? ''}
onChange={event => {const currentValue=selectedModelDraft.name;selectedModelDraft.name=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}} />
</label>
</div>
{!accountModel && <div className={cx("model-card-grid")}><label className={cx("field-line")}>{text("chatApi")}
<select aria-label={text("chatApi")}
value={typeof selectedModelDraft.api==='boolean'?String(selectedModelDraft.api):selectedModelDraft.api ?? ''}
onChange={event => {const currentValue=selectedModelDraft.api;selectedModelDraft.api=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}}><option value="">{text("inheritProviderApi", { name: v.apiOptions.find(api => api.id === v.providerApiType)?.label || v.providerApiType })}
</option>
{(v.apiOptions).map((api) => (<option key={api.id}
value={String(api.id)}>{api.label}
</option>))}
</select>
</label>
<label className={cx("field-line")}>{text("optionalApiUrl")}
<input type="text"
placeholder={text("leaveBlankToInheritProviderUrl")}
value={typeof selectedModelDraft.baseUrl==='boolean'?String(selectedModelDraft.baseUrl):selectedModelDraft.baseUrl ?? ''}
onChange={event => {const currentValue=selectedModelDraft.baseUrl;selectedModelDraft.baseUrl=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}} />
</label>
</div>}
<h3 className={cx("model-form-heading")}>{text("modelCapabilitiesAndLimits")}
</h3>
<div className={cx("model-card-grid")}><label className={cx("field-line")}>{text("reasoningCapability")}
<select aria-label={text("reasoningCapability")}
value={typeof selectedModelDraft.reasoningMode==='boolean'?String(selectedModelDraft.reasoningMode):selectedModelDraft.reasoningMode ?? ''}
onChange={event => {const currentValue=selectedModelDraft.reasoningMode;selectedModelDraft.reasoningMode=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}}><option value="auto">{text("automaticValue", { value: text(selectedModelDraft.catalog?.reasoning == null ? "modelDataUnknown" : selectedModelDraft.catalog.reasoning ? "supported" : "unsupported") })}
</option>
<option value="supported">{text("supported")}
</option>
<option value="unsupported">{text("unsupported")}
</option>
</select>
</label>
<label className={cx("field-line")}>{text("imageInput")}
<select aria-label={text("imageInput")}
value={typeof selectedModelDraft.visionMode==='boolean'?String(selectedModelDraft.visionMode):selectedModelDraft.visionMode ?? ''}
onChange={event => {const currentValue=selectedModelDraft.visionMode;selectedModelDraft.visionMode=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}}><option value="auto">{text("automaticValue", { value: text(selectedModelDraft.catalog?.vision == null ? "modelDataUnknown" : selectedModelDraft.catalog.vision ? "supported" : "unsupported") })}
</option>
<option value="supported">{text("supported")}
</option>
<option value="unsupported">{text("unsupported")}
</option>
</select>
</label>
<label className={cx("field-line")}>{text("inputBudgetTokens")}
<input type="number"
min="1"
step="1"
placeholder={text("blankUsesDefaultPolicy")}
value={typeof selectedModelDraft.inputTokenLimit==='boolean'?String(selectedModelDraft.inputTokenLimit):selectedModelDraft.inputTokenLimit ?? ''}
onChange={event => {const currentValue=selectedModelDraft.inputTokenLimit;selectedModelDraft.inputTokenLimit=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value === '' ? '' : Number(event.currentTarget.value))) as typeof currentValue;}} />
</label>
<label className={cx("field-line")}>{text("outputLimitTokens")}
<input type="number"
min="1"
step="1"
placeholder={selectedModelDraft.catalog?.maxTokens ? text("automaticValue", { value: selectedModelDraft.catalog.maxTokens }) : text("unknownAutomaticModelMetadata")}
value={typeof selectedModelDraft.maxTokens==='boolean'?String(selectedModelDraft.maxTokens):selectedModelDraft.maxTokens ?? ''}
onChange={event => {const currentValue=selectedModelDraft.maxTokens;selectedModelDraft.maxTokens=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value === '' ? '' : Number(event.currentTarget.value))) as typeof currentValue;}} />
</label>
</div>
{(selectedModelDraft.reasoning) ? (<p className={cx("settings-note")}>{text("thinkingLevelsAvailable", { levels: v.selectedModelThinkingSummary })}
</p>) : (null)}
<p className={cx("settings-note")}>{text("inputBudgetHint")}
</p>
<p className={cx("settings-note")}>{text("inputCountingHint")}
</p>
{(selectedModelDraft.inputTokenLimit && v.selectedModelInputCounting) ? (<p className={cx("settings-note")}>{text("inputCountingMethod", { method: v.selectedModelInputCounting.note ?? "" })}
</p>) : (null)}
{(v.selectedModelCapabilityState.reasoning === null || v.selectedModelCapabilityState.vision === null) ? (<p className={cx("settings-note")}>{text("modelMetadataHint")}
</p>) : (null)}
{!accountModel && <><details className={cx("capability-advanced-panel")}><summary >{text("advancedSettings")}
</summary>
<p className={cx("settings-note")}>{text("advancedModelHint")}
</p>
<div className={cx("model-card-options model-compat-grid")}><label className={cx("field-line")}>{text("contextWindowTokens")}
<input type="number"
min="1"
step="1"
placeholder={selectedModelDraft.catalog?.contextWindow ? text("automaticValue", { value: selectedModelDraft.catalog.contextWindow }) : text("unknownAutomaticModelMetadata")}
value={typeof selectedModelDraft.contextWindow==='boolean'?String(selectedModelDraft.contextWindow):selectedModelDraft.contextWindow ?? ''}
onChange={event => {const currentValue=selectedModelDraft.contextWindow;selectedModelDraft.contextWindow=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value === '' ? '' : Number(event.currentTarget.value))) as typeof currentValue;}} />
</label>
<label title={text("strictToolParametersHint")}><input type="checkbox"
checked={Boolean(selectedModelDraft.strictTools)}
onChange={event => { selectedModelDraft.strictTools = event.currentTarget.checked; }} />
{text("strictToolParameters")}
</label>
<p className={cx("settings-note")}>{text("providerAuthAndRoleHint")}
</p>
{(v.selectedModelUsesOpenAICompat) ? (<>{(v.selectedModelUsesOpenAICompletions && selectedModelDraft.reasoning) ? (<label >{text("reasoningFormat")}
<select value={typeof selectedModelDraft.thinkingCompat==='boolean'?String(selectedModelDraft.thinkingCompat):selectedModelDraft.thinkingCompat ?? ''}
onChange={event => {const currentValue=selectedModelDraft.thinkingCompat;selectedModelDraft.thinkingCompat=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}}>{(v.thinkingCompatOptions).map((item) => (<option key={item.id || 'default'}
value={String(item.id)}>{item.label}
</option>))}
</select>
</label>) : (null)}
<label >{text("sessionIdFormat")}
<select value={typeof selectedModelDraft.sessionAffinityFormat==='boolean'?String(selectedModelDraft.sessionAffinityFormat):selectedModelDraft.sessionAffinityFormat ?? ''}
onChange={event => {const currentValue=selectedModelDraft.sessionAffinityFormat;selectedModelDraft.sessionAffinityFormat=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}}>{(v.sessionAffinityOptions).map((item) => (<option key={item.id || 'default'}
value={String(item.id)}>{item.label}
</option>))}
</select>
</label>
{(v.selectedModelUsesOpenAICompletions) ? (<label >{text("outputLengthField")}
<select value={typeof selectedModelDraft.maxTokensField==='boolean'?String(selectedModelDraft.maxTokensField):selectedModelDraft.maxTokensField ?? ''}
onChange={event => {const currentValue=selectedModelDraft.maxTokensField;selectedModelDraft.maxTokensField=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}}><option value="">{text("automaticByApi")}
</option>
<option value="max_completion_tokens">{"max_completion_tokens"}
</option>
<option value="max_tokens">{"max_tokens"}
</option>
</select>
</label>) : (null)}
<label >{text("modelMessageRole")}
<select value={typeof selectedModelDraft.developerRoleMode==='boolean'?String(selectedModelDraft.developerRoleMode):selectedModelDraft.developerRoleMode ?? ''}
onChange={event => {const currentValue=selectedModelDraft.developerRoleMode;selectedModelDraft.developerRoleMode=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}}><option value="inherit">{text("automaticOrProviderRole")}
</option>
<option value="supported">{text("useDeveloperRole")}
</option>
<option value="unsupported">{text("useSystemRole")}
</option>
</select>
</label>
</>) : (null)}
</div>
{(selectedModelDraft.reasoning) ? (<details className={cx("thinking-map-panel")}><summary >{text("advancedThinkingLevels")}
</summary>
<p className={cx("settings-note")}>{text("thinkingLevelsHint")}
</p>
<div className={cx("thinking-map-grid")}>{(v.thinkingLevels).map((level) => (<div key={level.id}
className={cx("thinking-map-row")}><span >{text(level.labelKey)}
</span>
<select value={v.thinkingLevelMode(selectedModelDraft, level.id)}
onChange={event => { v.handleThinkingLevelModeChange(selectedModelDraft, level.id, (event as unknown as Event)); }}><option value="inherit">{text("automatic")}
</option>
<option value="disabled">{text("disableOption")}
</option>
<option value="mapped">{text("mapThinkingLevel")}
</option>
</select>
<input disabled={v.thinkingLevelMode(selectedModelDraft, level.id) !== 'mapped'}
value={v.thinkingLevelValue(selectedModelDraft, level.id)}
type="text"
placeholder={text("thinkingLevelExample")}
onInput={event => { v.handleThinkingLevelValueInput(selectedModelDraft, level.id, (event as unknown as Event)); }} />
</div>))}
</div>
</details>) : (null)}
</details>
<details className={cx("model-price-section")}><summary >{text("optionalPricing")}
</summary>
<div className={cx("model-price-title")}><strong >{text("textTokenPricing")}
</strong>
<span >{text("textTokenPricingHint")}
</span>
</div>
<div className={cx("model-price-grid")}><label className={cx("field-line")}>{text("tokenInput")}
<input type="number"
min="0"
step="0.0001"
placeholder={text("unset")}
value={typeof selectedModelDraft.cost.input==='boolean'?String(selectedModelDraft.cost.input):selectedModelDraft.cost.input ?? ''}
onChange={event => {const currentValue=selectedModelDraft.cost.input;selectedModelDraft.cost.input=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value === '' ? '' : Number(event.currentTarget.value))) as typeof currentValue;}} />
</label>
<label className={cx("field-line")}>{text("tokenOutput")}
<input type="number"
min="0"
step="0.0001"
placeholder={text("unset")}
value={typeof selectedModelDraft.cost.output==='boolean'?String(selectedModelDraft.cost.output):selectedModelDraft.cost.output ?? ''}
onChange={event => {const currentValue=selectedModelDraft.cost.output;selectedModelDraft.cost.output=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value === '' ? '' : Number(event.currentTarget.value))) as typeof currentValue;}} />
</label>
<label className={cx("field-line")}>{text("tokenCacheRead")}
<input type="number"
min="0"
step="0.0001"
placeholder={text("unset")}
value={typeof selectedModelDraft.cost.cacheRead==='boolean'?String(selectedModelDraft.cost.cacheRead):selectedModelDraft.cost.cacheRead ?? ''}
onChange={event => {const currentValue=selectedModelDraft.cost.cacheRead;selectedModelDraft.cost.cacheRead=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value === '' ? '' : Number(event.currentTarget.value))) as typeof currentValue;}} />
</label>
<label className={cx("field-line")}>{text("tokenCacheWrite")}
<input type="number"
min="0"
step="0.0001"
placeholder={text("unset")}
value={typeof selectedModelDraft.cost.cacheWrite==='boolean'?String(selectedModelDraft.cost.cacheWrite):selectedModelDraft.cost.cacheWrite ?? ''}
onChange={event => {const currentValue=selectedModelDraft.cost.cacheWrite;selectedModelDraft.cost.cacheWrite=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value === '' ? '' : Number(event.currentTarget.value))) as typeof currentValue;}} />
</label>
</div>
</details>
</>}
</fieldset></article>
</section>) : ((activeCapabilityKind && v.activeCapabilityGroup) ? (<section className={cx("capability-model-manager")}><div className={cx("manager-title")}><span className={cx("manager-heading")}><strong >{text(capabilityWords[activeCapabilityKind][0])}
</strong>
<em >{text(capabilityWords[activeCapabilityKind][1])}
</em>
</span>
<span className={cx("manager-title-actions")}>{(v.isExecutableCapabilityKind(activeCapabilityKind)) ? (<label className={cx("capability-tool-toggle")}><input checked={v.isCapabilityToolEnabled(activeCapabilityKind)}
type="checkbox"
onChange={event => { v.handleCapabilityToolEnabledChange(activeCapabilityKind, (event as unknown as Event)); }} />
<span >{text("enableBuiltInTool")}
</span>
</label>) : (null)}
<button type="button"
onClick={() => { v.addCapabilityModel(activeCapabilityKind); }}
className={cx("manager-secondary")}>{text("addModel")}
</button>
</span>
</div>
{(v.activeCapabilityGroup.models.length === 0) ? (<section className={cx("manager-empty detail")}>{text("noModelsForCapability", { kind: text(capabilityWords[activeCapabilityKind][0]) })}
</section>) : ((selectedCapabilityModel && selectedCapabilityModelIndex !== null) ? (<section className={cx("capability-model-list")}><article className={cx("capability-model-card")}><div className={cx("model-card-head")}><span ><strong >{v.capabilityModelTitle(selectedCapabilityModel)}
</strong>
<em >{selectedCapabilityModel.provider || 'custom'}
{" / "}
{selectedCapabilityModel.id || text("modelIdMissing")}
</em>
</span>
<button type="button"
onClick={() => { v.removeCapabilityModel(activeCapabilityKind, selectedCapabilityModelIndex); }}>{text("remove")}
</button>
</div>
<div className={cx("model-card-grid capability-model-grid")}>{!selectedCapabilityModel.provider.startsWith('account_') && <label className="field-line">{text('modelType')}{typeSelector(activeCapabilityKind)}</label>}<label className={cx("field-line")}>{text("provider")}
<select value={selectedCapabilityModel.provider}
onChange={event => { v.handleCapabilityProviderChange(activeCapabilityKind, selectedCapabilityModel, (event as unknown as Event)); }}><option value="">{text("custom")}
</option>
{(v.capabilityProviderOptions).map((provider) => (<option key={provider.name}
value={String(provider.name)}>{provider.displayName || provider.name}
</option>))}
</select>
</label>
<div onFocus={() => { v.showCapabilityModelPicker(activeCapabilityKind, selectedCapabilityModelIndex); }}
onBlur={event => { v.hideCapabilityModelPickerSoon(activeCapabilityKind, selectedCapabilityModelIndex, (event as unknown as FocusEvent)); }}
className={cx("field-line capability-model-id-field")}>{text("modelId")}
<span className={cx("capability-model-id-row")}><input type="text"
placeholder={text("capabilityModelExample")}
value={typeof selectedCapabilityModel.id==='boolean'?String(selectedCapabilityModel.id):selectedCapabilityModel.id ?? ''}
onChange={event => {const currentValue=selectedCapabilityModel.id;selectedCapabilityModel.id=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;(() => { v.resetCapabilityModelDetails(selectedCapabilityModel); })();}} />
<button type="button"
disabled={v.capabilityFetchingKey === v.capabilityFetchKey(activeCapabilityKind, selectedCapabilityModelIndex)}
onClick={() => { void v.fetchCapabilityModels(activeCapabilityKind, selectedCapabilityModel, selectedCapabilityModelIndex); }}>{v.capabilityFetchingKey === v.capabilityFetchKey(activeCapabilityKind, selectedCapabilityModelIndex) ? text("fetchingModels") : text("fetch")}
</button>
</span>
{(v.activeCapabilityPickerKey === v.capabilityFetchKey(activeCapabilityKind, selectedCapabilityModelIndex)) ? (<div role="radiogroup"
className={cx("capability-model-picker")}><input type="search"
placeholder={text("searchModelCatalog")}
aria-label={text("searchFeatureCatalog")}
value={typeof v.capabilityModelSearch==='boolean'?String(v.capabilityModelSearch):v.capabilityModelSearch ?? ''}
onChange={event => {const currentValue=v.capabilityModelSearch;v.capabilityModelSearch=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}} />
{(v.capabilityFetchedModels(activeCapabilityKind, selectedCapabilityModelIndex).length === 0) ? (<span className={cx("settings-note")}>{text("noMatchingCatalogModel")}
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
<label className={cx("field-line")}>{text("displayName")}
<input type="text"
placeholder={text("displayNameDefaultsToId")}
value={typeof selectedCapabilityModel.name==='boolean'?String(selectedCapabilityModel.name):selectedCapabilityModel.name ?? ''}
onChange={event => {const currentValue=selectedCapabilityModel.name;selectedCapabilityModel.name=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}} />
</label>
{(activeCapabilityKind === 'embedding') ? (<label className={cx("field-line")}>{text("embeddingDimensions")}
<input type="number"
min="1"
step="1"
placeholder={text("optional")}
value={typeof selectedCapabilityModel.dimensions==='boolean'?String(selectedCapabilityModel.dimensions):selectedCapabilityModel.dimensions ?? ''}
onChange={event => {const currentValue=selectedCapabilityModel.dimensions;selectedCapabilityModel.dimensions=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value === '' ? '' : Number(event.currentTarget.value))) as typeof currentValue;}} />
</label>) : (null)}
</div>
<p className={cx("model-effective-connection")}>{text("useAction")}
{v.capabilityProvider(selectedCapabilityModel)?.displayName || selectedCapabilityModel.provider || text("standaloneConnection")}
{" · "}
{v.capabilityProtocolTitle(v.capabilityConnection(selectedCapabilityModel, activeCapabilityKind).api, activeCapabilityKind)}
{" · "}
{v.capabilityConnection(selectedCapabilityModel, activeCapabilityKind).addressInherited ? text("inheritProviderUrl") : text("customModelUrl")}
{(selectedCapabilityModel.provider && (selectedCapabilityModel.protocolMode !== 'auto' || selectedCapabilityModel.baseUrl || selectedCapabilityModel.apiKey || selectedCapabilityModel.credentialConfigured)) ? (<button type="button"
onClick={() => { v.resetCapabilityConnection(selectedCapabilityModel, activeCapabilityKind); }}>{text("resetToInherited")}
</button>) : (null)}
</p>
<p className={cx("settings-note")}>{text("modelGenerationNotTested")}
</p>
{(v.capabilityCatalogStatus[v.capabilityFetchKey(activeCapabilityKind, selectedCapabilityModelIndex)]) ? (<p className={cx("settings-note")}>{v.catalogStatusLabel(v.capabilityCatalogStatus[v.capabilityFetchKey(activeCapabilityKind, selectedCapabilityModelIndex)])}
</p>) : (null)}
{(v.capabilityCatalogStatus[v.capabilityFetchKey(activeCapabilityKind, selectedCapabilityModelIndex)]?.warning) ? (<p className={cx("model-catalog-warning")}>{v.capabilityCatalogStatus[v.capabilityFetchKey(activeCapabilityKind, selectedCapabilityModelIndex)].warning}
</p>) : (null)}
{(selectedCapabilityModel.api === 'openai-responses-images') ? (<p className={cx("settings-note")}>{text("imageToolModelHint")}
</p>) : (null)}
<section className={cx("model-connection-panel")}><h3 className={cx("model-form-heading")}>{text("connectionAndProtocol")}
</h3>
<div className={cx("model-card-grid capability-model-grid")}><label className={cx("field-line")}>{text("protocol")}
<select value={selectedCapabilityModel.protocolMode === 'auto' ? '' : selectedCapabilityModel.api}
aria-label={text("protocol")}
onChange={event => { v.changeCapabilityProtocol(activeCapabilityKind, selectedCapabilityModel, (event as unknown as Event)); }}><option value="">{text("automaticValue", { value: v.capabilityProtocolTitle(v.capabilityProtocolRecommendation(activeCapabilityKind, selectedCapabilityModel), activeCapabilityKind) })}
</option>
<optgroup label={text("providerRecommended")}><option value={String(v.capabilityProtocolRecommendation(activeCapabilityKind, selectedCapabilityModel))}>{v.capabilityProtocolTitle(v.capabilityProtocolRecommendation(activeCapabilityKind, selectedCapabilityModel), activeCapabilityKind)}
{text("fixedSelection")}
</option>
</optgroup>
<optgroup label={text("otherSupportedProtocols")}>{(v.capabilityVisibleProtocolOptions(activeCapabilityKind, selectedCapabilityModel)).map((api) => (<option key={api.id}
value={String(api.id)}>{api.label}
</option>))}
</optgroup>
</select>
</label>
<label className={cx("field-line wide-field")}>{text("apiUrl")}
<input type="text"
placeholder={text("leaveBlankToInheritProviderUrl")}
value={typeof selectedCapabilityModel.baseUrl==='boolean'?String(selectedCapabilityModel.baseUrl):selectedCapabilityModel.baseUrl ?? ''}
onChange={event => {const currentValue=selectedCapabilityModel.baseUrl;selectedCapabilityModel.baseUrl=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}} />
</label>
<div className={cx("field-line")}>{" API Key "}
<input type="password"
aria-label="API Key"
placeholder={text(selectedCapabilityModel.credentialConfigured && !selectedCapabilityModel.clearApiKey ? "keepSavedModelKey" : "inheritProviderKeyHint")}
value={typeof selectedCapabilityModel.apiKey==='boolean'?String(selectedCapabilityModel.apiKey):selectedCapabilityModel.apiKey ?? ''}
onChange={event => { selectedCapabilityModel.apiKey = event.currentTarget.value; selectedCapabilityModel.clearApiKey = false; }} />
</div>
<label className={cx("field-line")}>{text("timeoutSeconds")}
<input type="number"
min="1"
step="1"
placeholder={text("inheritSystemTimeoutHint")}
value={typeof v.capabilityTimeoutSeconds==='boolean'?String(v.capabilityTimeoutSeconds):v.capabilityTimeoutSeconds ?? ''}
onChange={event => {const currentValue=v.capabilityTimeoutSeconds;v.capabilityTimeoutSeconds=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value === '' ? '' : Number(event.currentTarget.value))) as typeof currentValue;}} />
</label>
</div>
<p className={cx("settings-note")}>{text("capabilityConnectionHint")}
</p>
</section>
<div className={cx("model-card-options")}><label ><input checked={v.activeCapabilityGroup.defaultModel === v.capabilityModelKey(selectedCapabilityModel)}
name="capability-default-model"
type="radio"
onChange={() => { v.setCapabilityDefaultModel(activeCapabilityKind, v.capabilityModelKey(selectedCapabilityModel)); }} />
{text("defaultValue")}
</label>
</div>
<CapabilityParameterSettings model={selectedCapabilityModel}
kind={activeCapabilityKind}
onDefaultsChange={event => { selectedCapabilityModel.defaults = event; }} />
{(activeCapabilityKind === 'embedding') ? (<p className={cx("settings-note")}>{text("embeddingDimensionsHint")}
</p>) : (null)}
</article>
</section>) : (null))}
</section>) : (null))))}
</section>
</div>);
});
