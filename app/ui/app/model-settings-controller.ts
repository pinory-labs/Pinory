import { currentInterfaceText, type InterfaceNotice } from "./interface-messages.ts";
import { currentInterfaceLanguage } from "./interface-language.ts";
import type { ExecutableCapabilityKind } from './workspace-types.ts';
import { WorkspaceLifecycle } from './workspace-lifecycle.ts';
import type { SettingsPageKey } from './types.ts';
import { observable, computed, runInAction } from 'mobx';
import type { CapabilityModelConfig, Model, ModelAuthOperation, ModelCapabilityGroups, ModelCapabilityKind, ModelConfigModel, ModelConfigProvider, ModelProviderAuth, ModelsConfigResponse, ThinkingLevelId, ThinkingLevelMap } from "./types.ts";
import type { ModelManagerTab, CapabilityQuickItem, ChatProviderTreeItem } from './workspace-types.ts';
import { resolveCapability, type ChatModelMetadata } from '../../shared/chat-model-capabilities.ts';
import type { MediaModelCapabilities } from "../../shared/media-capabilities.ts";
import { capabilityApiOptions, capabilityWords, capabilityManagerTabs, defaultCapabilityInput, defaultCapabilityOutput } from "./model-capabilities.ts";
import { providerProfiles, providerProfile, recommendedCapabilityApi } from "../../shared/provider-profiles.ts";
import { resolveModelConnection } from '../../shared/model-connections.ts';
import { chatProtocolDefaults } from "../../shared/chat-protocol-defaults.ts";
import { thinkingLevels } from "./constants.ts";
import { catalogModelIds, modelConfigFingerprint, nextProviderId } from "./model-manager-state.ts";
export const executableCapabilityKinds: ExecutableCapabilityKind[] = ['imageGeneration', 'videoGeneration', 'textToSpeech', 'speechToText'];
export const defaultDisabledCapabilityTools: ExecutableCapabilityKind[] = [...executableCapabilityKinds];
type ModelEntry =
    | { kind: 'chat'; model: ModelConfigModel }
    | { kind: ModelCapabilityKind; model: CapabilityModelConfig };

export function createModelSettingsController(options: {
    lifecycle: WorkspaceLifecycle;
    workspace: {
        activeProjectId: string;
        activeSettingsPage: SettingsPageKey | null;
        notice: string;
    };
    canEditGlobalModels: () => boolean;
    canLeaveSettingsPage: () => Promise<boolean>;
    loadModels: () => Promise<unknown>;
    loadRuntimeState: () => Promise<unknown>;
    loadConfigSummary: () => Promise<unknown>;
    wait: (ms: number) => Promise<void>;
}) {
    const { lifecycle, workspace, canEditGlobalModels, canLeaveSettingsPage, loadModels, loadRuntimeState, loadConfigSummary, wait } = options;
    const fetch = lifecycle.fetch;
    // Refresh the read-only catalog as one snapshot. Only selected models become observable drafts.
    const catalog = observable.box<{
        connectionKey: string;
        ids: string[];
        metadata: Record<string, ChatModelMetadata>;
    } | null>(null, { deep: false });
    const modelSettings = observable({
        models: ([]) as Model[],
        modelsConfig: (null) as ModelsConfigResponse | null,
        modelConfigScope: ("project") as "global" | "project",
        isLoadingModelScope: false,
        providerNameOriginal: ("newapi") as string,
        providerNameDraft: ("newapi") as string,
        providerDisplayNameDraft: ("New API") as string,
        providerBaseUrl: ("http://127.0.0.1:3000/v1") as string,
        providerApiKey: ("") as string,
        providerApiType: ("openai-completions") as string,
        providerProfileDraft: ("custom") as string,
        providerAuthHeader: (false) as boolean,
        providerDeveloperRoleMode: ("inherit") as ModelConfigModel["developerRoleMode"],
        modelDrafts: [] as ModelConfigModel[],
        selectedModelIndex: null as number | null,
        activeModelManagerTab: ("chat") as ModelManagerTab,
        showModelDefaults: (false) as boolean,
        modelManagerFilter: ('all') as 'all' | ModelManagerTab,
        defaultChatModelDraft: ('') as string,
        capabilityModelDrafts: (createEmptyCapabilityGroups()) as ModelCapabilityGroups,
        selectedCapabilityModelIndex: (null) as number | null,
        disabledCapabilityTools: ([...defaultDisabledCapabilityTools]) as ModelCapabilityKind[],
        selectedProviderName: ("") as string,
        providerCatalogError: '',
        providerCatalogStatus: (null) as {
            catalogSource: 'live' | 'builtin' | 'cache';
            fetchedAt: string;
            warning?: string;
        } | null,
        providerModelSearch: ('') as string,
        capabilityCatalogStatus: ({}) as Record<string, {
            catalogSource: 'live' | 'builtin' | 'cache';
            fetchedAt: string;
            warning?: string;
        }>,
        capabilityModelSearch: ('') as string,
        modelTestKind: ('generation') as 'generation' | 'tools',
        modelAvailability: ({}) as Record<string, {
            ok: boolean;
            message: string;
            checkedAt: string;
            testKind: string;
        }>,
        hasFetchedProviderModels: (false) as boolean,
        movedModelType: false,
        isFetchingProviderModels: (false) as boolean,
        capabilityFetchedModelIds: ({}) as Record<string, string[]>,
        capabilityFetchedCatalogs: ({}) as Record<string, {
            api: string;
            baseUrl: string;
            apiKey: string;
            modelCapabilities: Record<string, MediaModelCapabilities>;
        }>,
        capabilityFetchingKey: ("") as string,
        activeCapabilityPickerKey: ("") as string,
        testingModelKey: ("") as string,
        modelTestResult: (null) as {
            ok: boolean;
            message: string;
            latencyMs?: number;
            status?: number;
        } | null,
        modelSaveStatus: undefined as InterfaceNotice | undefined,
        pendingModelNavigation: (null) as (() => void) | null,
        modelAuthOperation: (null) as ModelAuthOperation | null,
        modelAuthPromptValue: ("") as string,
        modelAuthBusy: (false) as boolean,
        modelAuthError: ("") as string,
        modelAuthHandledEvents: (0),
        modelAuthConfiguredProvider: ("") as string,
        isSavingModelProvider: (false) as boolean,
        isDeletingModelProvider: (false) as boolean,
        providerDraftBaseline: ("") as string,
        capabilityDraftBaseline: ("") as string,
        showApiKey: (false) as boolean,
        capabilityCatalogProjectId: ("") as string,
        capabilitySearch: ("") as string,
        isSavingCapabilityModels: (false) as boolean
    }, {});
    const modelConfigReadOnly = computed(() => modelSettings.modelConfigScope === 'global' && !(modelSettings.modelsConfig?.canEditGlobalModels ?? canEditGlobalModels()));
    const scopeDirty = computed(() => !!modelSettings.modelsConfig?.activeScope && modelSettings.modelsConfig.activeScope !== modelSettings.modelConfigScope);
    let activeConfig: ModelsConfigResponse | null = null;
    let configProjectId = '';
    let modelDefaultsBaseline = '';
    const selectedModelProviderSource = computed(() => modelSettings.modelsConfig?.providers.find(provider => provider.name === modelSettings.selectedProviderName)?.source);
    let modelAuthPopup: Window | null = null;
    let disposed = false;
    let modelAuthPollTimer: number | undefined;
    let pollingOperation: string | undefined;
    let authGeneration = 0;
    function resetAuthView() {
        authGeneration++;
        window.clearTimeout(modelAuthPollTimer);
        modelAuthPopup?.close();
        modelAuthPopup = null;
        pollingOperation = undefined;
        modelSettings.modelAuthOperation = null;
        modelSettings.modelAuthBusy = false;
        modelSettings.modelAuthError = "";
        modelSettings.modelAuthPromptValue = "";
        modelSettings.modelAuthHandledEvents = 0;
    }
    let capabilityPickerTimer: number | undefined;
    lifecycle.cleanup(() => {
        disposed = true;
        window.clearTimeout(capabilityPickerTimer);
        resetAuthView();
    });
    let modelTestRequestSeq = 0;
    let providerCatalogRequestSeq = 0;
    let capabilityCatalogRequestSeq = 0;
    let modelsConfigLoadSeq = 0;
    function requestContext() {
        const project = workspace.activeProjectId, scope = modelSettings.modelConfigScope;
        return () => !disposed && project === workspace.activeProjectId && scope === modelSettings.modelConfigScope;
    }
    function authRequestContext() {
        const generation = authGeneration, current = requestContext();
        return () => generation === authGeneration && current();
    }
    function reportSave(status: InterfaceNotice) {
        modelSettings.modelSaveStatus = status;
        workspace.notice = currentInterfaceText()(status.key, status.args);
    }
    const capabilityLabel = (kind: ModelCapabilityKind) => currentInterfaceText()(capabilityWords[kind][0]);
    const activeCapabilityKind = computed<ModelCapabilityKind | null>(() => modelSettings.showModelDefaults || modelSettings.activeModelManagerTab === "chat" ? null : modelSettings.activeModelManagerTab);
    const activeCapabilityGroup = computed(() => { const kind = activeCapabilityKind.get(); return kind ? modelSettings.capabilityModelDrafts[kind] : null; });
    const activeCapabilityLabel = computed(() => { const kind = activeCapabilityKind.get(); return kind ? capabilityLabel(kind) : ""; });
    const activeCapabilityDescription = computed(() => { const kind = activeCapabilityKind.get(); return kind ? currentInterfaceText()(capabilityWords[kind][1]) : ""; });
    const selectedCapabilityModel = computed(() => {
        const group = activeCapabilityGroup.get();
        const index = modelSettings.selectedCapabilityModelIndex;
        return group && index !== null ? group.models[index] ?? null : null;
    });
    const capabilityProviderOptions = computed<ModelConfigProvider[]>(() => {
        const providers = modelSettings.modelsConfig?.providers ?? [];
        const name = draftProviderId();
        if (!name || !modelSettings.providerBaseUrl.trim()) return providers;
        const active = { ...currentProviderConnection(), name, displayName: modelSettings.providerDisplayNameDraft || name,
            supportsDeveloperRole: modelSettings.providerDeveloperRoleMode !== 'unsupported', models: modelSettings.modelDrafts };
        return modelSettings.selectedProviderName ? providers.map(p => p.name === name ? { ...p, ...active } : p)
            : providers.some(p => p.name === name) ? providers : [...providers, active];
    });
    const providerSupportsChat = computed(() => providerProfiles.find(item => item.id === modelSettings.providerProfileDraft)?.supportsChat !== false);
    lifecycle.react(() => capabilityProviderOptions.get(), () => {
        for (const kind of Object.keys(modelSettings.capabilityModelDrafts) as ModelCapabilityKind[]) {
            for (const model of modelSettings.capabilityModelDrafts[kind].models)
                if (model.protocolMode === "auto") {
                    const next = recommendedCapabilityApi(kind, capabilityProviderOptions.get().find(provider => provider.name === model.provider));
                    if (next !== model.api) {
                        model.api = next;
                        model.catalog = undefined;
                    }
                }
        }
    }, false);
    const selectedModelDraft = computed(() => modelSettings.selectedModelIndex === null ? null : modelSettings.modelDrafts[modelSettings.selectedModelIndex] ?? null);
    const selectedModelEffectiveApi = computed(() => selectedModelDraft.get()?.api || modelSettings.providerApiType);
    const selectedModelInputCounting = computed(() => modelSettings.modelsConfig?.inputCounting?.[`${modelSettings.selectedProviderName}\0${selectedModelDraft.get()?.id ?? ""}`]);
    const selectedModelConnection = computed(() => resolveModelConnection(currentProviderConnection(), selectedModelDraft.get() ?? {}));
    const selectedModelCapabilityState = computed(() => ({
        reasoning: resolveCapability(selectedModelDraft.get()?.reasoningMode, selectedModelDraft.get()?.catalog?.reasoning),
        vision: resolveCapability(selectedModelDraft.get()?.visionMode, selectedModelDraft.get()?.catalog?.vision)
    }));
    function currentProviderConnection() {
        return { name: modelSettings.providerNameDraft, profile: modelSettings.providerProfileDraft, baseUrl: modelSettings.providerBaseUrl, api: modelSettings.providerApiType, apiKey: modelSettings.providerApiKey, authHeader: modelSettings.providerAuthHeader };
    }
    function capabilityConnection(model: CapabilityModelConfig, kind: ModelCapabilityKind) {
        const provider = capabilityProviderOptions.get().find(item => item.name === model.provider);
        return resolveModelConnection(provider, model, kind);
    }
    function capabilityStateLabel(state: boolean | null) { return currentInterfaceText()(state === true ? 'supported' : state === false ? 'unsupported' : 'unknownLabel'); }
    function resetChatConnection(model: ModelConfigModel) { model.api = ''; model.baseUrl = ''; }
    const capabilityCatalogConnections = new WeakMap<CapabilityModelConfig, string>();
    lifecycle.react(() => capabilityManagerTabs.flatMap(tab => modelSettings.capabilityModelDrafts[tab.id].models.map((model, index) => ({
        model, index, kind: tab.id, key: JSON.stringify([capabilityConnection(model, tab.id), model.id])
    }))), entries => {
        for (const { model, kind, index, key } of entries) {
            const previous = capabilityCatalogConnections.get(model);
            capabilityCatalogConnections.set(model, key);
            if (previous !== undefined && previous !== key) {
                model.catalog = undefined;
                const fetchKey = capabilityFetchKey(kind, index);
                delete modelSettings.capabilityCatalogStatus[fetchKey];
                delete modelSettings.capabilityFetchedModelIds[fetchKey];
                if (modelSettings.activeCapabilityPickerKey === fetchKey)
                    modelSettings.activeCapabilityPickerKey = '';
            }
        }
    }, false);
    function resetCapabilityConnection(model: CapabilityModelConfig, kind: ModelCapabilityKind) {
        model.baseUrl = '';
        model.apiKey = '';
        model.clearApiKey = model.credentialConfigured === true;
        model.protocolMode = 'auto';
        model.api = capabilityProtocolRecommendation(kind, model);
        resetCapabilityModelDetails(model);
    }
    const selectedModelUsesOpenAICompat = computed(() => selectedModelEffectiveApi.get() === "openai-completions" || selectedModelEffectiveApi.get() === "openai-responses");
    const selectedModelUsesOpenAICompletions = computed(() => selectedModelEffectiveApi.get() === "openai-completions");
    const selectedModelThinkingSummary = computed(() => {
        const model = selectedModelDraft.get();
        if (!model)
            return "";
        const { thinkingLevelMap } = chatProtocolDefaults({
            profile: modelSettings.providerProfileDraft,
            baseUrl: model.baseUrl || modelSettings.providerBaseUrl,
            api: selectedModelEffectiveApi.get()
        }, model);
        const available = thinkingLevels.filter(level => typeof thinkingLevelMap[level.id] === "string");
        const text = currentInterfaceText();
        const singleEnabledLevel = available.filter(item => item.id !== "off").length === 1;
        return available.map(level => text(singleEnabledLevel && level.id !== "off" ? "thinkingOn" : level.labelKey)).join(" / ") || text("thinkingUnspecified");
    });
    const isChatModelConfigDirty = computed(() => providerDraftFingerprint() !== modelSettings.providerDraftBaseline);
    const isCapabilityModelConfigDirty = computed(() => capabilityDraftFingerprint() !== modelSettings.capabilityDraftBaseline);
    const modelSaveFeedback = computed((): InterfaceNotice | undefined => {
        const dirty = scopeDirty.get() || isChatModelConfigDirty.get() || isCapabilityModelConfigDirty.get();
        if (dirty && !modelSettings.isSavingModelProvider && !modelSettings.isSavingCapabilityModels && !modelSettings.isDeletingModelProvider
            && (!modelSettings.modelSaveStatus || modelSettings.modelSaveStatus.tone === "success")) {
            const selected = selectedFetchedModelCount.get();
            if (selected) return { key: "modelSelectionCount", args: { selected } };
            return { key: "modelsUnsavedHint" };
        }
        return modelSettings.modelSaveStatus;
    });
    const selectedProviderDisplayName = computed(() => modelSettings.providerDisplayNameDraft || modelSettings.providerNameDraft || currentInterfaceText()("newModelProvider"));
    const oauthProfileProviderIds: Record<string, string> = {
        openai: "openai",
        anthropic: "anthropic",
        openrouter: "openrouter",
        xai: "xai"
    };
    const draftOAuthProviderId = computed(() => oauthProfileProviderIds[modelSettings.providerProfileDraft] ?? "");
    const selectedProviderAuth = computed<ModelProviderAuth | null>(() => {
        const saved = modelSettings.selectedProviderName
            ? modelSettings.modelsConfig?.providers.find((provider) => provider.name === modelSettings.selectedProviderName)?.auth
            : undefined;
        if (saved?.oauthSupported)
            return saved;
        if (!draftOAuthProviderId.get())
            return saved ?? null;
        return {
            oauthSupported: true,
            oauthConfigured: modelSettings.modelAuthConfiguredProvider === draftOAuthProviderId.get(),
            oauthName: providerProfiles.find((profile) => profile.id === modelSettings.providerProfileDraft)?.label,
            authType: modelSettings.modelAuthConfiguredProvider === draftOAuthProviderId.get() ? "oauth" as const : null,
            configured: modelSettings.modelAuthConfiguredProvider === draftOAuthProviderId.get()
        };
    });
    const modelAuthProviderId = computed(() => {
        if (selectedProviderAuth.get()?.oauthSupported && modelSettings.selectedProviderName)
            return modelSettings.selectedProviderName;
        return draftOAuthProviderId.get() || modelSettings.selectedProviderName;
    });
    const modelAuthEvents = computed(() => modelSettings.modelAuthOperation?.events ?? []);
    const activeChatProviderKey = computed(() => modelSettings.selectedProviderName || "__draft__");
    const chatProviderTreeItems = computed<ChatProviderTreeItem[]>(() => {
        const providers = modelSettings.modelsConfig?.providers ?? [];
        const items: ChatProviderTreeItem[] = [];
        let hasActiveProvider = false;
        for (const provider of providers) {
            if (provider.name === modelSettings.selectedProviderName) {
                hasActiveProvider = true;
                items.push({
                    key: provider.name,
                    label: selectedProviderDisplayName.get(),
                    provider: null,
                    models: modelSettings.modelDrafts
                });
                continue;
            }
            items.push({
                key: provider.name,
                label: provider.displayName || provider.name,
                provider,
                models: provider.models
            });
        }
        if (!hasActiveProvider) {
            items.push({
                key: "__draft__",
                label: selectedProviderDisplayName.get(),
                provider: null,
                models: modelSettings.modelDrafts
            });
        }
        return items;
    });
    function providerCapabilityNodes(name: string) {
        return capabilityManagerTabs.flatMap(tab => modelSettings.capabilityModelDrafts[tab.id].models.map((model, index) => ({ kind: tab.id, label: capabilityLabel(tab.id), model, index }))
            .filter(node => node.model.provider === (name === '__draft__' ? draftProviderId() : name)));
    }
    function matchesModelFilter(kind: ModelManagerTab) {
        return modelSettings.modelManagerFilter === 'all' || modelSettings.modelManagerFilter === kind;
    }
    const visibleProviderTreeItems = computed(() => {
        const items = chatProviderTreeItems.get();
        const kind = modelSettings.modelManagerFilter;
        if (kind === 'all') return items;
        if (kind === 'chat') return items.filter(item => item.models.length > 0);
        const providers = new Set(modelSettings.capabilityModelDrafts[kind].models.map(model => model.provider));
        return items.filter(item => providers.has(item.key === '__draft__' ? draftProviderId() : item.key));
    });
    const standaloneCapabilityNodes = computed(() => capabilityManagerTabs.filter(tab => matchesModelFilter(tab.id))
        .flatMap(tab => modelSettings.capabilityModelDrafts[tab.id].models.map((model, index) => ({ kind: tab.id, label: capabilityLabel(tab.id), model, index }))
            .filter(node => !capabilityProviderOptions.get().some(provider => provider.name === node.model.provider))));
    const defaultChatModelOptions = computed(() => (modelSettings.modelsConfig?.providers ?? []).filter(provider => !provider.connectionUnavailable).flatMap(provider => provider.models.map(model => ({
        key: provider.name + ':' + model.id, label: (provider.displayName || provider.name) + ' / ' + (model.name || model.id)
    }))));
    function draftProviderId() { return modelSettings.selectedProviderName || modelSettings.providerNameDraft.trim().replace(/\s+/g, '-'); }
    // Ownership follows the draft object. Reloaded, renamed or manually recreated models are never bulk targets.
    const catalogAdditions = new WeakMap<ModelEntry['model'], string>();
    const catalogEntries = computed(() => {
        const entries = new Map<string, ModelEntry>();
        const provider = draftProviderId();
        for (const model of modelSettings.modelDrafts) if (model.id.trim()) entries.set(model.id.trim(), { kind: 'chat', model });
        for (const { id: kind } of capabilityManagerTabs) for (const model of modelSettings.capabilityModelDrafts[kind].models) {
            const id = model.id.trim();
            if (model.provider === provider && id && !entries.has(id)) entries.set(id, { kind, model });
        }
        return entries;
    });
    const pendingCatalogIds = computed(() => {
        const ids = new Set<string>();
        for (const [id, entry] of catalogEntries.get()) if (catalogAdditions.get(entry.model) === id) ids.add(id);
        return ids;
    });
    const selectedFetchedModelCount = computed(() => pendingCatalogIds.get().size);
    const editingModelTypes = computed(() => modelSettings.movedModelType || selectedFetchedModelCount.get() > 0);
    const fetchedProviderModelIds = computed(() => catalogModelIds(catalog.get()?.ids ?? [], pendingCatalogIds.get()));
    const filteredFetchedProviderModels = computed(() => {
        const query = modelSettings.providerModelSearch.trim().toLowerCase();
        const entries = catalogEntries.get(), pending = pendingCatalogIds.get();
        return fetchedProviderModelIds.get().filter(id => id.toLowerCase().includes(query)).map(id => {
            const entry = entries.get(id);
            return { id, kind: entry?.kind, pending: pending.has(id), canChat: entry?.kind === 'chat'
                || !(entry?.model.apiKey || entry?.model.credentialConfigured && !entry?.model.clearApiKey) };
        });
    });
    function editModelType(target: ModelManagerTab) {
        const kind = activeCapabilityKind.get();
        const capability = selectedCapabilityModel.get(), chat = selectedModelDraft.get();
        const source: ModelEntry | undefined = kind && capability ? { kind, model: capability }
            : !kind && chat ? { kind: 'chat', model: chat } : undefined;
        if (!source || source.kind === target) return;
        const provider = source.kind === 'chat' ? draftProviderId() : source.model.provider;
        changeModelDrafts([{ id: source.model.id.trim(), source }], target, provider, index => {
            modelSettings.showModelDefaults = false;
            if (modelSettings.modelManagerFilter !== 'all') modelSettings.modelManagerFilter = target;
            if (target === 'chat') { openChatModelManager(); selectModelDraft(index); }
            else selectCapabilityModel(target, index);
        });
    }
    function changeModelDrafts(changes: { id: string; source?: ModelEntry }[], target: ModelManagerTab | null,
        provider: string, open?: (index: number) => void) {
        if (!changes.length || modelConfigReadOnly.get() || provider.startsWith('account_')
            || provider === draftProviderId() && selectedModelProviderSource.get() === 'account') return;
        if (target === 'chat' && (!provider || provider !== draftProviderId() || !providerSupportsChat.get())) return;
        const connection = provider === draftProviderId() ? currentProviderConnection() : capabilityProviderOptions.get().find(p => p.name === provider);
        const snapshot = catalog.get();
        const metadata = snapshot && snapshot.connectionKey === JSON.stringify(connection) ? snapshot.metadata : undefined;
        const destination = new Map<string, number>();
        if (target === 'chat') modelSettings.modelDrafts.forEach((model, i) => destination.set(model.id.trim(), i));
        else if (target) modelSettings.capabilityModelDrafts[target].models.forEach((model, i) => {
            if (model.provider === provider) destination.set(model.id.trim(), i);
        });
        const removed = new Set<ModelEntry['model']>();
        const changedGroups = new Set<ModelManagerTab>();
        runInAction(() => {
            modelSettings.modelSaveStatus = undefined;
            for (const { id, source } of changes) {
                if (source?.kind === target) continue;
                const capability = source && source.kind !== 'chat' ? source.model : undefined;
                if (target === 'chat' && (capability?.apiKey || capability?.credentialConfigured && !capability.clearApiKey)) continue;
                const pending = !source || catalogAdditions.get(source.model) === id;
                if (source) {
                    if (!pending && !target) continue;
                    removed.add(source.model);
                    changedGroups.add(source.kind);
                    if (!pending) modelSettings.movedModelType = true;
                    if (source.kind === 'chat' && modelSettings.defaultChatModelDraft === `${provider}:${id}`)
                        modelSettings.defaultChatModelDraft = '';
                }
                if (!target) continue;
                const existingIndex = id ? destination.get(id) : undefined;
                if (existingIndex !== undefined) {
                    open?.(existingIndex);
                    modelSettings.modelSaveStatus = { key: 'modelTypeExistingDestination', args: { id } };
                    continue;
                }
                const shared = { id, name: source?.model.name, baseUrl: source?.model.baseUrl };
                if (target === 'chat') {
                    const models = modelSettings.modelDrafts;
                    models.push(createModelDraft({ ...shared, catalog: !shared.baseUrl ? metadata?.[id] : undefined }));
                    if (pending) catalogAdditions.set(models[models.length - 1], id);
                    open?.(models.length - 1);
                } else {
                    const group = modelSettings.capabilityModelDrafts[target];
                    const draft = createCapabilityModelDraft(target, { ...shared, provider, protocolMode: 'auto', api: recommendedCapabilityApi(target, connection),
                        apiKey: capability?.apiKey, authHeader: capability?.authHeader ?? connection?.authHeader });
                    group.models.push(draft);
                    if (pending) catalogAdditions.set(group.models[group.models.length - 1], id);
                    if (!group.defaultModel && id) group.defaultModel = capabilityModelKey(draft);
                    open?.(group.models.length - 1);
                }
            }
            for (const kind of changedGroups) {
                if (kind === 'chat') modelSettings.modelDrafts = modelSettings.modelDrafts.filter(model => !removed.has(model));
                else removeCapabilityDrafts(kind, removed);
            }
        });
    }
    function setFetchedModelSelected(id: string, selected: boolean) {
        const source = catalogEntries.get().get(id);
        if (selected ? !source : pendingCatalogIds.get().has(id))
            changeModelDrafts([{ id, source }], selected ? 'chat' : null, draftProviderId());
    }
    function selectFilteredFetchedModels(selected: boolean) {
        const entries = catalogEntries.get();
        const changes = filteredFetchedProviderModels.get().filter(row => selected ? !row.kind : row.pending)
            .map(({ id }) => ({ id, source: entries.get(id) }));
        changeModelDrafts(changes, selected ? 'chat' : null, draftProviderId());
    }
    function changeCatalogModelType(target: ModelManagerTab, modelId?: string) {
        const entries = catalogEntries.get();
        const ids = modelId === undefined ? filteredFetchedProviderModels.get().filter(row => row.pending).map(row => row.id) : [modelId];
        changeModelDrafts(ids.map(id => ({ id, source: entries.get(id) })), target, draftProviderId());
    }
    function catalogStatusLabel(status?: {
        catalogSource: string;
        fetchedAt: string;
    }) {
        if (!status)
            return '';
        const text = currentInterfaceText();
        return text(status.catalogSource === 'live' ? 'catalogLive' : status.catalogSource === 'builtin' ? 'catalogBuiltin' : 'catalogCached')
            + ' · ' + new Date(status.fetchedAt).toLocaleString(currentInterfaceLanguage());
    }
    function modelTestFingerprint(model: ModelConfigModel) {
        return JSON.stringify([currentProviderConnection(), model.id, model.api, model.baseUrl, model.strictTools, model.developerRoleMode, model.maxTokensField, model.sessionAffinityFormat, modelSettings.modelTestKind]);
    }
    const selectedModelAvailability = computed(() => { const model = selectedModelDraft.get(); return model ? modelSettings.modelAvailability[modelTestFingerprint(model)] : undefined; });
    lifecycle.react(() => { const model = selectedModelDraft.get(); return model ? modelTestFingerprint(model) : ''; }, () => { modelSettings.modelTestResult = null; }, false);
    function updateAutomaticModelCapabilities(model: ModelConfigModel) {
        model.reasoning = resolveCapability(model.reasoningMode, model.catalog?.reasoning) === true;
        const next = resolveCapability(model.visionMode, model.catalog?.vision) === true ? ['text', 'image'] : ['text'];
        if (model.input.join(',') !== next.join(','))
            model.input = next;
    }
    const chatCatalogConnections = new WeakMap<ModelConfigModel, string>();
    const chatMetadataByConnection = new Map<string, ChatModelMetadata>();
    lifecycle.react(() => modelSettings.modelDrafts.map(model => ({ model, key: JSON.stringify([resolveModelConnection(currentProviderConnection(), model), model.id]) })), entries => {
        for (const { model, key } of entries) {
            const previous = chatCatalogConnections.get(model);
            chatCatalogConnections.set(model, key);
            if (previous !== undefined && previous !== key) {
                if (model.catalog)
                    chatMetadataByConnection.set(previous, JSON.parse(JSON.stringify(model.catalog)));
                const snapshot = catalog.get();
                const metadata = chatMetadataByConnection.get(key) ?? (!model.api && !model.baseUrl && snapshot?.connectionKey === JSON.stringify(currentProviderConnection())
                    ? snapshot.metadata[model.id] : undefined);
                model.catalog = metadata ? structuredClone(metadata) : undefined;
                updateAutomaticModelCapabilities(model);
            }
        }
    }, false);
    lifecycle.react(() => modelSettings.modelDrafts.map(model => [model.id, model.api, model.baseUrl, model.reasoningMode, model.visionMode, model.catalog]), () => {
        for (const model of modelSettings.modelDrafts)
            updateAutomaticModelCapabilities(model);
    }, false);
    function openModelDefaults() { modelSettings.showModelDefaults = true; modelSettings.modelSaveStatus = undefined; }
    function selectProviderCapability(kind: ModelCapabilityKind, index: number) {
        selectCapabilityModel(kind, index);
    }
    const capabilityQuickItems = computed<CapabilityQuickItem[]>(() => executableCapabilityKinds.map((kind) => {
        const group = modelSettings.capabilityModelDrafts[kind];
        const modelOptions = group.models
            .filter((model) => model.id.trim())
            .map((model) => ({
            key: capabilityModelKey(model),
            label: capabilityModelTitle(model)
        }));
        const defaultModel = group.defaultModel && modelOptions.some((model) => model.key === group.defaultModel)
            ? group.defaultModel
            : modelOptions[0]?.key ?? "";
        const defaultLabel = modelOptions.find((model) => model.key === defaultModel)?.label ?? "";
        const enabled = isCapabilityToolEnabled(kind);
        const configured = modelOptions.length > 0;
        return {
            kind,
            label: capabilityLabel(kind),
            enabled,
            configured,
            defaultModel,
            statusLabel: !configured ? currentInterfaceText()("noModelConfigured") : enabled ? defaultLabel : currentInterfaceText()("modelToolOff"),
            modelOptions
        };
    }));
    function createModelDraft(model: Partial<ModelConfigModel> = {}): ModelConfigModel {
        return {
            id: model.id ?? "",
            name: model.name ?? "",
            api: model.api ?? "",
            baseUrl: model.baseUrl ?? "",
            reasoning: model.reasoning ?? false,
            reasoningMode: model.reasoningMode ?? (model.reasoning === undefined ? 'auto' : model.reasoning ? 'supported' : 'unsupported'),
            visionMode: model.visionMode ?? (model.input === undefined ? 'auto' : model.input.includes('image') ? 'supported' : 'unsupported'),
            catalog: model.catalog ? JSON.parse(JSON.stringify(model.catalog)) : undefined,
            thinkingCompat: model.thinkingCompat ?? "",
            thinkingLevelMap: { ...(model.thinkingLevelMap ?? {}) },
            developerRoleMode: model.developerRoleMode ?? "inherit",
            maxTokensField: model.maxTokensField ?? "",
            sessionAffinityFormat: model.sessionAffinityFormat ?? "",
            strictTools: model.strictTools ?? false,
            input: model.input && model.input.length > 0 ? [...model.input] : ["text"],
            cost: {
                input: model.cost?.input ?? null,
                output: model.cost?.output ?? null,
                cacheRead: model.cost?.cacheRead ?? null,
                cacheWrite: model.cost?.cacheWrite ?? null
            },
            contextWindow: model.contextWindow ?? null,
            inputTokenLimit: model.inputTokenLimit ?? null,
            maxTokens: model.maxTokens ?? null
        };
    }
    function createEmptyCapabilityGroups(): ModelCapabilityGroups {
        return {
            embedding: createCapabilityGroup(),
            imageGeneration: createCapabilityGroup(),
            videoGeneration: createCapabilityGroup(),
            textToSpeech: createCapabilityGroup(),
            speechToText: createCapabilityGroup()
        };
    }
    function createCapabilityGroup() {
        return {
            defaultModel: "",
            models: []
        };
    }
    function createCapabilityModelDraft(kind: ModelCapabilityKind, model: Partial<CapabilityModelConfig> = {}): CapabilityModelConfig {
        return {
            id: model.id ?? "",
            name: model.name ?? "",
            protocolMode: model.protocolMode ?? "manual",
            provider: model.provider ?? "",
            api: model.api ?? capabilityApiOptions[kind][0]?.id ?? "",
            baseUrl: model.baseUrl ?? "",
            apiKey: model.apiKey ?? "",
            credentialConfigured: model.credentialConfigured,
            clearApiKey: model.clearApiKey,
            authHeader: model.authHeader ?? false,
            input: model.input && model.input.length > 0 ? [...model.input] : defaultCapabilityInput(kind),
            output: model.output && model.output.length > 0 ? [...model.output] : defaultCapabilityOutput(kind),
            dimensions: model.dimensions ?? null,
            timeoutMs: model.timeoutMs ?? null,
            capabilities: model.capabilities ? JSON.parse(JSON.stringify(model.capabilities)) : undefined,
            catalog: model.catalog ? JSON.parse(JSON.stringify(model.catalog)) : undefined,
            transport: model.transport ? JSON.parse(JSON.stringify(model.transport)) : undefined,
            limits: model.limits ? JSON.parse(JSON.stringify(model.limits)) : undefined,
            defaults: model.defaults ? structuredClone(JSON.parse(JSON.stringify(model.defaults))) : undefined
        };
    }
    function syncCapabilityModelDrafts(config: ModelsConfigResponse) {
        modelSettings.defaultChatModelDraft = config.defaultChatModel ? config.defaultChatModel.provider + ':' + config.defaultChatModel.modelId : '';
        modelSettings.disabledCapabilityTools = normalizeDisabledCapabilityTools(config.projectDisabledCapabilityTools ?? []);
        modelSettings.capabilityModelDrafts = {
            embedding: createCapabilityGroupDraft("embedding", config.capabilityModels?.embedding),
            imageGeneration: createCapabilityGroupDraft("imageGeneration", config.capabilityModels?.imageGeneration),
            videoGeneration: createCapabilityGroupDraft("videoGeneration", config.capabilityModels?.videoGeneration),
            textToSpeech: createCapabilityGroupDraft("textToSpeech", config.capabilityModels?.textToSpeech),
            speechToText: createCapabilityGroupDraft("speechToText", config.capabilityModels?.speechToText)
        };
        syncSelectedCapabilityModelIndex();
        modelSettings.capabilityDraftBaseline = capabilityDraftFingerprint();
        modelDefaultsBaseline = defaultsFingerprint();
    }
    function createCapabilityGroupDraft(kind: ModelCapabilityKind, group: ModelsConfigResponse["capabilityModels"][ModelCapabilityKind] | undefined) {
        const models = (group?.models ?? []).map((model) => createCapabilityModelDraft(kind, model));
        const modelKeys = new Set(models.map((model) => capabilityModelKey(model)));
        return {
            defaultModel: group?.defaultModel && modelKeys.has(group.defaultModel) ? group.defaultModel : models[0] ? capabilityModelKey(models[0]) : "",
            models
        };
    }
    function capabilityModelKey(model: Pick<CapabilityModelConfig, "provider" | "id">): string {
        return `${model.provider.trim() || "custom"}/${model.id.trim()}`.replace(/^\/+/, "");
    }
    function capabilityModelTitle(model: CapabilityModelConfig): string {
        return model.name || model.id || currentInterfaceText()("newModel");
    }
    function isExecutableCapabilityKind(kind: ModelCapabilityKind | null): kind is Exclude<ModelCapabilityKind, "embedding"> {
        return kind === "imageGeneration" || kind === "videoGeneration" || kind === "textToSpeech" || kind === "speechToText";
    }
    function normalizeDisabledCapabilityTools(values: string[]): ModelCapabilityKind[] {
        const allowed = new Set<ModelCapabilityKind>(["imageGeneration", "videoGeneration", "textToSpeech", "speechToText"]);
        const result: ModelCapabilityKind[] = [];
        const seen = new Set<string>();
        for (const value of values) {
            if (!allowed.has(value as ModelCapabilityKind) || seen.has(value))
                continue;
            seen.add(value);
            result.push(value as ModelCapabilityKind);
        }
        return result;
    }
    function isCapabilityToolEnabled(kind: ModelCapabilityKind | null): boolean {
        return !isExecutableCapabilityKind(kind) || !modelSettings.disabledCapabilityTools.includes(kind);
    }
    function setCapabilityToolEnabled(kind: ModelCapabilityKind, enabled: boolean) {
        if (!isExecutableCapabilityKind(kind))
            return;
        modelSettings.disabledCapabilityTools = enabled
            ? modelSettings.disabledCapabilityTools.filter((item) => item !== kind)
            : [...modelSettings.disabledCapabilityTools.filter((item) => item !== kind), kind];
    }
    function handleCapabilityToolEnabledChange(kind: ModelCapabilityKind, event: Event) {
        const input = event.target;
        setCapabilityToolEnabled(kind, input instanceof HTMLInputElement ? input.checked : true);
    }
    function openChatModelManager() {
        modelSettings.showModelDefaults = false;
        modelSettings.activeModelManagerTab = "chat";
        modelSettings.selectedCapabilityModelIndex = null;
    }
    function selectChatProviderTreeItem(item: ChatProviderTreeItem) {
        if (item.key === activeChatProviderKey.get()) {
            openChatModelManager();
            selectProviderSettings();
            return;
        }
        requestModelProviderNavigation(() => {
            const provider = modelSettings.modelsConfig?.providers.find(provider => provider.name === item.key);
            if (!provider)
                return;
            selectProviderConfig(provider);
            openChatModelManager();
        });
    }
    function startNewProviderDraft() {
        requestModelProviderNavigation(() => {
            resetProviderDraft();
            openChatModelManager();
        });
    }
    function requestModelProviderNavigation(action: () => void) {
        if (modelSettings.isSavingModelProvider || modelSettings.isDeletingModelProvider || modelSettings.isSavingCapabilityModels)
            return;
        if (isChatModelConfigDirty.get() || editingModelTypes.get() && isCapabilityModelConfigDirty.get()) {
            modelSettings.modelSaveStatus = undefined;
            modelSettings.pendingModelNavigation = action;
            return;
        }
        action();
    }
    function cancelModelProviderNavigation() {
        if (!modelSettings.isSavingModelProvider)
            modelSettings.pendingModelNavigation = null;
    }
    async function confirmModelProviderNavigation(save: boolean) {
        const action = modelSettings.pendingModelNavigation;
        if (!action || modelSettings.isSavingModelProvider)
            return;
        if (save && !await (editingModelTypes.get() ? saveTypedModels() : saveModelProvider()))
            return;
        if (!save && editingModelTypes.get()) resetModelSettingsDrafts();
        modelSettings.pendingModelNavigation = null;
        action();
    }
    function openCapabilityModelManager(kind: ModelCapabilityKind = activeCapabilityKind.get() ?? "imageGeneration") {
        modelSettings.showModelDefaults = false;
        modelSettings.activeModelManagerTab = kind;
        syncSelectedCapabilityModelIndex();
    }
    function selectCapabilityModel(kind: ModelCapabilityKind, index: number) {
        const target = modelSettings.modelsConfig?.providers.find(provider => provider.name === modelSettings.capabilityModelDrafts[kind].models[index]?.provider);
        const select = () => {
            if (target && target.name !== modelSettings.selectedProviderName) {
                const provider = modelSettings.modelsConfig?.providers.find(provider => provider.name === target.name);
                if (!provider)
                    return;
                selectProviderConfig(provider);
            }
            modelSettings.showModelDefaults = false;
            modelSettings.activeModelManagerTab = kind;
            modelSettings.selectedCapabilityModelIndex = index;
        };
        if (target && target.name !== modelSettings.selectedProviderName)
            requestModelProviderNavigation(select);
        else
            select();
    }
    function syncSelectedCapabilityModelIndex() {
        const kind = activeCapabilityKind.get();
        if (!kind) {
            modelSettings.selectedCapabilityModelIndex = null;
            return;
        }
        const models = modelSettings.capabilityModelDrafts[kind]?.models ?? [];
        if (models.length === 0) {
            modelSettings.selectedCapabilityModelIndex = null;
            return;
        }
        const index = modelSettings.selectedCapabilityModelIndex;
        modelSettings.selectedCapabilityModelIndex = index === null || index < 0 || index >= models.length ? 0 : index;
    }
    function addCapabilityModel(kind: ModelCapabilityKind, providerName?: string) {
        const group = modelSettings.capabilityModelDrafts[kind];
        const provider = capabilityProviderOptions.get().find(item => item.name === providerName)
            ?? capabilityProviderOptions.get().find(item => providerProfile(item).capabilities[kind]) ?? capabilityProviderOptions.get()[0];
        const model = createCapabilityModelDraft(kind, provider ? {
            provider: provider.name,
            api: recommendedCapabilityApi(kind, provider),
            protocolMode: "auto",
            baseUrl: "",
            apiKey: "",
            authHeader: provider.authHeader
        } : {});
        model.catalog = provider ? structuredClone(providerProfile(provider).capabilities[kind]?.modelCapabilities) : undefined;
        const models = [...group.models, model];
        modelSettings.capabilityModelDrafts = {
            ...modelSettings.capabilityModelDrafts,
            [kind]: {
                ...group,
                defaultModel: group.defaultModel || (model.id ? capabilityModelKey(model) : ""),
                models
            }
        };
        selectCapabilityModel(kind, models.length - 1);
    }
    function removeCapabilityModel(kind: ModelCapabilityKind, index: number) {
        removeCapabilityDrafts(kind, new Set([modelSettings.capabilityModelDrafts[kind].models[index]]));
        if (activeCapabilityKind.get() === kind) {
            const count = modelSettings.capabilityModelDrafts[kind].models.length;
            modelSettings.selectedCapabilityModelIndex = count ? Math.min(index, count - 1) : null;
        }
    }
    function removeCapabilityDrafts(kind: ModelCapabilityKind, removed: ReadonlySet<ModelEntry['model']>) {
        const group = modelSettings.capabilityModelDrafts[kind];
        const models = group.models.filter(model => !removed.has(model));
        const modelKeys = new Set(models.map((model) => capabilityModelKey(model)));
        const prefix = `${kind}:`;
        modelSettings.capabilityFetchedModelIds = Object.fromEntries(Object.entries(modelSettings.capabilityFetchedModelIds).filter(([key]) => !key.startsWith(prefix)));
        modelSettings.capabilityModelDrafts = {
            ...modelSettings.capabilityModelDrafts,
            [kind]: {
                ...group,
                defaultModel: group.defaultModel && modelKeys.has(group.defaultModel) ? group.defaultModel : models[0] ? capabilityModelKey(models[0]) : "",
                models
            }
        };
    }
    function setCapabilityDefaultModel(kind: ModelCapabilityKind, value: string) {
        const group = modelSettings.capabilityModelDrafts[kind];
        modelSettings.capabilityModelDrafts = {
            ...modelSettings.capabilityModelDrafts,
            [kind]: {
                ...group,
                defaultModel: value
            }
        };
    }
    const capabilityTimeoutSeconds = computed<number | string | null>(() => {
        const model = selectedCapabilityModel.get();
        return model?.timeoutMs ? model.timeoutMs / 1000 : null;
    }, { set: value => {
            const model = selectedCapabilityModel.get();
            if (model)
                model.timeoutMs = value === '' || value === null ? null : Number(value) * 1000;
        } });
    function applyProviderProfile() {
        const profile = providerProfiles.find(item => item.id === modelSettings.providerProfileDraft);
        if (!profile)
            return;
        if (!modelSettings.selectedProviderName)
            modelSettings.providerNameDraft = nextProviderId(profile.id, (modelSettings.modelsConfig?.providers ?? []).map(item => item.name));
        modelSettings.providerDisplayNameDraft = profile.label;
        modelSettings.providerBaseUrl = profile.baseUrl;
        modelSettings.providerApiType = profile.chatApi;
        resetFetchedProviderModels();
    }
    function capabilityProvider(model: CapabilityModelConfig) {
        return capabilityProviderOptions.get().find(item => item.name === model.provider);
    }
    function capabilityProtocolRecommendation(kind: ModelCapabilityKind, model: CapabilityModelConfig) {
        return recommendedCapabilityApi(kind, capabilityProvider(model));
    }
    function capabilityVisibleProtocolOptions(kind: ModelCapabilityKind, model: CapabilityModelConfig) {
        return capabilityApiOptions[kind].filter(item => item.id !== capabilityProtocolRecommendation(kind, model) && (item.id !== "openai-images-text" || model.api === item.id));
    }
    function capabilityProtocolTitle(api: string, kind: ModelCapabilityKind) {
        return capabilityApiOptions[kind].find(item => item.id === api)?.label ?? api;
    }
    function changeCapabilityProtocol(kind: ModelCapabilityKind, model: CapabilityModelConfig, event: Event) {
        model.protocolMode = (event.target as HTMLSelectElement).value ? "manual" : "auto";
        model.api = (event.target as HTMLSelectElement).value || capabilityProtocolRecommendation(kind, model);
        resetCapabilityModelDetails(model);
    }
    function applyCapabilityProvider(kind: ModelCapabilityKind, model: CapabilityModelConfig, providerName: string) {
        if (model.provider !== providerName)
            resetCapabilityModelDetails(model);
        const provider = capabilityProviderOptions.get().find((item) => item.name === providerName);
        model.provider = providerName;
        if (!provider)
            return;
        model.baseUrl = "";
        model.apiKey = "";
        model.credentialConfigured = undefined;
        model.clearApiKey = undefined;
        model.authHeader = provider.authHeader;
        model.api = recommendedCapabilityApi(kind, provider);
        model.protocolMode = "auto";
        resetCapabilityModelDetails(model);
        refreshCapabilityDefaultModel(kind);
    }
    function resetCapabilityModelDetails(model: CapabilityModelConfig) {
        model.capabilities = undefined;
        const provider = capabilityProviderOptions.get().find(item => item.name === model.provider);
        const kind = activeCapabilityKind.get() ?? "imageGeneration";
        const { baseUrl, apiKey } = capabilityConnection(model, kind);
        const catalog = Object.values(modelSettings.capabilityFetchedCatalogs).find(item => item.api === model.api && item.baseUrl === baseUrl && item.apiKey === apiKey && item.modelCapabilities[model.id]);
        model.catalog = catalog ? JSON.parse(JSON.stringify(catalog.modelCapabilities[model.id])) : model.protocolMode === "auto" && provider ? structuredClone(providerProfile(provider).capabilities[kind]?.modelCapabilities) : undefined;
        model.transport = undefined;
        model.limits = undefined;
    }
    function handleCapabilityProviderChange(kind: ModelCapabilityKind, model: CapabilityModelConfig, event: Event) {
        const target = event.target;
        applyCapabilityProvider(kind, model, target instanceof HTMLSelectElement ? target.value : "");
    }
    function capabilityFetchKey(kind: ModelCapabilityKind, index: number): string {
        return `${kind}:${index}`;
    }
    function capabilityFetchedModels(kind: ModelCapabilityKind, index: number): string[] {
        return (modelSettings.capabilityFetchedModelIds[capabilityFetchKey(kind, index)] ?? []).filter(id => id.toLowerCase().includes(modelSettings.capabilityModelSearch.toLowerCase().trim()));
    }
    function showCapabilityModelPicker(kind: ModelCapabilityKind, index: number) {
        if ((modelSettings.capabilityFetchedModelIds[capabilityFetchKey(kind, index)] ?? []).length > 0) {
            modelSettings.activeCapabilityPickerKey = capabilityFetchKey(kind, index);
        }
    }
    function hideCapabilityModelPickerSoon(kind: ModelCapabilityKind, index: number, event: FocusEvent) {
        if (event.relatedTarget instanceof Node && (event.currentTarget as HTMLElement).contains(event.relatedTarget))
            return;
        const key = capabilityFetchKey(kind, index);
        window.clearTimeout(capabilityPickerTimer);
        capabilityPickerTimer = window.setTimeout(() => {
            if (modelSettings.activeCapabilityPickerKey === key)
                modelSettings.activeCapabilityPickerKey = "";
        }, 120);
    }
    function handleCapabilityPickerPointerDown(event: PointerEvent) {
        if (!modelSettings.activeCapabilityPickerKey)
            return;
        const target = event.target;
        if (target instanceof Element && target.closest(".capability-model-id-field"))
            return;
        modelSettings.activeCapabilityPickerKey = "";
    }
    lifecycle.start(() => {
        document.addEventListener("pointerdown", handleCapabilityPickerPointerDown, true);
    });
    lifecycle.cleanup(() => {
        document.removeEventListener("pointerdown", handleCapabilityPickerPointerDown, true);
    });
    async function fetchCapabilityModels(kind: ModelCapabilityKind, model: CapabilityModelConfig, index: number) {
        const key = capabilityFetchKey(kind, index);
        const connection = capabilityConnection(model, kind);
        const baseUrl = connection.baseUrl;
        const apiKey = connection.apiKey;
        const signature = JSON.stringify(connection);
        if (!baseUrl) {
            workspace.notice = currentInterfaceText()("modelNeedProviderUrl");
            return;
        }
        const requestId = ++capabilityCatalogRequestSeq;
        const inContext = requestContext();
        const current = () => inContext() && requestId === capabilityCatalogRequestSeq
            && modelSettings.capabilityModelDrafts[kind].models[index] === model
            && JSON.stringify(capabilityConnection(model, kind)) === signature;
        modelSettings.capabilityFetchingKey = key;
        workspace.notice = currentInterfaceText()("modelCatalogLoading", { kind: capabilityLabel(kind) });
        try {
            const response = await fetch("/api/models-config/fetch", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ baseUrl, apiKey, api: connection.api, kind, modelId: model.id,
                    saved: !apiKey && !!model.id, projectId: workspace.activeProjectId,
                    configScope: modelSettings.modelConfigScope, provider: model.provider })
            });
            if (!response.ok) {
                const data = (await response.json()) as {
                    error?: string;
                };
                throw new Error(data.error ?? `HTTP ${response.status}`);
            }
            const data = (await response.json()) as {
                models?: string[];
                modelCapabilities?: Record<string, MediaModelCapabilities>;
                catalogSource: 'live' | 'builtin' | 'cache';
                fetchedAt: string;
                warning?: string;
            };
            if (!current()) return;
            const { catalogSource, fetchedAt, warning } = data;
            modelSettings.capabilityCatalogStatus[key] = { catalogSource, fetchedAt, warning };
            if (data.modelCapabilities) {
                modelSettings.capabilityFetchedCatalogs[key] = { api: model.api, baseUrl, apiKey, modelCapabilities: data.modelCapabilities };
                if (data.modelCapabilities[model.id])
                    model.catalog = JSON.parse(JSON.stringify(data.modelCapabilities[model.id]));
            }
            modelSettings.capabilityFetchedModelIds = {
                ...modelSettings.capabilityFetchedModelIds,
                [key]: data.models ?? []
            };
            if ((data.models ?? []).length > 0)
                modelSettings.activeCapabilityPickerKey = key;
            workspace.notice = catalogResultLabel(data);
        }
        catch (error) {
            if (current()) workspace.notice = currentInterfaceText()("modelCatalogFailed", { detail: error instanceof Error ? error.message : String(error) });
        }
        finally {
            if (requestId === capabilityCatalogRequestSeq)
                modelSettings.capabilityFetchingKey = "";
        }
    }
    function refreshCapabilityDefaultModel(kind: ModelCapabilityKind) {
        const group = modelSettings.capabilityModelDrafts[kind];
        const modelKeys = new Set(group.models.map((model) => capabilityModelKey(model)));
        if (group.defaultModel && modelKeys.has(group.defaultModel))
            return;
        modelSettings.capabilityModelDrafts = {
            ...modelSettings.capabilityModelDrafts,
            [kind]: {
                ...group,
                defaultModel: group.models[0] ? capabilityModelKey(group.models[0]) : ""
            }
        };
    }
    function resetFetchedProviderModels() {
        providerCatalogRequestSeq++;
        catalog.set(null);
        modelSettings.providerCatalogError = '';
        modelSettings.hasFetchedProviderModels = false;
        modelSettings.isFetchingProviderModels = false;
        modelSettings.providerCatalogStatus = null;
        modelSettings.providerModelSearch = '';
    }
    function buildModelsForSave() {
        return modelSettings.modelDrafts.filter(model => model.id.trim());
    }
    function buildProviderSavePayload() {
        return {
            projectId: workspace.activeProjectId,
            scope: modelSettings.modelConfigScope,
            originalName: modelSettings.providerNameOriginal || undefined,
            name: modelSettings.providerNameDraft,
            displayName: modelSettings.providerDisplayNameDraft,
            baseUrl: modelSettings.providerBaseUrl,
            api: modelSettings.providerApiType,
            profile: modelSettings.providerProfileDraft,
            apiKey: modelSettings.providerApiKey,
            authHeader: modelSettings.providerAuthHeader,
            developerRoleMode: modelSettings.providerDeveloperRoleMode,
            supportsDeveloperRole: modelSettings.providerDeveloperRoleMode !== "unsupported",
            models: buildModelsForSave()
        };
    }
    function buildModelPreferencesPayload() {
        const saved = modelSettings.modelsConfig?.providers.find(item => item.name === modelSettings.selectedProviderName);
        const fields = ['name', 'reasoningMode', 'visionMode', 'inputTokenLimit', 'maxTokens'] as const;
        const models = modelSettings.modelDrafts.flatMap(model => {
            const original = saved?.models.find(item => item.id === model.id);
            if (!original) return [];
            const entries = fields.filter(key => (model[key] || null) !== (original[key] || null)).map(key => [key, model[key]]);
            return entries.length ? [{ id: model.id, ...Object.fromEntries(entries) }] : [];
        });
        return { projectId: workspace.activeProjectId, scope: modelSettings.modelConfigScope, provider: saved?.name, models };
    }
    async function changeModelConfigScope(useGlobal: boolean) {
        const next = useGlobal ? 'global' : 'project';
        if (next === modelSettings.modelConfigScope || modelSettings.isLoadingModelScope || modelSettings.modelAuthBusy
            || modelSettings.isDeletingModelProvider || modelSettings.isSavingModelProvider || modelSettings.isSavingCapabilityModels) return;
        const projectId = workspace.activeProjectId;
        if ((isChatModelConfigDirty.get() || isCapabilityModelConfigDirty.get()) && !await canLeaveSettingsPage()) return;
        if (projectId !== workspace.activeProjectId || disposed) return;
        modelSettings.isLoadingModelScope = true;
        try { await loadModelsConfig(true, next); }
        catch (error) { workspace.notice = String(error); }
        finally { modelSettings.isLoadingModelScope = false; }
    }
    function selectionPayload() {
        const config = modelSettings.modelsConfig;
        const switching = scopeDirty.get();
        const clear = switching && modelSettings.modelConfigScope === 'global' && config?.hasProjectModels;
        if (clear && !window.confirm(currentInterfaceText()('confirmUseGlobalModels'))) return null;
        return { expectedScope: config?.activeScope, switchScope: switching, clearProjectModels: !!clear };
    }
    function acceptSavedConfig(config: ModelsConfigResponse) {
        modelSettings.modelsConfig = config;
        activeConfig = null;
        configProjectId = workspace.activeProjectId;
    }
    function defaultsFingerprint() {
        return modelConfigFingerprint({ defaultChatModel: modelSettings.defaultChatModelDraft, capabilityModels: modelSettings.capabilityModelDrafts });
    }
    function providerDraftFingerprint() {
        const payload = buildProviderSavePayload();
        // Catalog metadata and automatic capabilities are derived, not edits to the provider.
        const models = payload.models.map(({ catalog, reasoning, input, ...model }) => ({
            ...model, reasoning: model.reasoningMode === 'auto' ? undefined : reasoning,
            input: model.visionMode === 'auto' ? undefined : input
        }));
        return modelConfigFingerprint({ ...payload, models, originalName: undefined });
    }
    function capabilityDraftFingerprint() {
        return modelConfigFingerprint({
            defaultChatModel: modelSettings.defaultChatModelDraft,
            capabilityModels: modelSettings.capabilityModelDrafts,
            disabledCapabilityTools: [...modelSettings.disabledCapabilityTools].sort()
        });
    }
    function isThinkingLevelAvailable(map: ThinkingLevelMap, level: ThinkingLevelId) {
        if (level === "xhigh" || level === "max")
            return map[level] !== undefined && map[level] !== null;
        return map[level] !== null;
    }
    function thinkingLevelMode(model: ModelConfigModel, level: ThinkingLevelId) {
        if (!(level in model.thinkingLevelMap))
            return "inherit";
        return model.thinkingLevelMap[level] === null ? "disabled" : "mapped";
    }
    function setThinkingLevelMode(model: ModelConfigModel, level: ThinkingLevelId, mode: string) {
        if (mode === "inherit") {
            const next = { ...model.thinkingLevelMap };
            delete next[level];
            model.thinkingLevelMap = next;
            return;
        }
        model.thinkingLevelMap = {
            ...model.thinkingLevelMap,
            [level]: mode === "disabled" ? null : defaultThinkingLevelValue(level)
        };
    }
    function setThinkingLevelValue(model: ModelConfigModel, level: ThinkingLevelId, value: string) {
        model.thinkingLevelMap = {
            ...model.thinkingLevelMap,
            [level]: value.trim()
        };
    }
    function handleThinkingLevelModeChange(model: ModelConfigModel, level: ThinkingLevelId, event: Event) {
        setThinkingLevelMode(model, level, event.target instanceof HTMLSelectElement ? event.target.value : "inherit");
    }
    function handleThinkingLevelValueInput(model: ModelConfigModel, level: ThinkingLevelId, event: Event) {
        setThinkingLevelValue(model, level, event.target instanceof HTMLInputElement ? event.target.value : "");
    }
    function thinkingLevelValue(model: ModelConfigModel, level: ThinkingLevelId) {
        const value = model.thinkingLevelMap[level];
        return typeof value === "string" ? value : defaultThinkingLevelValue(level);
    }
    function defaultThinkingLevelValue(level: ThinkingLevelId) {
        return level;
    }
    async function loadModelsConfig(includeAuth = true, preview?: 'project' | 'global') {
        if (!preview && configProjectId === workspace.activeProjectId && (modelSettings.isLoadingModelScope || scopeDirty.get())) return;
        const projectId = workspace.activeProjectId;
        const scope = modelSettings.modelConfigScope;
        const requestId = ++modelsConfigLoadSeq;
        const query = new URLSearchParams();
        if (preview) query.set('scope', preview);
        if (projectId)
            query.set("projectId", projectId);
      if (!includeAuth)
          query.set("includeAuth", "0");
        const response = await fetch(`/api/models-config?${query}`);
        if (!response.ok) {
            if (preview) throw new Error((await response.json()).error ?? response.statusText);
            return;
        }
        const data = (await response.json()) as ModelsConfigResponse;
        if (disposed || requestId !== modelsConfigLoadSeq || projectId !== workspace.activeProjectId || scope !== modelSettings.modelConfigScope)
            return;
        const replace = !!preview || configProjectId !== projectId || data.scope !== scope;
        if (preview && data.activeScope !== data.scope) activeConfig ??= modelSettings.modelsConfig;
        else activeConfig = null;
        configProjectId = projectId;
        modelSettings.modelConfigScope = data.scope ?? scope;
        if (replace) {
            modelSettings.modelAuthConfiguredProvider = "";
            modelSettings.modelsConfig = data;
            modelSettings.selectedProviderName = '';
            modelSettings.selectedModelIndex = null;
            modelSettings.showModelDefaults = false;
            modelSettings.activeModelManagerTab = 'chat';
            modelSettings.modelSaveStatus = undefined;
            resetModelSettingsDrafts();
            return;
        }
        const preserveCapabilityDrafts = workspace.activeSettingsPage === 'modelManager' && modelSettings.capabilityDraftBaseline && isCapabilityModelConfigDirty.get();
        modelSettings.modelsConfig = data;
        if (!preserveCapabilityDrafts)
            syncCapabilityModelDrafts(data);
        const provider = data.providers.find((item) => item.name === modelSettings.selectedProviderName) ?? data.providers[0];
        if (provider) {
            if (workspace.activeSettingsPage === "modelManager" && modelSettings.providerDraftBaseline && isChatModelConfigDirty.get())
                return;
            const selectedId = provider.name === modelSettings.selectedProviderName ? selectedModelDraft.get()?.id : undefined;
            selectProviderConfig(provider);
            if (selectedId) {
                const index = modelSettings.modelDrafts.findIndex(model => model.id === selectedId);
                if (index >= 0)
                    modelSettings.selectedModelIndex = index;
            }
            return;
        }
        resetProviderDraft();
    }
    async function pollModelAuthOperation(operationId: string): Promise<void> {
        if (disposed || pollingOperation === operationId || modelSettings.modelAuthOperation?.operationId !== operationId)
            return;
        window.clearTimeout(modelAuthPollTimer);
        pollingOperation = operationId;
        const current = authRequestContext();
        try {
            const response = await fetch(`/api/models-auth/login/${encodeURIComponent(operationId)}`);
            if (!response.ok)
                throw new Error(`HTTP ${response.status}`);
            const operation = (await response.json()) as ModelAuthOperation;
            if (!current() || modelSettings.modelAuthOperation?.operationId !== operationId)
                return;
            const previousEvents = modelSettings.modelAuthHandledEvents;
            modelSettings.modelAuthOperation = operation;
            for (const event of operation.events.slice(previousEvents)) {
                if (event.type === "auth_url") {
                    if (modelAuthPopup && !modelAuthPopup.closed)
                        modelAuthPopup.location.href = event.url;
                    else
                        window.open(event.url, "pinory-pi-oauth");
                }
            }
            modelSettings.modelAuthHandledEvents = operation.events.length;
            if (operation.status === "succeeded") {
                modelSettings.modelAuthBusy = false;
                modelSettings.modelAuthError = "";
                modelSettings.modelAuthConfiguredProvider = operation.providerId;
                workspace.notice = currentInterfaceText()("modelOAuthSignedIn");
                return;
            }
            if (operation.status === "failed") {
                modelSettings.modelAuthBusy = false;
                modelSettings.modelAuthError = operation.error ?? currentInterfaceText()("providerSignInFailed");
                if (modelAuthPopup && !modelAuthPopup.closed)
                    modelAuthPopup.close();
                modelAuthPopup = null;
                return;
            }
            modelAuthPollTimer = window.setTimeout(() => { modelAuthPollTimer = undefined; void pollModelAuthOperation(operationId); }, 700);
        }
        catch (error) {
            if (!current() || modelSettings.modelAuthOperation?.operationId !== operationId)
                return;
            modelSettings.modelAuthBusy = false;
            modelSettings.modelAuthError = error instanceof Error ? error.message : String(error);
            if (modelAuthPopup && !modelAuthPopup.closed)
                modelAuthPopup.close();
            modelAuthPopup = null;
        }
        finally {
            if (pollingOperation === operationId) pollingOperation = undefined;
        }
    }
    async function startModelOAuthLogin() {
        const providerId = modelAuthProviderId.get();
        if (!providerId || scopeDirty.get() || modelConfigReadOnly.get() || !selectedProviderAuth.get()?.oauthSupported || modelSettings.modelAuthBusy)
            return;
        const current = authRequestContext();
        modelSettings.modelAuthBusy = true;
        modelSettings.modelAuthError = "";
        modelSettings.modelAuthPromptValue = "";
        modelSettings.modelAuthHandledEvents = 0;
        modelAuthPopup = window.open("about:blank", "pinory-pi-oauth", "popup,width=640,height=760");
        try {
            const response = await fetch("/api/models-auth/login", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ providerId, projectId: workspace.activeProjectId, expectedScope: modelSettings.modelConfigScope })
            });
            const operation = (await response.json().catch(() => ({}))) as ModelAuthOperation & {
                error?: string;
            };
            if (!response.ok || !operation.operationId)
                throw new Error(operation.error ?? `HTTP ${response.status}`);
            if (!current())
                return;
            modelSettings.modelAuthOperation = operation;
            void pollModelAuthOperation(operation.operationId);
        }
        catch (error) {
            if (!current()) return;
            modelSettings.modelAuthBusy = false;
            modelSettings.modelAuthError = error instanceof Error ? error.message : String(error);
            if (modelAuthPopup && !modelAuthPopup.closed)
                modelAuthPopup.close();
            modelAuthPopup = null;
        }
    }
    async function submitModelAuthPrompt() {
        const operation = modelSettings.modelAuthOperation;
        if (!operation || operation.status !== "waiting_for_prompt" || !modelSettings.modelAuthPromptValue.trim())
            return;
        const current = authRequestContext();
        try {
            const response = await fetch(`/api/models-auth/login/${encodeURIComponent(operation.operationId)}/prompt`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ value: modelSettings.modelAuthPromptValue })
            });
            const data = (await response.json().catch(() => ({}))) as ModelAuthOperation & {
                error?: string;
            };
            if (!response.ok)
                throw new Error(data.error ?? `HTTP ${response.status}`);
            if (!current() || modelSettings.modelAuthOperation?.operationId !== operation.operationId) return;
            modelSettings.modelAuthPromptValue = "";
            modelSettings.modelAuthOperation = data;
            void pollModelAuthOperation(operation.operationId);
        }
        catch (error) {
            if (!current()) return;
            modelSettings.modelAuthError = error instanceof Error ? error.message : String(error);
        }
    }
    async function logoutModelOAuth() {
        const providerId = modelAuthProviderId.get();
        if (!providerId || scopeDirty.get() || modelConfigReadOnly.get() || modelSettings.modelAuthBusy)
            return;
        const current = authRequestContext();
        modelSettings.modelAuthBusy = true;
        modelSettings.modelAuthError = "";
        try {
            const response = await fetch("/api/models-auth/logout", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ providerId, projectId: workspace.activeProjectId, expectedScope: modelSettings.modelConfigScope })
            });
            const data = (await response.json().catch(() => ({}))) as {
                error?: string;
            };
            if (!response.ok)
                throw new Error(data.error ?? `HTTP ${response.status}`);
            if (!current()) return;
            if (modelSettings.modelAuthConfiguredProvider === providerId)
                modelSettings.modelAuthConfiguredProvider = "";
            workspace.notice = currentInterfaceText()("modelOAuthSignedOut");
        }
        catch (error) {
            if (!current()) return;
            modelSettings.modelAuthError = error instanceof Error ? error.message : String(error);
        }
        finally {
            if (current()) modelSettings.modelAuthBusy = false;
        }
    }
    function resetProviderDraft() {
        modelTestRequestSeq += 1;
        modelSettings.testingModelKey = "";
        modelSettings.selectedProviderName = "";
        modelSettings.providerNameOriginal = "";
        modelSettings.providerNameDraft = nextProviderId("custom", (modelSettings.modelsConfig?.providers ?? []).map(item => item.name));
        modelSettings.providerDisplayNameDraft = "";
        modelSettings.providerBaseUrl = "";
        modelSettings.providerApiKey = "";
        modelSettings.providerApiType = "openai-completions";
        modelSettings.providerProfileDraft = "custom";
        modelSettings.providerAuthHeader = false;
        modelSettings.providerDeveloperRoleMode = "inherit";
        modelSettings.modelDrafts = [];
        modelSettings.selectedModelIndex = null;
        resetFetchedProviderModels();
        modelSettings.modelTestResult = null;
        modelSettings.modelSaveStatus = undefined;
        resetAuthView();
        modelSettings.providerDraftBaseline = providerDraftFingerprint();
    }
    function selectProviderConfig(provider: ModelConfigProvider, keepCatalog = false) {
        modelTestRequestSeq += 1;
        modelSettings.testingModelKey = "";
        modelSettings.selectedProviderName = provider.name;
        modelSettings.providerNameOriginal = provider.name;
        modelSettings.providerNameDraft = provider.name;
        modelSettings.providerDisplayNameDraft = provider.displayName;
        modelSettings.providerBaseUrl = provider.baseUrl;
        modelSettings.providerApiKey = "";
        modelSettings.providerApiType = provider.api || "openai-completions";
        modelSettings.providerProfileDraft = providerProfile(provider).id;
        modelSettings.providerAuthHeader = provider.authHeader;
        modelSettings.providerDeveloperRoleMode = provider.developerRoleMode ?? (provider.supportsDeveloperRole ? "inherit" : "unsupported");
        modelSettings.modelDrafts = provider.models.map((model) => createModelDraft(model));
        modelSettings.selectedModelIndex = null;
        if (!keepCatalog || catalog.get()?.connectionKey !== JSON.stringify(currentProviderConnection()))
            resetFetchedProviderModels();
        modelSettings.modelTestResult = null;
        modelSettings.modelSaveStatus = undefined;
        if (modelSettings.modelAuthOperation?.providerId !== provider.name || !modelSettings.modelAuthBusy) resetAuthView();
        modelSettings.providerDraftBaseline = providerDraftFingerprint();
    }
    function resetModelSettingsDrafts() {
        resetAuthView();
        capabilityCatalogRequestSeq++;
        modelSettings.capabilityFetchingKey = "";
        modelSettings.modelAvailability = {};
        modelSettings.capabilityModelSearch = "";
        modelSettings.movedModelType = false;
        const config = modelSettings.modelsConfig;
        const provider = config?.providers.find((item) => item.name === modelSettings.selectedProviderName) ?? config?.providers[0];
        const modelIndex = modelSettings.selectedModelIndex;
        if (provider) {
            selectProviderConfig(provider);
            if (modelIndex !== null && modelIndex < modelSettings.modelDrafts.length)
                modelSettings.selectedModelIndex = modelIndex;
        }
        else {
            resetProviderDraft();
        }
        syncCapabilityModelDrafts(config ?? {
            path: "", scope: modelSettings.modelConfigScope, globalPath: "", systemPath: "", exists: false, providers: [], capabilityModels: createEmptyCapabilityGroups(),
            projectDisabledCapabilityTools: [...defaultDisabledCapabilityTools]
        });
        modelSettings.capabilityFetchedModelIds = {};
        modelSettings.capabilityFetchedCatalogs = {};
        modelSettings.capabilityCatalogStatus = {};
        modelSettings.activeCapabilityPickerKey = "";
    }
    function addManualModel(kind: ModelManagerTab = 'chat') {
        if (kind !== 'chat') {
            if (!modelSettings.selectedProviderName || isChatModelConfigDirty.get() && !editingModelTypes.get()) {
                modelSettings.modelSaveStatus = { key: "modelConnectionSaveFirst" };
                return;
            }
            addCapabilityModel(kind, modelSettings.selectedProviderName);
            return;
        }
        modelSettings.modelDrafts = [...modelSettings.modelDrafts, createModelDraft()];
        modelSettings.selectedModelIndex = modelSettings.modelDrafts.length - 1;
        modelSettings.modelTestResult = null;
    }
    function removeManualModel(index: number) {
        modelSettings.modelDrafts = modelSettings.modelDrafts.filter((_, itemIndex) => itemIndex !== index);
        modelSettings.selectedModelIndex = modelSettings.modelDrafts.length > 0 ? Math.min(index, modelSettings.modelDrafts.length - 1) : null;
        modelSettings.modelTestResult = null;
    }
    function selectModelDraft(index: number) {
        modelTestRequestSeq += 1;
        modelSettings.testingModelKey = "";
        modelSettings.selectedModelIndex = index;
        modelSettings.modelTestResult = null;
    }
    function selectProviderSettings() {
        modelSettings.selectedModelIndex = null;
        modelSettings.modelTestResult = null;
    }
    function catalogResultLabel(data: { models?: string[]; catalogSource: string; fetchedAt: string; warning?: string }) {
        return [currentInterfaceText()("modelCatalogCount", { count: data.models?.length ?? 0 }),
            catalogStatusLabel(data), data.warning].filter(Boolean).join(" · ");
    }
    async function fetchProviderModels() {
        const requestId = ++providerCatalogRequestSeq;
        const inContext = requestContext();
        workspace.notice = currentInterfaceText()("fetchingModels");
        modelSettings.providerCatalogError = '';
        modelSettings.isFetchingProviderModels = true;
        const signature = JSON.stringify(currentProviderConnection());
        const current = () => inContext() && requestId === providerCatalogRequestSeq && JSON.stringify(currentProviderConnection()) === signature;
        try {
            const response = await fetch("/api/models-config/fetch", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ baseUrl: modelSettings.providerBaseUrl, apiKey: modelSettings.providerApiKey, api: modelSettings.providerApiType,
                    saved: !modelSettings.providerApiKey
                        && !!modelSettings.selectedProviderName && modelSettings.providerNameDraft === modelSettings.selectedProviderName,
                    projectId: workspace.activeProjectId, configScope: modelSettings.modelConfigScope, provider: modelSettings.selectedProviderName })
            });
            if (!response.ok) {
                const data = (await response.json()) as {
                    error?: string;
                };
                throw new Error(data.error ?? `HTTP ${response.status}`);
            }
            const data = (await response.json()) as {
                models?: string[];
                chatModelMetadata?: Record<string, ChatModelMetadata>;
                catalogSource: 'live' | 'builtin' | 'cache';
                fetchedAt: string;
                warning?: string;
            };
            if (!current()) return;
            runInAction(() => {
                catalog.set({ connectionKey: signature, ids: data.models ?? [], metadata: data.chatModelMetadata ?? {} });
                const { catalogSource, fetchedAt, warning } = data;
                modelSettings.providerCatalogStatus = { catalogSource, fetchedAt, warning };
                for (const model of modelSettings.modelDrafts)
                    if (!model.api && !model.baseUrl && data.chatModelMetadata?.[model.id]) {
                        model.catalog = structuredClone(data.chatModelMetadata[model.id]);
                        updateAutomaticModelCapabilities(model);
                    }
                modelSettings.hasFetchedProviderModels = true;
                workspace.notice = catalogResultLabel(data);
            });
        }
        catch (error) {
            if (!current()) return;
            modelSettings.providerCatalogError = error instanceof Error ? error.message : String(error);
            workspace.notice = currentInterfaceText()('modelCatalogFailed', { detail: modelSettings.providerCatalogError });
        }
        finally {
            if (requestId === providerCatalogRequestSeq) modelSettings.isFetchingProviderModels = false;
        }
    }
    async function testSelectedModel() {
        const model = selectedModelDraft.get();
        if (!model?.id.trim()) {
            modelSettings.modelTestResult = { ok: false, message: currentInterfaceText()("modelIdMissing") };
            return;
        }
        const key = `${modelSettings.providerNameDraft}:${model.id}`;
        const requestId = ++modelTestRequestSeq;
        const testedModel = model;
        const fingerprint = modelTestFingerprint(model);
        const inContext = requestContext();
        const shouldApplyResult = () => inContext() && requestId === modelTestRequestSeq
            && selectedModelDraft.get() === testedModel
            && modelTestFingerprint(testedModel) === fingerprint
            && `${modelSettings.providerNameDraft}:${selectedModelDraft.get()?.id ?? ""}` === key;
        modelSettings.testingModelKey = key;
        modelSettings.modelTestResult = null;
        workspace.notice = currentInterfaceText()("modelTestingName", { name: model.id });
        try {
            const provider = modelSettings.modelsConfig?.providers.find(item => item.name === modelSettings.selectedProviderName);
            const savedModel = provider?.models.find(item => item.id === model.id);
            const saved = provider && savedModel && (provider.source === 'account' ||
                provider.name === modelSettings.providerNameDraft
                && provider.baseUrl === modelSettings.providerBaseUrl && !modelSettings.providerApiKey
                && provider.api === modelSettings.providerApiType && providerProfile(provider).id === modelSettings.providerProfileDraft
                && provider.authHeader === modelSettings.providerAuthHeader
                && (provider.developerRoleMode ?? (provider.supportsDeveloperRole ? 'inherit' : 'unsupported')) === modelSettings.providerDeveloperRoleMode
                && (['api', 'baseUrl', 'strictTools', 'developerRoleMode', 'maxTokensField', 'sessionAffinityFormat'] as const).every(key => savedModel[key] === model[key]));
            const response = await fetch("/api/models-config/test", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(saved ? {
                    saved: true, projectId: workspace.activeProjectId, configScope: modelSettings.modelConfigScope,
                    provider: provider.name, modelId: model.id, testKind: modelSettings.modelTestKind,
                } : {
                    provider: modelSettings.providerNameDraft,
                    profile: modelSettings.providerProfileDraft,
                    baseUrl: model.baseUrl.trim() || modelSettings.providerBaseUrl,
                    apiKey: modelSettings.providerApiKey,
                    modelId: model.id,
                    api: model.api || modelSettings.providerApiType,
                    authHeader: modelSettings.providerAuthHeader,
                    strictTools: model.strictTools,
                    developerRoleMode: model.developerRoleMode === "inherit" ? modelSettings.providerDeveloperRoleMode : model.developerRoleMode,
                    maxTokensField: model.maxTokensField,
                    sessionAffinityFormat: model.sessionAffinityFormat,
                    testKind: modelSettings.modelTestKind
                })
            });
            if (!response.ok) {
                const data = (await response.json()) as {
                    error?: string;
                };
                throw new Error(data.error ?? `HTTP ${response.status}`);
            }
            const data = (await response.json()) as {
                ok: boolean;
                message: string;
                latencyMs?: number;
                status?: number;
                checkedAt?: string;
                testKind?: string;
            };
            if (!shouldApplyResult())
                return;
            modelSettings.modelTestResult = data;
            modelSettings.modelAvailability[fingerprint] = { ok: data.ok, message: data.message, checkedAt: data.checkedAt ?? new Date().toISOString(), testKind: data.testKind ?? modelSettings.modelTestKind };
            workspace.notice = currentInterfaceText()(data.ok ? "modelTestSuccessDetail" : "modelTestErrorDetail", { detail: data.ok ? model.id : data.message });
        }
        catch (error) {
            if (!shouldApplyResult())
                return;
            const message = error instanceof Error ? error.message : String(error);
            modelSettings.modelTestResult = { ok: false, message };
            workspace.notice = currentInterfaceText()("modelTestErrorDetail", { detail: message });
        }
        finally {
            if (requestId === modelTestRequestSeq && modelSettings.testingModelKey === key)
                modelSettings.testingModelKey = "";
        }
    }
    async function saveModelProvider(): Promise<boolean> {
        if (modelConfigReadOnly.get() && selectedModelProviderSource.get() !== 'account')
            return false;
        if (modelSettings.isSavingModelProvider || modelSettings.isDeletingModelProvider || modelSettings.isSavingCapabilityModels || modelSettings.isLoadingModelScope)
            return false;
        if (!isChatModelConfigDirty.get())
            return true;
        const selection = selectionPayload();
        if (!selection) return false;
        modelSettings.isSavingModelProvider = true;
        const current = requestContext();
        const originalProviderName = modelSettings.selectedProviderName;
        const account = selectedModelProviderSource.get() === 'account';
        const preserveCapabilityDrafts = isCapabilityModelConfigDirty.get();
        reportSave({ key: "savingSettings" });
        try {
            const response = await fetch(account ? "/api/models-config/preferences" : "/api/models-config/provider", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ ...(account ? buildModelPreferencesPayload() : buildProviderSavePayload()), ...selection })
            });
            if (!response.ok) {
                const data = (await response.json()) as {
                    error?: string;
                };
                throw new Error(data.error ?? `HTTP ${response.status}`);
            }
            const data = (await response.json()) as {
                config?: ModelsConfigResponse;
                updateScope?: string;
            };
            if (!current())
                return false;
            if (data.config)
                acceptSavedConfig(data.config);
            const normalizedProviderName = modelSettings.providerNameDraft.trim().replace(/\s+/g, "-");
            const savedProvider = data.config?.providers.find((provider) => provider.name === normalizedProviderName);
            modelSettings.selectedProviderName = savedProvider?.name ?? normalizedProviderName;
            modelSettings.providerNameOriginal = modelSettings.selectedProviderName;
            if (data.config) {
                if (!preserveCapabilityDrafts)
                    syncCapabilityModelDrafts({ ...data.config, projectDisabledCapabilityTools: modelSettings.disabledCapabilityTools });
                else if (originalProviderName && originalProviderName !== modelSettings.selectedProviderName) {
                    for (const group of Object.values(modelSettings.capabilityModelDrafts)) {
                        for (const model of group.models)
                            if (model.provider === originalProviderName)
                                model.provider = modelSettings.selectedProviderName;
                        if (group.defaultModel.startsWith(originalProviderName + '/'))
                            group.defaultModel = modelSettings.selectedProviderName + group.defaultModel.slice(originalProviderName.length);
                    }
                    if (modelSettings.defaultChatModelDraft.startsWith(originalProviderName + ':'))
                        modelSettings.defaultChatModelDraft = modelSettings.selectedProviderName + modelSettings.defaultChatModelDraft.slice(originalProviderName.length);
                }
            }
            if (savedProvider) {
                const selectedModelId = selectedModelDraft.get()?.id.trim();
                selectProviderConfig(savedProvider, true);
                if (selectedModelId) {
                    const savedIndex = modelSettings.modelDrafts.findIndex((model) => model.id === selectedModelId);
                    if (savedIndex >= 0)
                        modelSettings.selectedModelIndex = savedIndex;
                }
            }
            else resetFetchedProviderModels();
            modelSettings.providerDraftBaseline = providerDraftFingerprint();
            try {
                await refreshModelStateAfterSave();
                if (!current())
                    return true;
                reportSave({ key: data.updateScope === "affected" ? "modelProviderSavedAffected" : "modelProviderSavedRunning", tone: "success" });
            }
            catch (reloadError) {
                if (!current())
                    return true;
                const message = reloadError instanceof Error ? reloadError.message : String(reloadError);
                reportSave({ key: "modelSavedRefreshFailed", tone: "error", args: { detail: message } });
            }
            return true;
        }
        catch (error) {
            if (!current())
                return false;
            const message = error instanceof Error ? error.message : String(error);
            reportSave({ key: "saveFailedDetails", tone: "error", args: { detail: message } });
            return false;
        }
        finally {
            modelSettings.isSavingModelProvider = false;
        }
    }
    async function deleteModelProvider() {
        if (scopeDirty.get() || modelConfigReadOnly.get() || selectedModelProviderSource.get() !== modelSettings.modelConfigScope)
            return;
        if (modelSettings.isDeletingModelProvider || modelSettings.isSavingModelProvider || modelSettings.isSavingCapabilityModels ||
            modelSettings.isLoadingModelScope || modelSettings.modelAuthBusy || modelSettings.isFetchingProviderModels || modelSettings.testingModelKey)
            return;
        const provider = modelSettings.modelsConfig?.providers.find((item) => item.name === modelSettings.selectedProviderName);
        if (!provider)
            return;
        const text = currentInterfaceText();
        const name = provider.displayName && provider.displayName !== provider.name ? `${provider.displayName} (${provider.name})` : provider.name;
        const prompt = text("modelProviderDeleteConfirm", { name, count: provider.models.length });
        if (!window.confirm(isChatModelConfigDirty.get() ? `${prompt}\n${text("modelProviderDiscardDraft")}` : prompt))
            return;
        modelSettings.isDeletingModelProvider = true;
        const current = requestContext();
        reportSave({ key: "deletingAndReloading" });
        try {
            const response = await fetch("/api/models-config/provider", {
                method: "DELETE",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ name: provider.name, projectId: workspace.activeProjectId, scope: modelSettings.modelConfigScope })
            });
            const data = (await response.json()) as {
                config?: ModelsConfigResponse;
                error?: string;
            };
            if (!current())
                return;
            if (!response.ok)
                throw new Error(data.error ?? `HTTP ${response.status}`);
            if (!data.config)
                throw new Error(text("modelMissingConfig"));
            modelsConfigLoadSeq += 1;
            acceptSavedConfig(data.config);
            const nextProvider = data.config.providers[0];
            if (nextProvider)
                selectProviderConfig(nextProvider);
            else
                resetProviderDraft();
            try {
                await refreshModelStateAfterSave();
                if (!current())
                    return;
                reportSave({ key: "deletedAndReloaded", tone: "success" });
            }
            catch (reloadError) {
                if (!current())
                    return;
                const message = reloadError instanceof Error ? reloadError.message : String(reloadError);
                reportSave({ key: "deletedRefreshFailed", tone: "error", args: { detail: message } });
            }
        }
        catch (error) {
            if (!current())
                return;
            const message = error instanceof Error ? error.message : String(error);
            reportSave({ key: "deleteFailedDetails", tone: "error", args: { detail: message } });
        }
        finally {
            modelSettings.isDeletingModelProvider = false;
        }
    }
    async function saveTypedModels() {
        const success = await saveModelSettings();
        if (success) modelSettings.movedModelType = false;
        return success;
    }
    async function saveModelSettings(): Promise<boolean> {
        const chatDirty = isChatModelConfigDirty.get();
        const capabilityDirty = isCapabilityModelConfigDirty.get();
        if (chatDirty && capabilityDirty && selectedModelProviderSource.get() !== 'account')
            return await saveCapabilityModels(true) === true;
        if (chatDirty) {
            const current = requestContext();
            if (!await saveModelProvider() || !current()) return false;
        }
        if (capabilityDirty || scopeDirty.get()) return await saveCapabilityModels() === true;
        return true;
    }
    async function saveCapabilityModels(includeProvider = false, restoreDefaults = false) {
        if (modelSettings.isSavingCapabilityModels || modelSettings.isSavingModelProvider || modelSettings.isDeletingModelProvider || modelSettings.isLoadingModelScope) return;
        if (restoreDefaults && (modelSettings.modelsConfig?.scopeMode !== "managed" ||
            !window.confirm(currentInterfaceText()("confirmResetProjectModels")))) return;
        if (!restoreDefaults && !isCapabilityModelConfigDirty.get() && !scopeDirty.get()) return;
        const selectionOnly = restoreDefaults || !includeProvider && modelDefaultsBaseline === defaultsFingerprint();
        if (!selectionOnly && modelConfigReadOnly.get()) return;
        const selection = selectionPayload();
        if (!selection) return false;
        modelSettings.isSavingCapabilityModels = true;
        const current = requestContext();
        reportSave({ key: selectionOnly ? "savingSettings" : "savingToolModels" });
        try {
            const response = await fetch(selectionOnly ? '/api/models-config/selection' : includeProvider ? '/api/models-config/typed-models' : '/api/models-config/capabilities', {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    projectId: workspace.activeProjectId,
                    scope: modelSettings.modelConfigScope,
                    ...selection,
                    ...(restoreDefaults ? { restoreDefaults: true, clearProjectModels: true } :
                        { disabledCapabilityTools: modelSettings.disabledCapabilityTools }),
                    ...(!selectionOnly && {
                    ...(includeProvider ? { providerDraft: buildProviderSavePayload() } : {}),
                    capabilityModels: modelSettings.capabilityModelDrafts,
                    defaultChatModel: modelSettings.defaultChatModelDraft ? {
                        provider: modelSettings.defaultChatModelDraft.slice(0, modelSettings.defaultChatModelDraft.indexOf(':')),
                        modelId: modelSettings.defaultChatModelDraft.slice(modelSettings.defaultChatModelDraft.indexOf(':') + 1)
                    } : null
                    })
                })
            });
            if (includeProvider && (response.status === 404 || response.status === 405))
                throw new Error(currentInterfaceText()('modelTypeRestartHost'));
            if (!response.ok) {
                const data = (await response.json()) as {
                    error?: string;
                };
                throw new Error(data.error ?? `HTTP ${response.status}`);
            }
            const data = (await response.json()) as {
                config?: ModelsConfigResponse;
            };
            if (!current())
                return;
            if (data.config) {
                const selectedId = modelSettings.activeModelManagerTab === 'chat' ? selectedModelDraft.get()?.id : undefined;
                acceptSavedConfig(data.config);
                syncCapabilityModelDrafts(data.config);
                if (restoreDefaults) resetModelSettingsDrafts();
                if (includeProvider) {
                    const saved = data.config.providers.find(provider => provider.name === modelSettings.providerNameDraft.trim().replace(/\s+/g, '-'));
                    if (saved) {
                        selectProviderConfig(saved, true);
                        const index = modelSettings.modelDrafts.findIndex(model => selectedId && model.id === selectedId);
                        if (index >= 0) selectModelDraft(index);
                    }
                }
            }
            reportSave({ key: selectionOnly ? "modelSettingsSaved" : "toolModelsSaved", tone: "success" });
            try { await (includeProvider ? refreshModelStateAfterSave() : loadModels()); }
            catch (error) {
                if (current()) reportSave({ key: "modelSavedRefreshFailed", tone: "error",
                    args: { detail: error instanceof Error ? error.message : String(error) } });
            }
            return true;
        }
        catch (error) {
            if (!current())
                return;
            const message = error instanceof Error ? error.message : String(error);
            reportSave({ key: "saveFailedDetails", tone: "error", args: { detail: message } });
        }
        finally {
            modelSettings.isSavingCapabilityModels = false;
        }
    }
    async function refreshModelStateAfterSave() {
        let lastError: unknown = null;
        for (let attempt = 0; attempt < 3; attempt += 1) {
            try {
                await loadModels();
                await loadRuntimeState();
                await loadConfigSummary();
                return;
            }
            catch (error) {
                lastError = error;
                await wait(400);
            }
        }
        throw lastError instanceof Error ? lastError : new Error(String(lastError));
    }
    function invalidateConfigRequests() {
        modelsConfigLoadSeq++;
        capabilityCatalogRequestSeq++;
        providerCatalogRequestSeq++;
        modelTestRequestSeq++;
        modelSettings.capabilityFetchingKey = "";
        modelSettings.isFetchingProviderModels = false;
        modelSettings.testingModelKey = "";
        if (activeConfig && configProjectId === workspace.activeProjectId) {
            modelSettings.modelsConfig = activeConfig;
            modelSettings.modelConfigScope = activeConfig.scope;
        }
        activeConfig = null;
    }
    return { modelSettings, isChatModelConfigDirty, isCapabilityModelConfigDirty, cancelModelProviderNavigation, isThinkingLevelAvailable, loadModelsConfig, resetModelSettingsDrafts, openCapabilityModelManager, activeCapabilityKind, isExecutableCapabilityKind, setCapabilityToolEnabled, saveCapabilityModels, setCapabilityDefaultModel, visibleProviderTreeItems, modelConfigReadOnly, selectedModelProviderSource, standaloneCapabilityNodes, defaultChatModelOptions, fetchedProviderModelIds, filteredFetchedProviderModels, selectedModelConnection, selectedModelCapabilityState, selectedModelAvailability, activeChatProviderKey, activeCapabilityGroup, activeCapabilityLabel, activeCapabilityDescription, selectedCapabilityModel, providerSupportsChat, capabilityProviderOptions, capabilityQuickItems, modelSaveFeedback, selectedProviderAuth, modelAuthProviderId, modelAuthEvents, selectedModelDraft, selectedModelInputCounting, selectedModelUsesOpenAICompat, selectedModelUsesOpenAICompletions, selectedModelThinkingSummary, selectedFetchedModelCount, editingModelTypes, selectedProviderDisplayName, addManualModel, changeModelConfigScope, providerCapabilityNodes, matchesModelFilter, selectProviderCapability, openModelDefaults, selectFilteredFetchedModels, changeCatalogModelType, editModelType, saveTypedModels, catalogStatusLabel, capabilityConnection, capabilityStateLabel, resetChatConnection, resetCapabilityConnection, capabilityTimeoutSeconds, isCapabilityToolEnabled, handleCapabilityToolEnabledChange, applyProviderProfile, capabilityProtocolRecommendation, capabilityProtocolTitle, changeCapabilityProtocol, capabilityProvider, capabilityVisibleProtocolOptions, capabilityFetchedModels, showCapabilityModelPicker, hideCapabilityModelPickerSoon, openChatModelManager, selectChatProviderTreeItem, startNewProviderDraft, selectCapabilityModel, confirmModelProviderNavigation, startModelOAuthLogin, submitModelAuthPrompt, logoutModelOAuth, fetchProviderModels, saveModelProvider, deleteModelProvider, setFetchedModelSelected, handleThinkingLevelModeChange, handleThinkingLevelValueInput, selectModelDraft, removeManualModel, testSelectedModel, addCapabilityModel, removeCapabilityModel, handleCapabilityProviderChange, resetCapabilityModelDetails, fetchCapabilityModels, capabilityFetchKey, capabilityModelKey, capabilityModelTitle, thinkingLevelMode, thinkingLevelValue, invalidateConfigRequests };
}
