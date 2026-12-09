import { currentInterfaceText, type InterfaceNotice } from "./interface-messages.ts";
import type { ExecutableCapabilityKind } from './workspace-types.ts';
import { WorkspaceLifecycle } from './workspace-lifecycle.ts';
import type { SettingsPageKey } from './types.ts';
import { observable, computed } from 'mobx';
import type { CapabilityModelConfig, Model, ModelAuthOperation, ModelCapabilityGroups, ModelCapabilityKind, ModelConfigModel, ModelConfigProvider, ModelProviderAuth, ModelsConfigResponse, ThinkingLevelId, ThinkingLevelMap } from "./types.ts";
import type { ModelManagerTab, CapabilityQuickItem, ChatProviderTreeItem } from './workspace-types.ts';
import { resolveCapability, type ChatModelMetadata } from '../../shared/chat-model-capabilities.ts';
import type { MediaModelCapabilities } from "../../shared/media-capabilities.ts";
import { capabilityApiOptions, capabilityKindDescriptions, capabilityKindLabels, capabilityManagerTabs, defaultCapabilityInput, defaultCapabilityOutput } from "./model-capabilities.ts";
import { providerProfiles, providerProfile, recommendedCapabilityApi } from "../../shared/provider-profiles.ts";
import { resolveModelConnection } from '../../shared/model-connections.ts';
import { chatProtocolDefaults } from "../../shared/chat-protocol-defaults.ts";
import { thinkingLevels } from "./constants.ts";
import { modelConfigFingerprint, nextProviderId } from "./model-manager-state.ts";
export const executableCapabilityKinds: ExecutableCapabilityKind[] = ['imageGeneration', 'videoGeneration', 'textToSpeech', 'speechToText'];
export const defaultDisabledCapabilityTools: ExecutableCapabilityKind[] = [...executableCapabilityKinds];
export function createModelSettingsController(options: {
    lifecycle: WorkspaceLifecycle;
    workspace: {
        activeProjectId: string;
        activeSettingsPage: SettingsPageKey | null;
        notice: string;
        selectedFetchedModelIds: Record<string, boolean>;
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
    const modelSettings = observable({
        models: ([]) as Model[],
        modelsConfig: (null) as ModelsConfigResponse | null,
        modelConfigScope: ("project") as "global" | "project",
        providerNameOriginal: ("newapi") as string,
        providerNameDraft: ("newapi") as string,
        providerDisplayNameDraft: ("New API") as string,
        providerBaseUrl: ("http://127.0.0.1:3000/v1") as string,
        providerApiKey: ("") as string,
        providerApiType: ("openai-completions") as string,
        providerProfileDraft: ("custom") as string,
        providerAuthHeader: (false) as boolean,
        providerDeveloperRoleMode: ("inherit") as ModelConfigModel["developerRoleMode"],
        modelDrafts: ([createModelDraft()]) as ModelConfigModel[],
        selectedModelIndex: (0) as number | null,
        activeModelManagerTab: ("chat") as ModelManagerTab,
        showModelDefaults: (false) as boolean,
        modelManagerFilter: ('all') as 'all' | ModelManagerTab,
        modelManagerSearch: ('') as string,
        defaultChatModelDraft: ('') as string,
        capabilityModelDrafts: (createEmptyCapabilityGroups()) as ModelCapabilityGroups,
        selectedCapabilityModelIndex: (null) as number | null,
        disabledCapabilityTools: ([...defaultDisabledCapabilityTools]) as ModelCapabilityKind[],
        selectedProviderName: ("") as string,
        fetchedProviderModelIds: ([]) as string[],
        fetchedChatMetadata: ({}) as Record<string, ChatModelMetadata>,
        providerCatalogStatus: (null) as {
            catalogSource: 'live' | 'builtin' | 'cache';
            fetchedAt: string;
            warning?: string;
        } | null,
        providerCatalogConnectionKey: ('') as string,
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
        editingModelTypes: false,
        catalogBatchType: 'chat' as ModelManagerTab,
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
    const modelConfigReadOnly = computed(() => modelSettings.modelConfigScope === "global" && !canEditGlobalModels());
    const selectedModelProviderSource = computed(() => modelSettings.modelsConfig?.providers.find(provider => provider.name === modelSettings.selectedProviderName)?.source);
    let modelAuthPopup: Window | null = null;
    let disposed = false;
    let modelAuthPollTimer: number | undefined;
    let modelAuthPollBusy = false;
    let capabilityPickerTimer: number | undefined;
    lifecycle.cleanup(() => {
        disposed = true;
        window.clearTimeout(modelAuthPollTimer);
        window.clearTimeout(capabilityPickerTimer);
        modelAuthPopup?.close();
        modelAuthPopup = null;
    });
    let modelTestRequestSeq = 0;
    let modelsConfigLoadSeq = 0;
    const activeCapabilityKind = computed<ModelCapabilityKind | null>(() => modelSettings.showModelDefaults || modelSettings.activeModelManagerTab === "chat" ? null : modelSettings.activeModelManagerTab);
    const activeCapabilityGroup = computed(() => { const kind = activeCapabilityKind.get(); return kind ? modelSettings.capabilityModelDrafts[kind] : null; });
    const activeCapabilityLabel = computed(() => { const kind = activeCapabilityKind.get(); return kind ? capabilityKindLabels[kind] : ""; });
    const activeCapabilityDescription = computed(() => { const kind = activeCapabilityKind.get(); return kind ? capabilityKindDescriptions[kind] : ""; });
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
    function capabilityStateLabel(state: boolean | null) { return state === true ? '支持' : state === false ? '不支持' : '未知'; }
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
        const dirty = isChatModelConfigDirty.get() || isCapabilityModelConfigDirty.get();
        if (dirty && !modelSettings.isSavingModelProvider && !modelSettings.isSavingCapabilityModels && !modelSettings.isDeletingModelProvider
            && (!modelSettings.modelSaveStatus || modelSettings.modelSaveStatus.tone === "success")) {
            return { key: "modelsUnsavedHint" };
        }
        return modelSettings.modelSaveStatus;
    });
    const selectedProviderDisplayName = computed(() => modelSettings.providerDisplayNameDraft || modelSettings.providerNameDraft || "新供应商");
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
        return capabilityManagerTabs.flatMap(tab => modelSettings.capabilityModelDrafts[tab.id].models.map((model, index) => ({ kind: tab.id, label: tab.label, model, index }))
            .filter(node => node.model.provider === (name === '__draft__' ? draftProviderId() : name)));
    }
    function matchesModelFilter(kind: ModelManagerTab, id: string, name = '', providerLabel = '') {
        const query = modelSettings.modelManagerSearch.trim().toLowerCase();
        return (modelSettings.modelManagerFilter === 'all' || modelSettings.modelManagerFilter === kind) && (!query || (providerLabel + ' ' + id + ' ' + name).toLowerCase().includes(query));
    }
    const visibleProviderTreeItems = computed(() => chatProviderTreeItems.get().filter(item => {
        const query = modelSettings.modelManagerSearch.trim().toLowerCase();
        const nameMatches = !query || item.label.toLowerCase().includes(query);
        const childrenMatch = item.models.some(model => matchesModelFilter('chat', model.id, model.name)) || providerCapabilityNodes(item.key).some(node => matchesModelFilter(node.kind, node.model.id, node.model.name));
        const kind = modelSettings.modelManagerFilter;
        return childrenMatch || nameMatches && (kind === 'all' || (kind === 'chat' ? item.models.length > 0 : providerCapabilityNodes(item.key).some(node => node.kind === kind)));
    }));
    const standaloneCapabilityNodes = computed(() => capabilityManagerTabs.flatMap(tab => modelSettings.capabilityModelDrafts[tab.id].models.map((model, index) => ({ kind: tab.id, label: tab.label, model, index }))
        .filter(node => !capabilityProviderOptions.get().some(provider => provider.name === node.model.provider) && matchesModelFilter(node.kind, node.model.id, node.model.name))));
    const defaultChatModelOptions = computed(() => (modelSettings.modelsConfig?.providers ?? []).flatMap(provider => provider.models.map(model => ({
        key: provider.name + ':' + model.id, label: (provider.displayName || provider.name) + ' / ' + (model.name || model.id)
    }))));
    const filteredFetchedProviderModels = computed(() => modelSettings.fetchedProviderModelIds.filter(id => id.toLowerCase().includes(modelSettings.providerModelSearch.trim().toLowerCase())));
    function draftProviderId() { return modelSettings.selectedProviderName || modelSettings.providerNameDraft.trim().replace(/\s+/g, '-'); }
    const catalogTypes = computed(() => {
        const types = new Map<string, ModelManagerTab>();
        for (const model of modelSettings.modelDrafts) if (model.id.trim()) types.set(model.id.trim(), 'chat');
        for (const { id: kind } of capabilityManagerTabs) for (const model of modelSettings.capabilityModelDrafts[kind].models) {
            if (model.provider === draftProviderId() && model.id.trim() && !types.has(model.id.trim())) types.set(model.id.trim(), kind);
        }
        return types;
    });
    function catalogModelType(id: string) { return catalogTypes.get().get(id); }
    function editModelType(target: ModelManagerTab, catalogId?: string, focus = true) {
        if (modelConfigReadOnly.get()) return;
        const source = catalogId === undefined ? modelSettings.activeModelManagerTab : catalogModelType(catalogId);
        const providerId = draftProviderId();
        const sourceIndex = catalogId === undefined
            ? (source === 'chat' ? modelSettings.selectedModelIndex : modelSettings.selectedCapabilityModelIndex) ?? -1
            : source === 'chat' ? modelSettings.modelDrafts.findIndex(model => model.id.trim() === catalogId)
            : source ? modelSettings.capabilityModelDrafts[source].models.findIndex(model => model.provider === providerId && model.id.trim() === catalogId) : -1;
        const chat = source === 'chat' ? modelSettings.modelDrafts[sourceIndex] : undefined;
        const capability = source && source !== 'chat' ? modelSettings.capabilityModelDrafts[source].models[sourceIndex] : undefined;
        const id = (catalogId ?? chat?.id ?? capability?.id ?? '').trim();
        const provider = capability?.provider ?? providerId;
        if (provider.startsWith('account_') || !capability && selectedModelProviderSource.get() === 'account') return;
        if (target === 'chat' && (!provider || provider !== providerId || !providerSupportsChat.get() || capability?.apiKey)) return;
        const open = (index: number) => {
            if (!focus) return;
            modelSettings.showModelDefaults = false;
            if (modelSettings.modelManagerFilter !== 'all') modelSettings.modelManagerFilter = target;
            if (target === 'chat') { openChatModelManager(); selectModelDraft(index); }
            else selectCapabilityModel(target, index);
        };
        if (target === source && sourceIndex >= 0) { open(sourceIndex); return; }
        const group = target === 'chat' ? null : modelSettings.capabilityModelDrafts[target];
        const existingIndex = !id ? -1 : group ? group.models.findIndex(model => model.provider === provider && model.id.trim() === id)
            : modelSettings.modelDrafts.findIndex(model => model.id.trim() === id);
        const shared = { id, name: chat?.name ?? capability?.name, baseUrl: chat?.baseUrl ?? capability?.baseUrl };
        if (source === 'chat') {
            modelSettings.modelDrafts.splice(sourceIndex, 1);
            if (modelSettings.defaultChatModelDraft === `${provider}:${id}`) modelSettings.defaultChatModelDraft = '';
        } else if (source) removeCapabilityModel(source, sourceIndex);
        delete workspace.selectedFetchedModelIds[id];
        modelSettings.editingModelTypes = true;
        if (existingIndex >= 0) {
            open(existingIndex);
            modelSettings.modelSaveStatus = { key: 'modelTypeExistingDestination', args: { id } };
            return;
        }
        if (target === 'chat') {
            const draft = createModelDraft({ ...shared, catalog: !shared.baseUrl ? modelSettings.fetchedChatMetadata[id] : undefined });
            modelSettings.modelDrafts.push(draft);
            open(modelSettings.modelDrafts.length - 1);
        } else {
            const connection = provider === providerId ? currentProviderConnection() : capabilityProviderOptions.get().find(p => p.name === provider);
            const draft = createCapabilityModelDraft(target, { ...shared, provider, protocolMode: 'auto', api: recommendedCapabilityApi(target, connection),
                apiKey: capability?.apiKey, authHeader: capability?.authHeader ?? connection?.authHeader });
            const dest = modelSettings.capabilityModelDrafts[target];
            dest.models.push(draft);
            if (!dest.defaultModel && id) dest.defaultModel = capabilityModelKey(draft);
            open(dest.models.length - 1);
        }
        modelSettings.modelSaveStatus = undefined;
    }
    function selectFilteredFetchedModels(selected: boolean) {
        workspace.selectedFetchedModelIds = { ...workspace.selectedFetchedModelIds, ...Object.fromEntries(filteredFetchedProviderModels.get().map(id => [id, selected && !catalogModelType(id)])) };
    }
    function applyFetchedModelSelection() {
        const ids = modelSettings.fetchedProviderModelIds.filter(id => workspace.selectedFetchedModelIds[id] && !catalogModelType(id));
        for (const id of ids) editModelType(modelSettings.catalogBatchType, id, ids.length === 1);
        modelSettings.modelSaveStatus = { key: "selectedModelsAdded" };
    }
    function catalogStatusLabel(status?: {
        catalogSource: string;
        fetchedAt: string;
    }) {
        if (!status)
            return '';
        return ({ live: '服务器目录', builtin: '内置推荐', cache: '缓存目录' }[status.catalogSource] ?? '模型目录')
            + ' · ' + new Date(status.fetchedAt).toLocaleString();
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
                    chatMetadataByConnection.set(previous, structuredClone(JSON.parse(JSON.stringify(model.catalog))));
                const metadata = chatMetadataByConnection.get(key) ?? (!model.api && !model.baseUrl && modelSettings.providerCatalogConnectionKey === JSON.stringify(currentProviderConnection())
                    ? modelSettings.fetchedChatMetadata[model.id] : undefined);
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
    function addProviderCapability(kind: ModelCapabilityKind) {
        if (!modelSettings.selectedProviderName || isChatModelConfigDirty.get()) {
            modelSettings.modelSaveStatus = { key: "modelConnectionSaveFirst" };
            return;
        }
        addCapabilityModel(kind, modelSettings.selectedProviderName);
    }
    function handleAddProviderCapability(event: Event) {
        const target = event.target as HTMLSelectElement;
        const tab = capabilityManagerTabs.find(item => item.id === target.value);
        if (tab)
            addProviderCapability(tab.id);
        target.value = '';
    }
    const selectedFetchedModelCount = computed(() => modelSettings.fetchedProviderModelIds.filter(id => catalogModelType(id) || workspace.selectedFetchedModelIds[id]).length);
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
            label: capabilityKindLabels[kind],
            enabled,
            configured,
            defaultModel,
            statusLabel: !configured ? "未配置模型" : enabled ? defaultLabel : "已关闭",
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
            catalog: model.catalog ? structuredClone(JSON.parse(JSON.stringify(model.catalog))) : undefined,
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
        return model.name || model.id || "新模型";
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
        if (isChatModelConfigDirty.get() || modelSettings.editingModelTypes && isCapabilityModelConfigDirty.get()) {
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
        if (save && !await (modelSettings.editingModelTypes ? saveTypedModels() : saveModelProvider()))
            return;
        if (!save && modelSettings.editingModelTypes) resetModelSettingsDrafts();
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
        const group = modelSettings.capabilityModelDrafts[kind];
        const models = group.models.filter((_, itemIndex) => itemIndex !== index);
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
        if (activeCapabilityKind.get() === kind) {
            modelSettings.selectedCapabilityModelIndex = models.length === 0 ? null : Math.min(index, models.length - 1);
        }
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
        const provider = capabilityProviderOptions.get().find((item) => item.name === model.provider);
        const connection = resolveModelConnection(provider, model, kind);
        const baseUrl = connection.baseUrl;
        const apiKey = connection.apiKey;
        const signature = JSON.stringify(connection);
        if (!baseUrl) {
            workspace.notice = "先选择供应商或填写 API 地址。";
            return;
        }
        modelSettings.capabilityFetchingKey = key;
        workspace.notice = `正在拉取 ${capabilityKindLabels[kind]} 模型...`;
        try {
            const response = await fetch("/api/models-config/fetch", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ baseUrl, apiKey, api: model.api || provider?.api })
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
            if (modelSettings.capabilityModelDrafts[kind].models[index] !== model || JSON.stringify(capabilityConnection(model, kind)) !== signature)
                return;
            modelSettings.capabilityCatalogStatus[key] = data;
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
            workspace.notice = `已拉取 ${data.models?.length ?? 0} 个模型${data.catalogSource === "builtin" ? "（内置目录）" : ""}。`;
        }
        catch (error) {
            workspace.notice = `拉取模型失败：${error instanceof Error ? error.message : String(error)}`;
        }
        finally {
            if (modelSettings.capabilityFetchingKey === key)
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
        modelSettings.fetchedProviderModelIds = [];
        workspace.selectedFetchedModelIds = {};
        modelSettings.hasFetchedProviderModels = false;
        modelSettings.isFetchingProviderModels = false;
        modelSettings.providerCatalogStatus = null;
        modelSettings.providerCatalogConnectionKey = '';
        modelSettings.providerModelSearch = '';
        modelSettings.catalogBatchType = 'chat';
        modelSettings.fetchedChatMetadata = {};
    }
    function createFetchedModelSelection(modelIds: string[]) {
        const previousSelection = workspace.selectedFetchedModelIds;
        const selection: Record<string, boolean> = {};
        for (const modelId of modelIds) {
            selection[modelId] = !!previousSelection[modelId] && !catalogModelType(modelId);
        }
        return selection;
    }
    function setFetchedModelSelected(modelId: string, event: Event) {
        const target = event.target;
        if (!(target instanceof HTMLInputElement))
            return;
        workspace.selectedFetchedModelIds = {
            ...workspace.selectedFetchedModelIds,
            [modelId]: target.checked
        };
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
    async function changeModelConfigScope(event: Event) {
        const next = (event.target as HTMLSelectElement).value;
        if (next !== "project" && next !== "global")
            return;
        if (next === modelSettings.modelConfigScope || !await canLeaveSettingsPage()) {
            (event.target as HTMLSelectElement).value = modelSettings.modelConfigScope;
            return;
        }
        resetModelSettingsDrafts();
        modelSettings.modelConfigScope = next;
        await loadModelsConfig();
    }
    function providerDraftFingerprint() {
        const payload = buildProviderSavePayload();
        return modelConfigFingerprint({ ...payload, originalName: undefined });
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
    async function loadModelsConfig(includeAuth = true) {
        const projectId = workspace.activeProjectId;
        const scope = modelSettings.modelConfigScope;
        const requestId = ++modelsConfigLoadSeq;
        const query = new URLSearchParams({ scope: modelSettings.modelConfigScope });
        if (projectId)
            query.set("projectId", projectId);
      if (!includeAuth)
          query.set("includeAuth", "0");
        const response = await fetch(`/api/models-config?${query}`);
        if (!response.ok)
            return;
        const data = (await response.json()) as ModelsConfigResponse;
        if (disposed || requestId !== modelsConfigLoadSeq || projectId !== workspace.activeProjectId || scope !== modelSettings.modelConfigScope)
            return;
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
        if (disposed || modelAuthPollBusy || modelSettings.modelAuthOperation?.operationId !== operationId)
            return;
        window.clearTimeout(modelAuthPollTimer);
        modelAuthPollBusy = true;
        try {
            const response = await fetch(`/api/models-auth/login/${encodeURIComponent(operationId)}`);
            if (!response.ok)
                throw new Error(`HTTP ${response.status}`);
            const operation = (await response.json()) as ModelAuthOperation;
            if (disposed || modelSettings.modelAuthOperation?.operationId !== operationId)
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
                workspace.notice = "Pi OAuth 登录成功，模型凭据已写入 Pi。";
                return;
            }
            if (operation.status === "failed") {
                modelSettings.modelAuthBusy = false;
                modelSettings.modelAuthError = operation.error ?? "Pi OAuth 登录失败";
                if (modelAuthPopup && !modelAuthPopup.closed)
                    modelAuthPopup.close();
                modelAuthPopup = null;
                return;
            }
            modelAuthPollTimer = window.setTimeout(() => { modelAuthPollTimer = undefined; void pollModelAuthOperation(operationId); }, 700);
        }
        catch (error) {
            if (disposed || modelSettings.modelAuthOperation?.operationId !== operationId)
                return;
            modelSettings.modelAuthBusy = false;
            modelSettings.modelAuthError = error instanceof Error ? error.message : String(error);
            if (modelAuthPopup && !modelAuthPopup.closed)
                modelAuthPopup.close();
            modelAuthPopup = null;
        }
        finally {
            modelAuthPollBusy = false;
        }
    }
    async function startModelOAuthLogin() {
        const providerId = modelAuthProviderId.get();
        if (!providerId || !selectedProviderAuth.get()?.oauthSupported || modelSettings.modelAuthBusy)
            return;
        modelSettings.modelAuthBusy = true;
        modelSettings.modelAuthError = "";
        modelSettings.modelAuthPromptValue = "";
        modelSettings.modelAuthHandledEvents = 0;
        modelAuthPopup = window.open("about:blank", "pinory-pi-oauth", "popup,width=640,height=760");
        try {
            const response = await fetch("/api/models-auth/login", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ providerId })
            });
            const operation = (await response.json().catch(() => ({}))) as ModelAuthOperation & {
                error?: string;
            };
            if (!response.ok || !operation.operationId)
                throw new Error(operation.error ?? `HTTP ${response.status}`);
            if (disposed)
                return;
            modelSettings.modelAuthOperation = operation;
            void pollModelAuthOperation(operation.operationId);
        }
        catch (error) {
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
            modelSettings.modelAuthPromptValue = "";
            modelSettings.modelAuthOperation = data;
            void pollModelAuthOperation(operation.operationId);
        }
        catch (error) {
            modelSettings.modelAuthError = error instanceof Error ? error.message : String(error);
        }
    }
    async function logoutModelOAuth() {
        const providerId = modelAuthProviderId.get();
        if (!providerId || modelSettings.modelAuthBusy)
            return;
        modelSettings.modelAuthBusy = true;
        modelSettings.modelAuthError = "";
        try {
            const response = await fetch("/api/models-auth/logout", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ providerId })
            });
            const data = (await response.json().catch(() => ({}))) as {
                error?: string;
            };
            if (!response.ok)
                throw new Error(data.error ?? `HTTP ${response.status}`);
            if (modelSettings.modelAuthConfiguredProvider === providerId)
                modelSettings.modelAuthConfiguredProvider = "";
            workspace.notice = "已退出 Pi OAuth。";
        }
        catch (error) {
            modelSettings.modelAuthError = error instanceof Error ? error.message : String(error);
        }
        finally {
            modelSettings.modelAuthBusy = false;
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
        modelSettings.modelDrafts = [createModelDraft()];
        modelSettings.selectedModelIndex = null;
        resetFetchedProviderModels();
        modelSettings.modelTestResult = null;
        modelSettings.modelSaveStatus = undefined;
        modelSettings.modelAuthOperation = null;
        modelSettings.modelAuthError = "";
        modelSettings.providerDraftBaseline = providerDraftFingerprint();
    }
    function selectProviderConfig(provider: ModelConfigProvider) {
        modelTestRequestSeq += 1;
        modelSettings.testingModelKey = "";
        modelSettings.selectedProviderName = provider.name;
        modelSettings.providerNameOriginal = provider.name;
        modelSettings.providerNameDraft = provider.name;
        modelSettings.providerDisplayNameDraft = provider.displayName;
        modelSettings.providerBaseUrl = provider.baseUrl;
        modelSettings.providerApiKey = provider.apiKey;
        modelSettings.providerApiType = provider.api || "openai-completions";
        modelSettings.providerProfileDraft = providerProfile(provider).id;
        modelSettings.providerAuthHeader = provider.authHeader;
        modelSettings.providerDeveloperRoleMode = provider.developerRoleMode ?? (provider.supportsDeveloperRole ? "inherit" : "unsupported");
        modelSettings.modelDrafts = provider.models.length > 0
            ? provider.models.map((model) => createModelDraft(model))
            : [createModelDraft()];
        modelSettings.selectedModelIndex = null;
        resetFetchedProviderModels();
        modelSettings.modelTestResult = null;
        modelSettings.modelSaveStatus = undefined;
        modelSettings.modelAuthOperation = null;
        modelSettings.modelAuthError = "";
        modelSettings.providerDraftBaseline = providerDraftFingerprint();
    }
    function resetModelSettingsDrafts() {
        modelSettings.editingModelTypes = false;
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
    function addManualModel() {
        modelSettings.modelDrafts = [...modelSettings.modelDrafts, createModelDraft()];
        modelSettings.selectedModelIndex = modelSettings.modelDrafts.length - 1;
        modelSettings.modelTestResult = null;
    }
    function removeManualModel(index: number) {
        modelSettings.modelDrafts = modelSettings.modelDrafts.filter((_, itemIndex) => itemIndex !== index);
        if (modelSettings.modelDrafts.length === 0)
            addManualModel();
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
    async function fetchProviderModels() {
        workspace.notice = "正在从供应商拉取模型...";
        modelSettings.isFetchingProviderModels = true;
        const signature = JSON.stringify(currentProviderConnection());
        try {
            const response = await fetch("/api/models-config/fetch", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ baseUrl: modelSettings.providerBaseUrl, apiKey: modelSettings.providerApiKey, api: modelSettings.providerApiType })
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
            if (JSON.stringify(currentProviderConnection()) !== signature)
                return;
            modelSettings.fetchedChatMetadata = data.chatModelMetadata ?? {};
            modelSettings.providerCatalogStatus = data;
            modelSettings.providerCatalogConnectionKey = signature;
            for (const model of modelSettings.modelDrafts)
                if (!model.api && !model.baseUrl && data.chatModelMetadata?.[model.id]) {
                    model.catalog = structuredClone(data.chatModelMetadata[model.id]);
                    updateAutomaticModelCapabilities(model);
                }
            const modelIds = data.models ?? [];
            modelSettings.fetchedProviderModelIds = modelIds;
            workspace.selectedFetchedModelIds = createFetchedModelSelection(modelIds);
            modelSettings.hasFetchedProviderModels = true;
            modelSettings.selectedModelIndex = null;
            workspace.notice = `已获取 ${modelIds.length} 个模型 · ${catalogStatusLabel(data)}${data.warning ? ' · ' + data.warning : ''}`;
        }
        catch (error) {
            workspace.notice = `拉取模型失败：${error instanceof Error ? error.message : String(error)}`;
        }
        finally {
            modelSettings.isFetchingProviderModels = false;
        }
    }
    async function testSelectedModel() {
        const model = selectedModelDraft.get();
        if (!model?.id.trim()) {
            modelSettings.modelTestResult = { ok: false, message: "先选择或填写模型 ID" };
            return;
        }
        const key = `${modelSettings.providerNameDraft}:${model.id}`;
        const requestId = ++modelTestRequestSeq;
        const testedModel = model;
        const fingerprint = modelTestFingerprint(model);
        const shouldApplyResult = () => requestId === modelTestRequestSeq
            && selectedModelDraft.get() === testedModel
            && modelTestFingerprint(testedModel) === fingerprint
            && `${modelSettings.providerNameDraft}:${selectedModelDraft.get()?.id ?? ""}` === key;
        modelSettings.testingModelKey = key;
        modelSettings.modelTestResult = null;
        workspace.notice = `正在测试模型：${model.id}`;
        try {
            const provider = modelSettings.modelsConfig?.providers.find(item => item.name === modelSettings.selectedProviderName);
            const savedModel = provider?.models.find(item => item.id === model.id);
            const saved = provider && savedModel && (provider.source === 'account' ||
                provider.name === modelSettings.providerNameDraft
                && provider.baseUrl === modelSettings.providerBaseUrl && provider.apiKey === modelSettings.providerApiKey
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
            workspace.notice = data.ok ? `模型测试通过：${model.id}` : `模型测试失败：${data.message}`;
        }
        catch (error) {
            if (!shouldApplyResult())
                return;
            const message = error instanceof Error ? error.message : String(error);
            modelSettings.modelTestResult = { ok: false, message };
            workspace.notice = `模型测试失败：${message}`;
        }
        finally {
            if (requestId === modelTestRequestSeq && modelSettings.testingModelKey === key)
                modelSettings.testingModelKey = "";
        }
    }
    async function saveModelProvider(): Promise<boolean> {
        if (modelConfigReadOnly.get())
            return false;
        if (modelSettings.isSavingModelProvider || modelSettings.isDeletingModelProvider)
            return false;
        if (!isChatModelConfigDirty.get())
            return true;
        modelSettings.isSavingModelProvider = true;
        const projectId = workspace.activeProjectId, scope = modelSettings.modelConfigScope;
        const current = () => !disposed && projectId === workspace.activeProjectId && scope === modelSettings.modelConfigScope;
        const originalProviderName = modelSettings.selectedProviderName;
        const account = selectedModelProviderSource.get() === 'account';
        const preserveCapabilityDrafts = isCapabilityModelConfigDirty.get();
        workspace.notice = "正在保存模型配置...";
        modelSettings.modelSaveStatus = { key: "savingSettings" };
        try {
            const response = await fetch(account ? "/api/models-config/preferences" : "/api/models-config/provider", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(account ? buildModelPreferencesPayload() : buildProviderSavePayload())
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
                modelSettings.modelsConfig = data.config;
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
                selectProviderConfig(savedProvider);
                if (selectedModelId) {
                    const savedIndex = modelSettings.modelDrafts.findIndex((model) => model.id === selectedModelId);
                    if (savedIndex >= 0)
                        modelSettings.selectedModelIndex = savedIndex;
                }
            }
            resetFetchedProviderModels();
            modelSettings.providerDraftBaseline = providerDraftFingerprint();
            try {
                await refreshModelStateAfterSave();
                if (!current())
                    return true;
                workspace.notice = data.updateScope === 'affected' ? '已保存，使用该供应商的会话将在空闲时更新。' : '已保存，会话继续运行。';
                modelSettings.modelSaveStatus = { key: data.updateScope === "affected" ? "modelProviderSavedAffected" : "modelProviderSavedRunning", tone: "success" };
            }
            catch (reloadError) {
                if (!current())
                    return true;
                const message = reloadError instanceof Error ? reloadError.message : String(reloadError);
                workspace.notice = `模型配置已保存，但状态刷新失败：${message}。手动刷新即可。`;
                modelSettings.modelSaveStatus = { key: "modelSavedRefreshFailed", tone: "error", args: { detail: message } };
            }
            return true;
        }
        catch (error) {
            if (!current())
                return false;
            const message = error instanceof Error ? error.message : String(error);
            workspace.notice = `保存模型失败：${message}`;
            modelSettings.modelSaveStatus = { key: "saveFailedDetails", tone: "error", args: { detail: message } };
            return false;
        }
        finally {
            modelSettings.isSavingModelProvider = false;
        }
    }
    async function deleteModelProvider() {
        if (modelConfigReadOnly.get() || selectedModelProviderSource.get() !== modelSettings.modelConfigScope)
            return;
        if (modelSettings.isDeletingModelProvider || modelSettings.isSavingModelProvider || modelSettings.isFetchingProviderModels || modelSettings.testingModelKey)
            return;
        const provider = modelSettings.modelsConfig?.providers.find((item) => item.name === modelSettings.selectedProviderName);
        if (!provider)
            return;
        const draftWarning = isChatModelConfigDirty.get() ? "\n当前供应商的未保存改动也会丢弃。" : "";
        if (!window.confirm(`删除供应商“${provider.displayName || provider.name}”（${provider.name}）？\n将同时删除其下全部 ${provider.models.length} 个聊天模型配置，并重载会话。此操作不可撤销。${draftWarning}`))
            return;
        modelSettings.isDeletingModelProvider = true;
        const projectId = workspace.activeProjectId, scope = modelSettings.modelConfigScope;
        const current = () => !disposed && projectId === workspace.activeProjectId && scope === modelSettings.modelConfigScope;
        workspace.notice = "正在删除供应商并重载 PiAgent...";
        modelSettings.modelSaveStatus = { key: "deletingAndReloading" };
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
                throw new Error("删除接口未返回模型配置");
            modelsConfigLoadSeq += 1;
            modelSettings.modelsConfig = data.config;
            const nextProvider = data.config.providers[0];
            if (nextProvider)
                selectProviderConfig(nextProvider);
            else
                resetProviderDraft();
            try {
                await refreshModelStateAfterSave();
                if (!current())
                    return;
                workspace.notice = "供应商及其聊天模型配置已删除并重载。";
                modelSettings.modelSaveStatus = { key: "deletedAndReloaded", tone: "success" };
            }
            catch (reloadError) {
                if (!current())
                    return;
                const message = reloadError instanceof Error ? reloadError.message : String(reloadError);
                workspace.notice = `供应商已删除，但状态刷新失败：${message}。手动刷新即可。`;
                modelSettings.modelSaveStatus = { key: "deletedRefreshFailed", tone: "error", args: { detail: message } };
            }
        }
        catch (error) {
            if (!current())
                return;
            const message = error instanceof Error ? error.message : String(error);
            workspace.notice = `删除供应商失败：${message}`;
            modelSettings.modelSaveStatus = { key: "deleteFailedDetails", tone: "error", args: { detail: message } };
        }
        finally {
            modelSettings.isDeletingModelProvider = false;
        }
    }
    async function saveTypedModels() {
        const chatDirty = isChatModelConfigDirty.get();
        const success = isCapabilityModelConfigDirty.get() ? await saveCapabilityModels(chatDirty) : await saveModelProvider();
        if (success) modelSettings.editingModelTypes = false;
        return success;
    }
    async function saveCapabilityModels(includeProvider = false) {
        if (modelConfigReadOnly.get())
            return;
        if (modelSettings.isSavingCapabilityModels || modelSettings.isDeletingModelProvider || !isCapabilityModelConfigDirty.get())
            return;
        modelSettings.isSavingCapabilityModels = true;
        const projectId = workspace.activeProjectId, scope = modelSettings.modelConfigScope;
        const current = () => !disposed && projectId === workspace.activeProjectId && scope === modelSettings.modelConfigScope;
        workspace.notice = "正在保存能力模型配置...";
        modelSettings.modelSaveStatus = { key: "savingToolModels" };
        try {
            const response = await fetch(includeProvider ? "/api/models-config/typed-models" : "/api/models-config/capabilities", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    projectId: workspace.activeProjectId,
                    scope: modelSettings.modelConfigScope,
                    ...(includeProvider ? { providerDraft: buildProviderSavePayload() } : {}),
                    capabilityModels: modelSettings.capabilityModelDrafts,
                    disabledCapabilityTools: modelSettings.disabledCapabilityTools,
                    defaultChatModel: modelSettings.defaultChatModelDraft ? {
                        provider: modelSettings.defaultChatModelDraft.slice(0, modelSettings.defaultChatModelDraft.indexOf(':')),
                        modelId: modelSettings.defaultChatModelDraft.slice(modelSettings.defaultChatModelDraft.indexOf(':') + 1)
                    } : null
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
                modelSettings.modelsConfig = data.config;
                syncCapabilityModelDrafts(data.config);
                if (includeProvider) {
                    const saved = data.config.providers.find(provider => provider.name === modelSettings.providerNameDraft.trim().replace(/\s+/g, '-'));
                    if (saved) {
                        selectProviderConfig(saved);
                        const index = modelSettings.modelDrafts.findIndex(model => selectedId && model.id === selectedId);
                        if (index >= 0) selectModelDraft(index);
                    }
                }
            }
            workspace.notice = "能力模型配置已保存。";
            modelSettings.modelSaveStatus = { key: "toolModelsSaved", tone: "success" };
            await (includeProvider ? refreshModelStateAfterSave() : loadModels()).catch(() => {});
            return true;
        }
        catch (error) {
            if (!current())
                return;
            const message = error instanceof Error ? error.message : String(error);
            workspace.notice = `保存能力模型失败：${message}`;
            modelSettings.modelSaveStatus = { key: "saveFailedDetails", tone: "error", args: { detail: message } };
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
    function invalidateConfigRequests() { modelsConfigLoadSeq++; }
    return { modelSettings, isChatModelConfigDirty, isCapabilityModelConfigDirty, cancelModelProviderNavigation, isThinkingLevelAvailable, loadModelsConfig, resetModelSettingsDrafts, openCapabilityModelManager, activeCapabilityKind, isExecutableCapabilityKind, setCapabilityToolEnabled, saveCapabilityModels, setCapabilityDefaultModel, visibleProviderTreeItems, modelConfigReadOnly, selectedModelProviderSource, standaloneCapabilityNodes, defaultChatModelOptions, filteredFetchedProviderModels, selectedModelConnection, selectedModelCapabilityState, selectedModelAvailability, activeChatProviderKey, activeCapabilityGroup, activeCapabilityLabel, activeCapabilityDescription, selectedCapabilityModel, providerSupportsChat, capabilityProviderOptions, capabilityQuickItems, modelSaveFeedback, selectedProviderAuth, modelAuthProviderId, modelAuthEvents, selectedModelDraft, selectedModelInputCounting, selectedModelUsesOpenAICompat, selectedModelUsesOpenAICompletions, selectedModelThinkingSummary, selectedFetchedModelCount, selectedProviderDisplayName, addManualModel, changeModelConfigScope, providerCapabilityNodes, matchesModelFilter, selectProviderCapability, handleAddProviderCapability, openModelDefaults, selectFilteredFetchedModels, applyFetchedModelSelection, catalogModelType, editModelType, saveTypedModels, catalogStatusLabel, capabilityConnection, capabilityStateLabel, resetChatConnection, resetCapabilityConnection, capabilityTimeoutSeconds, isCapabilityToolEnabled, handleCapabilityToolEnabledChange, applyProviderProfile, capabilityProtocolRecommendation, capabilityProtocolTitle, changeCapabilityProtocol, capabilityProvider, capabilityVisibleProtocolOptions, capabilityFetchedModels, showCapabilityModelPicker, hideCapabilityModelPickerSoon, openChatModelManager, selectChatProviderTreeItem, startNewProviderDraft, selectCapabilityModel, confirmModelProviderNavigation, startModelOAuthLogin, submitModelAuthPrompt, logoutModelOAuth, fetchProviderModels, saveModelProvider, deleteModelProvider, setFetchedModelSelected, handleThinkingLevelModeChange, handleThinkingLevelValueInput, selectModelDraft, removeManualModel, testSelectedModel, addCapabilityModel, removeCapabilityModel, handleCapabilityProviderChange, resetCapabilityModelDetails, fetchCapabilityModels, capabilityFetchKey, capabilityModelKey, capabilityModelTitle, thinkingLevelMode, thinkingLevelValue, invalidateConfigRequests };
}
