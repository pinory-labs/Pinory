import type { AppFileDelivery, AppNavigation, AppWorkspaceTab } from "../../shared/apps";
import type { AppConnection, AppDefinition } from "./types";
import { applyAppLauncherChanges, defaultAppLauncherPreferences, type AppLauncherChange, type AppLauncherPreferences } from "../../shared/app-launcher.ts";
import { defaultAppCallTimeoutMs } from "../../../resources/extension-runtime/app-operation.ts";
import type { AppUiCloseEvent, AppUiCloseStatus, AppUiReloadOrigin, AppUiReloadResult, AppUiReloadStatus, AppUiViewState } from "../../shared/app-ui-navigation.ts";
import type { AppDraftCloseRequest, AppDraftCloseStatus, AppDraftState } from "../../../resources/extension-runtime/app-draft.ts";
import { currentInterfaceText, type InterfaceMessage } from "./interface-messages.ts";
import { createClientId } from "./client-id.ts";

export type AppDetails = Record<string, unknown> & { statusKey?: InterfaceMessage };

export type AppWorkspaceOptions = {
  projectId: string;
  onActivate: () => void;
  onEmpty: () => void;
  onOpenStarted?: () => void;
  onOpenFailed?: () => void;
  onCatalogLoaded?: (previous: AppDefinition[]) => void;
};

export type AppWorkspaceSnapshot = {
  projectId: string;
  apps: AppDefinition[];
  appTabs: AppWorkspaceTab[];
  appConnections: AppConnection[];
  activeAppKey: string;
  activeAppTab: AppWorkspaceTab | null;
  appError: string;
  appCatalogError: string;
  appPreferencesError: string;
  isAppsExpanded: boolean;
  isAllAppsOpen: boolean;
  appListView: "list" | "icons";
  appDirty: Record<string, boolean>;
  closeConfirmAppKey: string;
  appConfirmAction: "close" | "refresh" | "reload";
  appBusy: boolean;
  openingAppKey: string;
  appDetails: AppDetails | null;
  pinnedAppKeys: Set<string>;
  appOrderKeys: string[];
  availableApps: AppDefinition[];
  pinnedApps: AppDefinition[];
};

type LauncherState = {
  value: AppLauncherPreferences; revision: number; pending: AppLauncherChange[];
  saving?: Promise<void>; retry?: ReturnType<typeof setTimeout>; retries: number; error: string;
};
export type AppDraftView = {
  signal: AbortSignal;
  prepare: (request: AppDraftCloseRequest, signal: AbortSignal) => Promise<AppDraftCloseStatus>;
  release: (requestId: string) => void;
};
export type AppDiscardDraft = { tabId: string; revision: number; binding: symbol };
type DraftEntry = { state: AppDraftState; view: AppDraftView; token: string; viewRevision: number; binding: symbol };
class AppLeaseUnavailable extends Error {}

/** Own catalog, tabs and connection lifetimes; views only subscribe and send actions. */
export class AppWorkspaceController {
  private current: AppWorkspaceSnapshot;
  private listeners = new Set<() => void>();
  private disposed = false;
  private revision = 0;
  private catalogRetry?: ReturnType<typeof setTimeout>;
  private catalogRetries = 0;
  private catalogRequest = 0;
  private catalogRevision?: string;
  private observedCatalogRevision?: string;
  private catalogLoading?: { revision: number; promise: Promise<void>; controller: AbortController };
  private opening = new Map<string, Promise<boolean>>();
  private launchers = new Map<string, LauncherState>();
  private localErrors = new Map<string, string>();
  private draftViews = new Map<string, DraftEntry>();
  private pendingClose = new Set<string>();
  private viewOperation?: symbol;
  private options: AppWorkspaceOptions;
  private request: typeof fetch;
  private closeRequest: typeof fetch;

  constructor(options: AppWorkspaceOptions, request: typeof fetch = (input, init) => fetch(input, init), closeRequest: typeof fetch = request) {
    this.options = options;
    this.request = request;
    this.closeRequest = closeRequest;
    this.current = { projectId: options.projectId, apps: [], appTabs: [], appConnections: [], activeAppKey: "", activeAppTab: null,
      appError: "", appCatalogError: "", appPreferencesError: "", isAppsExpanded: true, isAllAppsOpen: false,
      appListView: "list", appDirty: {}, closeConfirmAppKey: "", appConfirmAction: "close", appBusy: false,
      openingAppKey: "", appDetails: null, pinnedAppKeys: new Set(), appOrderKeys: [], availableApps: [], pinnedApps: [] };
  }
  getSnapshot = (): AppWorkspaceSnapshot => this.current;
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => this.listeners.delete(listener); };

  private update(patch: Partial<AppWorkspaceSnapshot>) {
    const previous = this.current, next = { ...previous, ...patch };
    if (next.appTabs !== previous.appTabs) next.appConnections = next.appTabs.flatMap(tab => tab.connection ? [tab.connection] : []);
    if (next.appTabs !== previous.appTabs || next.activeAppKey !== previous.activeAppKey)
      next.activeAppTab = next.appTabs.find(tab => tab.definition.key === next.activeAppKey) ?? null;
    if (next.apps !== previous.apps || next.appOrderKeys !== previous.appOrderKeys) {
      const rank = new Map(next.appOrderKeys.map((key, index) => [key, index]));
      next.availableApps = next.apps.filter(app => app.available && app.enabled)
        .sort((a, b) => (rank.get(a.key) ?? rank.size) - (rank.get(b.key) ?? rank.size));
    }
    if (next.availableApps !== previous.availableApps || next.pinnedAppKeys !== previous.pinnedAppKeys)
      next.pinnedApps = next.availableApps.filter(app => next.pinnedAppKeys.has(app.key));
    this.current = next;
    for (const listener of this.listeners) listener();
  }
  private patchTab(id: string, patch: Partial<AppWorkspaceTab>) {
    this.update({ appTabs: this.current.appTabs.map(tab => tab.id === id ? { ...tab, ...patch } : tab) });
  }
  setActiveAppKey = (activeAppKey: string) => this.update({ activeAppKey });
  setAppsExpanded = (isAppsExpanded: boolean) => this.update({ isAppsExpanded });
  setAllAppsOpen = (isAllAppsOpen: boolean) => this.update({ isAllAppsOpen });
  dismissCloseConfirmation = () => this.update({ closeConfirmAppKey: "" });
  dismissDetails = () => this.update({ appDetails: null });
  markAppReady = (token: string, revision = 0, error?: string) => {
    const tab = this.current.appTabs.find(tab => tab.connection?.token === token && (tab.viewRevision ?? 0) === revision);
    if (tab) this.patchTab(tab.id, { uiReady: !error, startupError: error });
  };
  /** Observe real AppHost readiness, without polling or retaining closed instances. */
  waitForAppReady = (key: string, signal: AbortSignal, expected?: AppConnection): Promise<string> => {
    const tab = this.current.appTabs.find(tab => tab.definition.key === key);
    if (!tab?.connection) return Promise.reject(new Error(currentInterfaceText()("appNotOpen")));
    if (expected && expected.token !== tab.connection.token) return Promise.reject(new Error(currentInterfaceText()("appViewLost")));
    const token = tab.connection.token, revision = tab.viewRevision ?? 0;
    return new Promise((resolve, reject) => {
      let stop = () => {};
      const finish = (error?: Error, instanceId?: string) => {
        stop(); signal.removeEventListener("abort", check);
        if (error) reject(error); else resolve(instanceId!);
      };
      const check = () => {
        const current = this.current.appTabs.find(item => item.id === tab.id);
        if (signal.aborted) finish(new Error(currentInterfaceText()("appStartupCancelled")));
        else if (this.disposed || !current || current.connection?.token !== token || (current.viewRevision ?? 0) !== revision || current.unavailable || current.transition)
          finish(new Error(currentInterfaceText()("appViewLost")));
        else if (current.startupError) finish(new Error(current.startupError));
        else if (current.uiReady) finish(undefined, current.connection!.instanceId);
      };
      stop = this.subscribe(check);
      signal.addEventListener("abort", check, { once: true });
      check();
    });
  };
  private updateDirty(id: string, dirty: boolean) {
    if (this.current.appTabs.some(tab => tab.id === id) && this.current.appDirty[id] !== dirty)
      this.update({ appDirty: { ...this.current.appDirty, [id]: dirty } });
  }
  setAppDirty = (id: string, dirty: boolean) => {
    if (!this.draftViews.has(id)) this.updateDirty(id, dirty);
  };
  setAppDraft = (token: string, viewRevision: number, state: AppDraftState, view: AppDraftView) => {
    if (view.signal.aborted) return;
    const tab = this.current.appTabs.find(tab => tab.connection?.token === token && (tab.viewRevision ?? 0) === viewRevision);
    if (!tab || tab.unavailable || this.disposed) return;
    const previous = this.draftViews.get(tab.id);
    if (previous?.view === view && state.revision < previous.state.revision) return;
    const binding = previous?.view === view ? previous.binding : Symbol();
    this.draftViews.set(tab.id, { state, view, token, viewRevision, binding });
    this.updateDirty(tab.id, state.dirty);
  };
  private withoutDirty(id: string) { const next = { ...this.current.appDirty }; delete next[id]; return next; }

  setProject = (projectId: string) => {
    if (this.disposed || projectId === this.current.projectId) return;
    ++this.revision;
    this.catalogLoading?.controller.abort();
    this.catalogRevision = this.observedCatalogRevision = undefined;
    clearTimeout(this.catalogRetry); this.catalogRetries = 0;
    this.viewOperation = undefined;
    for (const tab of this.current.appTabs) void this.closeApp(tab.definition.key, true);
    this.update({ projectId, apps: [], appError: "", appCatalogError: "", appDetails: null,
      appBusy: false, closeConfirmAppKey: "", openingAppKey: "" });
    this.showLauncher(projectId, this.launcherState(projectId));
  };
  dispose = () => {
    if (this.disposed) return;
    this.disposed = true; ++this.revision;
    this.catalogLoading?.controller.abort();
    clearTimeout(this.catalogRetry);
    for (const state of this.launchers.values()) clearTimeout(state.retry);
    for (const tab of this.current.appTabs) void this.closeApp(tab.definition.key, true);
    this.viewOperation = undefined;
    this.update({ appBusy: false, openingAppKey: "" });
    this.listeners.clear();
  };

  private launcherState(projectId: string): LauncherState {
    let state = this.launchers.get(projectId);
    if (!state) { state = { value: defaultAppLauncherPreferences(), revision: 0, pending: [], retries: 0, error: "" }; this.launchers.set(projectId, state); }
    return state;
  }
  private showLauncher(projectId: string, state: LauncherState) {
    if (this.disposed || projectId !== this.current.projectId) return;
    this.update({ pinnedAppKeys: new Set(state.value.pinnedKeys), appOrderKeys: state.value.orderKeys,
      appListView: state.value.view, appPreferencesError: state.error });
  }
  private saveLauncher(projectId: string, state: LauncherState): Promise<void> {
    if (state.saving) return state.saving;
    clearTimeout(state.retry); state.retry = undefined;
    const saving = Promise.resolve().then(async () => {
      try {
        while (state.pending.length) {
          const changes = state.pending.slice(0, 64), body = JSON.stringify({ projectId, changes });
          const response = await this.request("/api/apps/launcher", { method: "POST", headers: { "Content-Type": "application/json" }, body,
            keepalive: new TextEncoder().encode(body).length <= 60_000, signal: AbortSignal.timeout(10_000) });
          const data = await response.json() as { launcher?: AppLauncherPreferences; error?: string };
          if (!response.ok || !data.launcher) throw new Error(data.error ?? `HTTP ${response.status}`);
          state.pending.splice(0, changes.length);
          state.value = applyAppLauncherChanges(data.launcher, state.pending);
          state.revision++; state.error = ""; state.retries = 0;
          this.showLauncher(projectId, state);
        }
      } catch (error) {
        state.error = currentInterfaceText()("appPinnedSaveFailed", { detail: error instanceof Error ? error.message : String(error) });
        this.showLauncher(projectId, state);
        if (!this.disposed && state.retries < 3) state.retry = setTimeout(() => { void this.saveLauncher(projectId, state); }, 1000 * 2 ** state.retries++);
      } finally { state.saving = undefined; }
    });
    state.saving = saving;
    return saving;
  }
  private changeLauncher(change: AppLauncherChange): Promise<void> {
    const projectId = this.current.projectId;
    if (!projectId || this.disposed) return Promise.resolve();
    const state = this.launcherState(projectId);
    state.value = applyAppLauncherChanges(state.value, [change]);
    state.pending.push(change); state.revision++; state.retries = 0;
    this.showLauncher(projectId, state);
    return this.saveLauncher(projectId, state);
  }
  toggleAppListView = () => this.changeLauncher({ type: "view", view: this.current.appListView === "list" ? "icons" : "list" });
  togglePinnedApp = (app: AppDefinition) => this.changeLauncher({ type: "pin", key: app.key, pinned: !this.current.pinnedAppKeys.has(app.key) });
  appIsPinned = (app: AppDefinition) => this.current.pinnedAppKeys.has(app.key);
  reorderApps = (key: string, targetKey: string) => {
    const keys = this.current.availableApps.map(app => app.key), source = keys.indexOf(key), target = keys.indexOf(targetKey);
    if (source < 0 || target < 0 || source === target) return Promise.resolve();
    keys.splice(source, 1); keys.splice(target, 0, key);
    const visible = new Set(keys); let next = 0;
    const ordered = [...new Set([...this.current.appOrderKeys, ...keys])].map(item => visible.has(item) ? keys[next++]! : item);
    return this.changeLauncher({ type: "order", keys: ordered });
  };
  observeCatalogRevision = (projectId: string, revision: string) => {
    if (this.disposed || projectId !== this.current.projectId || revision === this.observedCatalogRevision) return;
    this.observedCatalogRevision = revision;
    void this.refreshApps(projectId, revision);
  };
  refreshApps = async (projectId: string, expectedRevision?: string): Promise<void> => {
    if (this.disposed || projectId !== this.current.projectId) return;
    if (!expectedRevision) {
      // A caller without a committed revision cannot trust a previously issued read.
      this.catalogLoading?.controller.abort();
      this.catalogLoading = undefined;
      return this.loadApps(projectId);
    }
    if (this.catalogRevision === expectedRevision) return;
    const projectView = this.revision;
    const pending = this.catalogLoading;
    await this.loadApps(projectId);
    if (pending?.revision === projectView && this.revision === projectView &&
        this.catalogRevision !== expectedRevision && !this.current.appCatalogError) await this.loadApps(projectId);
  };
  loadApps = (projectId = this.current.projectId): Promise<void> => {
    if (this.disposed || projectId !== this.current.projectId) return Promise.resolve();
    if (!projectId) { this.update({ apps: [] }); return Promise.resolve(); }
    if (this.catalogLoading?.revision === this.revision) return this.catalogLoading.promise;
    const revision = this.revision, request = ++this.catalogRequest;
    const preference = this.launcherState(projectId), preferenceRevision = preference.revision;
    if (preference.pending.length && !preference.retry) void this.saveLauncher(projectId, preference);
    clearTimeout(this.catalogRetry);
    const controller = new AbortController();
    const current = () => !this.disposed && revision === this.revision && request === this.catalogRequest;
    const loading = (async () => {
      try {
        const response = await this.request(`/api/apps/catalog?projectId=${encodeURIComponent(projectId)}`,
          { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]) });
        const data = await response.json() as { apps?: AppDefinition[]; revision?: string; launcher?: AppLauncherPreferences; launcherError?: string; error?: string };
        if (!response.ok) throw new Error(data.error ?? `HTTP ${response.status}`);
        if (!current()) return;
        this.catalogRevision = data.revision;
        const previous = this.current.apps, apps = data.apps ?? [];
        this.update({ apps, appCatalogError: "", appTabs: this.current.appTabs.map(tab => {
          const app = apps.find(item => item.key === tab.definition.key);
          return app?.enabled && app.available ? { ...tab, definition: app } : { ...tab, unavailable: true };
        }) });
        if (preference.revision === preferenceRevision && !preference.pending.length) {
          if (data.launcher) { preference.value = data.launcher; preference.error = ""; preference.revision++; }
          else if (data.launcherError) preference.error = currentInterfaceText()("appPinnedReadFailed", { detail: data.launcherError });
          this.showLauncher(projectId, preference);
        }
        this.catalogRetries = 0;
        this.options.onCatalogLoaded?.(previous);
      } catch (error) {
        if (!current()) return;
        this.update({ appCatalogError: error instanceof Error ? error.message : String(error) });
        if (this.catalogRetries < 3) this.catalogRetry = setTimeout(() => {
          if (current()) void this.loadApps(projectId);
        }, 1000 * 2 ** this.catalogRetries++);
      }
    })();
    this.catalogLoading = { revision, promise: loading, controller };
    void loading.finally(() => { if (this.catalogLoading?.promise === loading) this.catalogLoading = undefined; });
    return loading;
  };

  private async requestConnection(projectId: string, key: string, signal?: AbortSignal): Promise<AppConnection> {
    const response = await this.request("/api/apps/open", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId, key, includeStartup: true }), signal: AbortSignal.any([AbortSignal.timeout(defaultAppCallTimeoutMs), ...(signal ? [signal] : [])]) });
    const data = await response.json() as AppConnection & { error?: string };
    if (!response.ok || data.error) throw new Error(data.error ?? `HTTP ${response.status}`);
    return data;
  }
  private async releaseConnection(connection: AppConnection) {
    try {
      // Closing owns a bounded cleanup request, independent of canceled reads.
      await this.closeRequest("/api/apps/close", { method: "POST", headers: { "Content-Type": "application/json", "x-pinory-app-connection": connection.token },
        body: JSON.stringify({ keepWarm: true }), keepalive: true, signal: AbortSignal.timeout(10_000) });
    } catch { /* Revoked sessions and an unavailable host already invalidate the view. */ }
  }
  openApp = (app: AppDefinition, signal?: AbortSignal): Promise<boolean> => {
    if (signal?.aborted || this.disposed || !app.available || !app.enabled || !this.current.projectId) return Promise.resolve(false);
    this.update({ appError: "" });
    const existing = this.current.appTabs.find(tab => tab.definition.key === app.key);
    if (existing) {
      if (existing.unavailable || !existing.connection || existing.transition) {
        this.update({ appError: currentInterfaceText()("appNotReady") }); return Promise.resolve(false);
      }
      this.setActiveAppKey(app.key); this.options.onActivate(); return Promise.resolve(true);
    }
    const revision = this.revision, projectId = this.current.projectId, key = `${revision}:${app.key}`;
    const pending = this.opening.get(key); if (pending) return pending;
    this.update({ openingAppKey: app.key });
    this.options.onOpenStarted?.();
    const opening = (async () => {
      try {
        const connection = await this.requestConnection(projectId, app.key, signal);
        if (signal?.aborted || this.disposed || revision !== this.revision) { await this.releaseConnection(connection); return false; }
        // The tab ID is public to the theme and outlives individual App connections.
        this.update({ appTabs: [...this.current.appTabs, { id: createClientId(), definition: connection.definition, connection, viewRevision: 0 }],
          activeAppKey: app.key });
        this.options.onActivate(); return true;
      } catch (error) {
        if (!this.disposed && revision === this.revision) {
          this.update({ appError: error instanceof Error ? error.message : String(error) }); this.options.onOpenFailed?.();
        }
        return false;
      } finally {
        this.opening.delete(key);
        if (revision === this.revision && this.current.openingAppKey === app.key) this.update({ openingAppKey: "" });
      }
    })();
    this.opening.set(key, opening);
    return opening;
  };
  closeApp = async (key: string, discard = false): Promise<AppUiCloseStatus> => {
    const tab = this.current.appTabs.find(tab => tab.definition.key === key); if (!tab) return "already_closed";
    if (this.current.appDirty[tab.id] && !discard) { this.update({ appConfirmAction: "close", closeConfirmAppKey: key }); return "confirmation_required"; }
    return this.removeAppTab(tab);
  };
  private async removeAppTab(tab: AppWorkspaceTab): Promise<"closed"> {
    const key = tab.definition.key;
    const index = this.current.appTabs.indexOf(tab), next = this.current.appTabs.filter(item => item.id !== tab.id);
    this.localErrors.delete(tab.id);
    this.draftViews.delete(tab.id);
    this.update({ appTabs: next, appDirty: this.withoutDirty(tab.id),
      closeConfirmAppKey: this.current.closeConfirmAppKey === key ? "" : this.current.closeConfirmAppKey,
      activeAppKey: this.current.activeAppKey === key ? next[Math.min(index, next.length - 1)]?.definition.key ?? "" : this.current.activeAppKey });
    for (const delivery of tab.fileDeliveries ?? []) delivery.complete(new Error(currentInterfaceText()("appClosedBeforeDelivery")));
    if (!next.length) this.options.onEmpty();
    if (tab.connection) await this.releaseConnection(tab.connection);
    return "closed";
  }
  private draftFor(tab: AppWorkspaceTab) {
    const draft = this.draftViews.get(tab.id);
    return draft && !draft.view.signal.aborted && !tab.transition && !tab.unavailable && tab.uiReady &&
      tab.connection?.token === draft.token && (tab.viewRevision ?? 0) === draft.viewRevision ? draft : undefined;
  }
  captureDiscardDraft = (key: string): AppDiscardDraft | undefined => {
    const tab = this.current.appTabs.find(tab => tab.definition.key === key);
    const draft = tab && this.draftFor(tab);
    if (tab && draft?.state.dirty) return { tabId: tab.id, revision: draft.state.revision, binding: draft.binding };
  };
  closeFromAgent = async (key: string, request: AppUiCloseEvent, signal: AbortSignal, discard?: AppDiscardDraft): Promise<AppUiCloseStatus> => {
    signal.throwIfAborted();
    if (!request.mode || request.mode === "normal" || request.mode === "discard" && !discard) return this.closeApp(key);
    const tab = this.current.appTabs.find(tab => tab.definition.key === key);
    if (!tab) return "already_closed";
    const draft = this.draftFor(tab);
    if (discard && (discard.tabId !== tab.id || discard.binding !== draft?.binding || discard.revision !== draft.state.revision)) return "draft_changed";
    if (!draft) return tab.unavailable || tab.transition || !tab.uiReady ? "view_changed" : "save_unsupported";
    if (this.pendingClose.has(tab.id) || tab.fileDeliveries?.length) return "busy";
    this.pendingClose.add(tab.id);
    const { view } = draft;
    const closeSignal = AbortSignal.any([signal, view.signal]);
    let closing = false;
    try {
      const status = await view.prepare({ requestId: request.requestId, revision: draft.state.revision,
        mode: request.mode, expiresAt: request.expiresAt }, closeSignal);
      signal.throwIfAborted();
      const current = this.current.appTabs.find(item => item.id === tab.id);
      const latest = current && this.draftFor(current);
      if (!current || !latest || latest.binding !== draft.binding) return "view_changed";
      if (status !== "ready") return status;
      if (Date.now() >= request.expiresAt) return "cancelled";
      if (latest.state.revision !== draft.state.revision || request.mode === "save" && latest.state.dirty) return "draft_changed";
      if (current.fileDeliveries?.length) return "busy";
      closing = true;
      return await this.removeAppTab(current);
    } catch (error) {
      signal.throwIfAborted();
      if (view.signal.aborted) return "view_changed";
      return (error as { code?: number })?.code === -32601 ? "save_unsupported" : "save_failed";
    } finally {
      this.pendingClose.delete(tab.id);
      if (!closing) view.release(request.requestId);
    }
  };
  setMobileDisplayMode = (key: string, mode: "inline" | "fullscreen"): "inline" | "fullscreen" => {
    const tab = this.current.appTabs.find(tab => tab.definition.key === key);
    if (!tab || mode === "fullscreen" && tab.definition.presentation?.mobile !== "mobile-immersive") return "inline";
    this.patchTab(tab.id, { mobileDisplayMode: mode }); return mode;
  };
  viewState = (key: string): AppUiViewState => {
    const tab = this.current.appTabs.find(tab => tab.definition.key === key);
    const opening = this.opening.has(`${this.revision}:${key}`);
    if (!tab) return { status: opening ? "starting" : "closed", dirty: false, busy: opening };
    const status = tab.transition === "reload" ? "reloading" : tab.transition === "refresh" ? "refreshing"
      : tab.unavailable || !tab.connection ? "reload_required" : tab.startupError ? "failed" : tab.uiReady ? "ready" : "starting";
    return { status, dirty: Boolean(this.current.appDirty[tab.id]),
      busy: this.current.appBusy || this.pendingClose.has(tab.id) || Boolean(tab.fileDeliveries?.length) || status === "starting" };
  };
  handleAppInvalidated = (connection: AppConnection, message: string) => {
    const tab = this.current.appTabs.find(tab => tab.connection?.token === connection.token); if (!tab) return;
    this.patchTab(tab.id, { unavailable: true });
    for (const delivery of tab.fileDeliveries ?? []) delivery.complete(new Error(currentInterfaceText()("appDeliveryInterrupted")));
    if (!tab.transition) this.localErrors.set(tab.id, message);
  };
  replaceAppConnection = (previous: AppConnection, replacement: AppConnection): boolean => {
    const tab = this.current.appTabs.find(tab => tab.connection?.token === previous.token);
    if (this.disposed || !tab || tab.transition || tab.definition.key !== replacement.definition.key) {
      void this.releaseConnection(replacement); return false;
    }
    this.localErrors.delete(tab.id);
    const draft = this.draftViews.get(tab.id);
    if (draft?.token === previous.token && previous.instanceId && replacement.instanceId === previous.instanceId) {
      // A lease can recover without remounting the editor. Keep its draft, not old close authority.
      this.draftViews.set(tab.id, { ...draft, token: replacement.token, binding: Symbol() });
    } else this.draftViews.delete(tab.id);
    this.patchTab(tab.id, { connection: replacement, definition: replacement.definition, unavailable: false });
    void this.releaseConnection(previous); return true;
  };
  private async appRequest(connection: AppConnection, route: string, body: unknown = {}, signal?: AbortSignal) {
    const timeout = AbortSignal.timeout(route === "reload" ? defaultAppCallTimeoutMs : 30_000);
    const response = await this.request(`/api/apps/${route}`, { method: "POST", headers: { "Content-Type": "application/json", "x-pinory-app-connection": connection.token },
      body: JSON.stringify(body), signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    const data = await response.json();
    if (response.status === 410 && data.code === "APP_CONNECTION_UNAVAILABLE") throw new AppLeaseUnavailable(data.error);
    if (!response.ok || data.error) throw new Error(data.error ?? `HTTP ${response.status}`); return data;
  }
  changeAppView = async (action: "refresh" | "reload", discard = false) => {
    const tab = this.current.activeAppTab; if (!tab) return;
    try { await this.changeView(tab.definition.key, action, discard); }
    catch { /* The shared view operation reports its failure in the workspace. */ }
  };
  reloadFromAgent = async (key: string, signal: AbortSignal, origin?: AppUiReloadOrigin): Promise<AppUiReloadResult> => {
    const view = this.viewState(key);
    if (view.busy) return { status: "busy" };
    const result = await this.changeView(key, "reload", true, signal, origin);
    return typeof result === "string" ? { status: result } : { instanceId: await this.waitForAppReady(key, signal, result) };
  };
  private async changeView(key: string, action: "refresh" | "reload", discard: boolean, signal?: AbortSignal, origin?: AppUiReloadOrigin): Promise<AppConnection | AppUiReloadStatus> {
    signal?.throwIfAborted();
    const tab = this.current.appTabs.find(tab => tab.definition.key === key);
    if (!tab || this.disposed) return "not_open";
    if (this.current.appBusy || this.pendingClose.has(tab.id) || signal && tab.fileDeliveries?.length) return "busy";
    const confirmationRequired = () => {
      if (discard || !this.current.appDirty[tab.id]) return false;
      this.update({ appConfirmAction: action, closeConfirmAppKey: key }); return true;
    };
    if (confirmationRequired()) return "confirmation_required";
    const revision = this.revision, projectId = this.current.projectId, previous = tab.connection;
    const operation = this.viewOperation = Symbol();
    const current = () => !this.disposed && revision === this.revision && this.current.appTabs.some(item => item.id === tab.id);
    const checkCurrent = () => {
      signal?.throwIfAborted();
      if (!current()) throw new Error(currentInterfaceText()("appViewLost"));
    };
    let temporary: AppConnection | undefined, replacement: AppConnection | undefined;
    this.update({ appBusy: true, appError: "", ...(this.current.closeConfirmAppKey === key ? { closeConfirmAppKey: "" } : {}) });
    this.patchTab(tab.id, { operationError: undefined, transition: action, discardOnReload: action === "reload" && discard });
    for (const delivery of tab.fileDeliveries ?? []) delivery.complete(new Error(currentInterfaceText()("appDeliveryReloaded")));
    try {
      if (action === "reload") {
        const request = { discardDirty: discard, origin };
        let needsLease = tab.unavailable || !previous;
        if (!needsLease && previous) {
          try { await this.appRequest(previous, "reload", request, signal); }
          catch (error) {
            // A 410 before admission proves no reload ran. An update can revoke the
            // lease before its event arrives; do not retry an admitted operation.
            if (!(error instanceof AppLeaseUnavailable)) throw error;
            checkCurrent();
            this.handleAppInvalidated(previous, error.message);
            needsLease = true;
          }
        }
        if (needsLease) {
          temporary = await this.requestConnection(projectId, key, signal);
          checkCurrent();
          if (confirmationRequired()) return "confirmation_required";
          await this.appRequest(temporary, "reload", request, signal);
        }
      }
      checkCurrent();
      if (confirmationRequired()) return "confirmation_required";
      replacement = await this.requestConnection(projectId, key, signal);
      checkCurrent();
      if (confirmationRequired()) return "confirmation_required";
      this.patchTab(tab.id, { connection: replacement, definition: replacement.definition, unavailable: false, uiReady: false, startupError: undefined, viewRevision: (tab.viewRevision ?? 0) + 1 });
      this.draftViews.delete(tab.id);
      this.update({ appDirty: this.withoutDirty(tab.id) }); this.localErrors.delete(tab.id);
      const connection = replacement;
      replacement = undefined;
      if (previous) await this.releaseConnection(previous);
      return connection;
    } catch (error) {
      if (current() && !signal?.aborted) {
        const message = error instanceof Error ? error.message : String(error);
        this.update({ appError: message }); this.patchTab(tab.id, { operationError: message }); this.localErrors.set(tab.id, message);
      }
      throw error;
    } finally {
      if (temporary) await this.releaseConnection(temporary);
      if (replacement) await this.releaseConnection(replacement);
      if (current()) this.patchTab(tab.id, { transition: undefined, discardOnReload: undefined });
      if (this.viewOperation === operation) { this.viewOperation = undefined; this.update({ appBusy: false }); }
    }
  }
  confirmAppAction = async () => {
    const { closeConfirmAppKey: key, appConfirmAction: action } = this.current;
    if (action === "close") await this.closeApp(key, true);
    else { this.setActiveAppKey(key); await this.changeAppView(action, true); }
  };
  showAppDetails = async (message?: string, key = this.current.activeAppKey) => {
    const tab = this.current.appTabs.find(tab => tab.definition.key === key); if (!tab) return;
    if (message) this.localErrors.set(tab.id, message);
    const details: AppDetails = { label: tab.definition.label, description: tab.definition.description,
      packageId: tab.definition.packageId, packageVersion: tab.definition.packageVersion,
      statusKey: tab.transition ? tab.transition === "reload" ? "reloadingApp" : "refreshingAppView"
        : tab.unavailable ? "appReconnectRequired" : tab.operationError || this.localErrors.has(tab.id) ? "operationIncomplete" : "runningLabel",
      unavailable: tab.unavailable, error: this.localErrors.get(tab.id) };
    this.update({ appDetails: details });
    try {
      if (!tab.connection || tab.unavailable) throw new Error(currentInterfaceText()("appDiagnosticsOffline"));
      const data = await this.appRequest(tab.connection, "diagnostics");
      if (this.current.appDetails === details) this.update({ appDetails: { ...details, ...data, statusKey: details.statusKey } });
    } catch (error) {
      if (this.current.appDetails === details) this.update({ appDetails: { ...details, detailError: error instanceof Error ? error.message : String(error) } });
    }
  };
  showAppErrorDetails = () => this.update({ appDetails: { error: this.current.appCatalogError || this.current.appPreferencesError || this.current.appError } });
  deliverFile = async (app: AppDefinition, handoffId: string, signal: AbortSignal, document?: AppFileDelivery["document"]) => {
    const revision = this.revision;
    signal.throwIfAborted();
    if (!await this.openApp(app) || revision !== this.revision) throw new Error(this.current.appError || currentInterfaceText()("appOpenFailed"));
    signal.throwIfAborted();
    const tab = this.current.appTabs.find(tab => tab.definition.key === app.key);
    if (!tab?.connection || tab.unavailable) throw new Error(currentInterfaceText()("appUnavailable"));
    await new Promise<void>((resolve, reject) => {
      const controller = new AbortController(); let settled = false;
      const delivery: AppFileDelivery = { handoffId, document, signal: controller.signal, complete: (error?: Error) => {
        if (settled) return; settled = true;
        clearTimeout(timer); signal.removeEventListener("abort", abort);
        const current = this.current.appTabs.find(item => item.id === tab.id);
        if (current) this.patchTab(tab.id, { fileDeliveries: current.fileDeliveries?.filter(item => item !== delivery) });
        if (error) { controller.abort(error); reject(error); } else resolve();
      } };
      const abort = () => delivery.complete(new Error(currentInterfaceText()("appDeliveryCanceled")));
      const timer = setTimeout(() => delivery.complete(new Error(currentInterfaceText()("appDeliveryTimeout"))), defaultAppCallTimeoutMs);
      signal.addEventListener("abort", abort, { once: true });
      this.patchTab(tab.id, { fileDeliveries: [...(tab.fileDeliveries ?? []), delivery] });
    });
  };
  navigateApp = async (app: AppDefinition, navigation?: AppNavigation, signal?: AbortSignal) => {
    const revision = this.revision;
    if (!await this.openApp(app, signal) || signal?.aborted || this.disposed || revision !== this.revision || !navigation) return false;
    const tab = this.current.appTabs.find(tab => tab.definition.key === app.key); if (!tab) return false;
    this.patchTab(tab.id, { navigation: { ...navigation, revision: (tab.navigation?.revision ?? 0) + 1 } }); return true;
  };
}
