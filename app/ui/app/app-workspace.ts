import { computed, onScopeDispose, ref, shallowRef, watch, type Ref } from "vue";
import type { AppNavigation, AppWorkspaceTab } from "../../shared/apps";
import type { AppConnection, AppDefinition } from "./types";
import { applyAppLauncherChanges, defaultAppLauncherPreferences, type AppLauncherChange, type AppLauncherPreferences } from "../../shared/app-launcher.ts";

/** Own the App catalog, tabs and connection lifetimes independently of chat state. */
export function useAppWorkspace(options: {
  projectId: Ref<string>; onActivate: () => void; onEmpty: () => void; onOpenStarted?: () => void; onOpenFailed?: () => void; onCatalogLoaded?: (previous: AppDefinition[]) => void;
}) {
  const activeProjectId = options.projectId;
  const apps = ref<AppDefinition[]>([]);
  let disposed = false;
  const appTabs = ref<AppWorkspaceTab[]>([]);
  const appConnections = computed(() => appTabs.value.flatMap(tab => tab.connection ? [tab.connection] : []));
  const activeAppKey = ref("");
  const appError = ref("");
  const appCatalogError = ref("");
  const appPreferencesError = ref("");
  let catalogRetry: ReturnType<typeof setTimeout> | undefined;
  let catalogRetryCount = 0;
  const isAppsExpanded = ref(true);
  const isAllAppsOpen = ref(false);
  const appListView = ref<"list" | "icons">("list");
  function toggleAppListView() {
    return changeLauncher({ type: "view", view: appListView.value === "list" ? "icons" : "list" });
  }
  const appDirty = ref<Record<string, boolean>>({});
  const closeConfirmAppKey = ref("");
  const appConfirmAction = ref<"close" | "refresh" | "reload">("close");
  const appBusy = ref(false);
  const openingAppKey = ref("");
  const appDetails = shallowRef<Record<string, unknown> | null>(null);
  const localErrors = new Map<string, string>();
  const pinnedAppKeys = ref(new Set<string>());
  const appOrderKeys = ref<string[]>([]);
  const openingApps = new Map<string, Promise<boolean>>();
  const appCatalogInFlight = new Map<string, { revision: number; promise: Promise<void> }>();
  const appCatalogRequest = new Map<string, number>();
  let projectRevision = 0;
  type LauncherState = { value: AppLauncherPreferences; revision: number; pending: AppLauncherChange[]; saving?: Promise<void>; retry?: ReturnType<typeof setTimeout>; retries: number; error: string };
  const launcherStates = new Map<string, LauncherState>();
  function launcherState(projectId: string): LauncherState {
    let state = launcherStates.get(projectId);
    if (!state) { state = { value: defaultAppLauncherPreferences(), revision: 0, pending: [], retries: 0, error: "" }; launcherStates.set(projectId, state); }
    return state;
  }
  function showLauncher(projectId: string, state: LauncherState) {
    if (disposed || projectId !== activeProjectId.value) return;
    pinnedAppKeys.value = new Set(state.value.pinnedKeys);
    appOrderKeys.value = state.value.orderKeys;
    appListView.value = state.value.view;
    appPreferencesError.value = state.error;
  }
  function saveLauncher(projectId: string, state: LauncherState): Promise<void> {
    if (state.saving) return state.saving;
    clearTimeout(state.retry);
    state.retry = undefined;
    const saving = Promise.resolve().then(async () => {
      try {
        while (state.pending.length) {
          const changes = state.pending.slice(0, 64), body = JSON.stringify({ projectId, changes });
          const response = await fetch("/api/apps/launcher", { method: "POST", headers: { "Content-Type": "application/json" }, body,
            keepalive: new TextEncoder().encode(body).length <= 60_000, signal: AbortSignal.timeout(10_000) });
          const data = await response.json() as { launcher?: AppLauncherPreferences; error?: string };
          if (!response.ok || !data.launcher) throw new Error(data.error ?? `HTTP ${response.status}`);
          state.pending.splice(0, changes.length);
          state.value = applyAppLauncherChanges(data.launcher, state.pending);
          state.revision++; state.error = ""; state.retries = 0;
          showLauncher(projectId, state);
        }
      } catch (error) {
        state.error = `常用应用设置未保存：${error instanceof Error ? error.message : String(error)}`;
        showLauncher(projectId, state);
        if (!disposed && state.retries < 3) state.retry = setTimeout(() => { void saveLauncher(projectId, state); }, 1000 * 2 ** state.retries++);
      } finally { state.saving = undefined; }
    });
    state.saving = saving;
    return saving;
  }
  function changeLauncher(change: AppLauncherChange): Promise<void> {
    const projectId = activeProjectId.value;
    if (!projectId || disposed) return Promise.resolve();
    const state = launcherState(projectId);
    state.value = applyAppLauncherChanges(state.value, [change]);
    state.pending.push(change); state.revision++; state.retries = 0;
    showLauncher(projectId, state);
    return saveLauncher(projectId, state);
  }

  const activeAppTab = computed(() => appTabs.value.find(tab => tab.definition.key === activeAppKey.value) ?? null);
  watch(activeProjectId, projectId => {
  projectRevision++;
  clearTimeout(catalogRetry); catalogRetryCount = 0; appCatalogError.value = ""; appError.value = "";
  for (const tab of [...appTabs.value]) void closeApp(tab.definition.key, true);
  closeConfirmAppKey.value = "";
  appDetails.value = null;
  apps.value = [];
  void loadApps(projectId);
  }, { flush: "sync" });
  onScopeDispose(() => {
  disposed = true;
  clearTimeout(catalogRetry);
  for (const state of launcherStates.values()) clearTimeout(state.retry);
  projectRevision++;
  for (const tab of [...appTabs.value]) void closeApp(tab.definition.key, true);
  });
  watch(activeProjectId, projectId => {
    showLauncher(projectId, launcherState(projectId));
  }, { immediate: true, flush: "sync" });
  const availableApps = computed(() => {
    const rank = new Map(appOrderKeys.value.map((key, index) => [key, index]));
    return apps.value.filter(item => item.available && item.enabled)
      .sort((a, b) => (rank.get(a.key) ?? rank.size) - (rank.get(b.key) ?? rank.size));
  });
  const pinnedApps = computed(() => availableApps.value.filter((item) => pinnedAppKeys.value.has(item.key)));
  function reorderApps(key: string, targetKey: string) {
    const keys = availableApps.value.map(app => app.key);
    const source = keys.indexOf(key), target = keys.indexOf(targetKey);
    if (source < 0 || target < 0 || source === target) return;
    keys.splice(source, 1); keys.splice(target, 0, key);
    // Retain the position of temporarily disabled or unavailable Apps.
    const visible = new Set(keys);
    let next = 0;
    const ordered = [...new Set([...appOrderKeys.value, ...keys])].map(item => visible.has(item) ? keys[next++]! : item);
    return changeLauncher({ type: "order", keys: ordered });
  }
  function togglePinnedApp(app: AppDefinition) {
    return changeLauncher({ type: "pin", key: app.key, pinned: !pinnedAppKeys.value.has(app.key) });
  }
  function appIsPinned(app: AppDefinition) { return pinnedAppKeys.value.has(app.key); }
  function loadApps(projectId = activeProjectId.value): Promise<void> {
    if (!projectId) { apps.value = []; return Promise.resolve(); }
    const existing = appCatalogInFlight.get(projectId);
    if (existing?.revision === projectRevision) return existing.promise;
    const request = (appCatalogRequest.get(projectId) ?? 0) + 1;
    const preference = launcherState(projectId), preferenceRevision = preference.revision;
    if (preference.pending.length && !preference.retry) void saveLauncher(projectId, preference);
    clearTimeout(catalogRetry);
    appCatalogRequest.set(projectId, request);
    const loading = (async () => {
      try {
        const response = await fetch(`/api/apps/catalog?projectId=${encodeURIComponent(projectId)}`, { signal: AbortSignal.timeout(30_000) });
        const data = await response.json() as { apps?: AppDefinition[]; launcher?: AppLauncherPreferences; launcherError?: string; error?: string };
        if (!response.ok) throw new Error(data.error ?? `HTTP ${response.status}`);
        if (disposed || projectId !== activeProjectId.value || request !== appCatalogRequest.get(projectId)) return;
        const previous = apps.value;
        apps.value = data.apps ?? [];
        if (data.launcher && !preference.pending.length && preference.revision === preferenceRevision) {
          preference.value = data.launcher; preference.error = ""; preference.revision++;
          showLauncher(projectId, preference);
        } else if (data.launcherError && !preference.pending.length && preference.revision === preferenceRevision) {
          preference.error = `常用应用设置读取失败：${data.launcherError}`;
          showLauncher(projectId, preference);
        }
        options.onCatalogLoaded?.(previous);
        appCatalogError.value = ""; catalogRetryCount = 0;
        for (const tab of appTabs.value) {
          const current = apps.value.find((item) => item.key === tab.definition.key);
          if (current && current.enabled && current.available && current.key === tab.definition.key) {
            tab.definition = current;
          } else if (!current || !current.enabled || !current.available || JSON.stringify(current) !== JSON.stringify(tab.definition)) {
            tab.unavailable = true;
          }
        }
      } catch (error) {
        if (disposed || projectId !== activeProjectId.value || request !== appCatalogRequest.get(projectId)) return;
        // Keep the last successful catalog through a temporary network failure.
        appCatalogError.value = error instanceof Error ? error.message : String(error);
        if (catalogRetryCount < 3) {
          const revision = projectRevision;
          catalogRetry = setTimeout(() => {
            if (!disposed && revision === projectRevision && projectId === activeProjectId.value) void loadApps(projectId);
          }, 1000 * 2 ** catalogRetryCount++);
        }
      }
    })();
    appCatalogInFlight.set(projectId, { revision: projectRevision, promise: loading });
    void loading.finally(() => {
      if (appCatalogInFlight.get(projectId)?.promise === loading) appCatalogInFlight.delete(projectId);
    });
    return loading;
  }
  async function openApp(app: AppDefinition): Promise<boolean> {
    if (disposed || !app.available || !app.enabled || !activeProjectId.value) return false;
    appError.value = "";
    const existing = appTabs.value.find((item) => item.definition.key === app.key);
    if (existing) {
      if (existing.unavailable || !existing.connection || existing.transition) {
        appError.value = "应用尚未就绪，请重载后再试";
        return false;
      }
      activeAppKey.value = app.key; options.onActivate();
      return true;
    }
    const projectId = activeProjectId.value;
    const revision = projectRevision;
    const pendingKey = `${revision}:${app.key}`;
    const pending = openingApps.get(pendingKey);
    if (pending) return pending;
    openingAppKey.value = app.key;
    options.onOpenStarted?.();
    const opening = (async (): Promise<boolean> => { try {
      const response = await fetch("/api/apps/open", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, key: app.key, includeStartup: true }), signal: AbortSignal.timeout(30_000) });
      const data = await response.json() as AppConnection & { error?: string };
      if (!response.ok || data.error) throw new Error(data.error ?? `HTTP ${response.status}`);
      if (disposed || projectId !== activeProjectId.value || revision !== projectRevision) {
        await releaseAppConnection(data); return false;
      }
      appTabs.value = [...appTabs.value, { id: data.token, definition: data.definition, connection: data, viewRevision: 0,
        mobileDisplayMode: data.definition.presentation?.mobile === "mobile-immersive" ? "fullscreen" : "inline" }];
      activeAppKey.value = app.key;
      options.onActivate();
      return true;
    } catch (error) {
      if (disposed || projectId !== activeProjectId.value || revision !== projectRevision) return false;
      appError.value = error instanceof Error ? error.message : String(error);
      options.onOpenFailed?.();
      return false;
    } finally {
      openingApps.delete(pendingKey);
      if (openingAppKey.value === app.key) openingAppKey.value = "";
    } })();
    openingApps.set(pendingKey, opening);
    return opening;
  }
  async function releaseAppConnection(connection: AppConnection) {
    await fetch("/api/apps/close", { method: "POST", headers: { "Content-Type": "application/json", "x-pinory-app-connection": connection.token }, body: JSON.stringify({ keepWarm: true }), keepalive: true, signal: AbortSignal.timeout(10_000) }).catch(() => {});
  }
  async function closeApp(key: string, discard = false) {
    const tab = appTabs.value.find((item) => item.definition.key === key);
    if (!tab) return;
    if (appDirty.value[tab.id] && !discard) { appConfirmAction.value = "close"; closeConfirmAppKey.value = key; return; }
    for (const delivery of [...(tab.fileDeliveries ?? [])]) delivery.complete(new Error("目标应用已关闭，文件未交付"));
    if (closeConfirmAppKey.value === key) closeConfirmAppKey.value = "";
    delete appDirty.value[tab.id];
    localErrors.delete(tab.id);
    const index = appTabs.value.findIndex((item) => item.definition.key === key);
    if (index < 0) return;
    const next = appTabs.value.filter((item) => item.definition.key !== key);
    appTabs.value = next;
    if (activeAppKey.value === key) activeAppKey.value = next[Math.min(index, next.length - 1)]?.definition.key ?? "";
    if (!next.length) options.onEmpty();
    if (tab.connection) await releaseAppConnection(tab.connection);
  }
  function setMobileDisplayMode(key: string, mode: "inline" | "fullscreen"): "inline" | "fullscreen" {
    const tab = appTabs.value.find(item => item.definition.key === key);
    if (!tab) return "inline";
    if (mode === "fullscreen" && tab.definition.presentation?.mobile !== "mobile-immersive") return "inline";
    tab.mobileDisplayMode = mode;
    return mode;
  }
  function handleAppInvalidated(connection: AppConnection, message: string) {
    if (!appConnections.value.some(item => item.token === connection.token)) return;
    const tab = appTabs.value.find(item => item.connection?.token === connection.token);
    if (tab) {
      tab.unavailable = true;
      for (const delivery of [...(tab.fileDeliveries ?? [])]) delivery.complete(new Error("目标应用连接已失效，文件接收结果尚未确认"));
      if (tab.transition) return;
      localErrors.set(tab.id, message);
    }
  }

  function replaceAppConnection(previous: AppConnection, replacement: AppConnection): boolean {
    const tab = appTabs.value.find(item => item.connection?.token === previous.token);
    if (disposed || !tab || tab.transition || tab.definition.key !== replacement.definition.key) {
      void releaseAppConnection(replacement);
      return false;
    }
    tab.connection = replacement;
    tab.definition = replacement.definition;
    tab.unavailable = false;
    localErrors.delete(tab.id);
    void releaseAppConnection(previous);
    return true;
  }

  async function requestConnection(projectId: string, key: string): Promise<AppConnection> {
    const response = await fetch("/api/apps/open", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ projectId, key, includeStartup: true }), signal: AbortSignal.timeout(30_000) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error ?? `HTTP ${response.status}`);
    return data;
  }
  async function appRequest(connection: AppConnection, route: string, body: unknown = {}) {
    const response = await fetch(`/api/apps/${route}`, { method: "POST", headers: { "Content-Type": "application/json", "x-pinory-app-connection": connection.token }, body: JSON.stringify(body), signal: AbortSignal.timeout(route === "reload" ? 120_000 : 30_000) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error ?? `HTTP ${response.status}`);
    return data;
  }
  async function changeAppView(action: "refresh" | "reload", discard = false) {
    const tab = activeAppTab.value;
    if (!tab || appBusy.value) return;
    if (appDirty.value[tab.id] && !discard) { appConfirmAction.value = action; closeConfirmAppKey.value = tab.definition.key; return; }
    closeConfirmAppKey.value = "";
    const revision = projectRevision, projectId = activeProjectId.value, previous = tab.connection;
    const current = () => !disposed && revision === projectRevision && appTabs.value.some(item => item.id === tab.id);
    let temporary: AppConnection | undefined, replacement: AppConnection | undefined;
    appBusy.value = true; appError.value = "";
    for (const delivery of [...(tab.fileDeliveries ?? [])]) delivery.complete(new Error("目标应用正在重载，文件接收结果尚未确认"));
    tab.operationError = undefined; tab.transition = action;
    try {
      if (action === "reload") {
        const connection = !tab.unavailable && previous ? previous : (temporary = await requestConnection(projectId, tab.definition.key));
        if (!current()) return;
        await appRequest(connection, "reload", { discardDirty: discard });
      }
      if (!current()) return;
      replacement = await requestConnection(projectId, tab.definition.key);
      if (!current()) return;
      tab.connection = replacement; tab.definition = replacement.definition; tab.unavailable = false;
      tab.viewRevision = (tab.viewRevision ?? 0) + 1;
      delete appDirty.value[tab.id]; localErrors.delete(tab.id);
      replacement = undefined;
      if (previous) await releaseAppConnection(previous);
    } catch (error) {
      if (current()) { appError.value = error instanceof Error ? error.message : String(error); tab.operationError = appError.value; localErrors.set(tab.id, appError.value); }
    } finally {
      if (temporary) await releaseAppConnection(temporary);
      if (replacement) await releaseAppConnection(replacement);
      tab.transition = undefined;
      appBusy.value = false;
    }
  }
  async function confirmAppAction() {
    const key = closeConfirmAppKey.value, action = appConfirmAction.value;
    if (action === "close") await closeApp(key, true);
    else { activeAppKey.value = key; await changeAppView(action, true); }
  }
  async function showAppDetails(message?: string, key = activeAppKey.value) {
    const tab = appTabs.value.find(item => item.definition.key === key); if (!tab) return;
    if (message) localErrors.set(tab.id, message);
    const details: Record<string, unknown> = {
      label: tab.definition.label, description: tab.definition.description,
      packageId: tab.definition.packageId, packageVersion: tab.definition.packageVersion,
      status: tab.transition ? (tab.transition === "reload" ? "正在重新载入" : "正在刷新界面")
        : tab.unavailable ? "需要重新连接" : tab.operationError ? "操作未完成" : "运行中",
      unavailable: tab.unavailable, error: localErrors.get(tab.id),
    };
    appDetails.value = details;
    try {
      if (!tab.connection || tab.unavailable) throw new Error("连接已失效，刷新界面后可查看运行记录");
      const data = await appRequest(tab.connection, "diagnostics");
      if (appDetails.value === details) appDetails.value = { ...details, ...data };
    } catch (error) { if (appDetails.value === details) appDetails.value = { ...details, detailError: error instanceof Error ? error.message : String(error) }; }
  }
  function showAppErrorDetails() { appDetails.value = { error: appCatalogError.value || appPreferencesError.value || appError.value }; }

  async function deliverFile(app: AppDefinition, handoffId: string, signal: AbortSignal, document?: import("../../shared/apps.ts").AppFileDelivery["document"]) {
    const revision = projectRevision;
    signal.throwIfAborted();
    if (!await openApp(app) || revision !== projectRevision) throw new Error(appError.value || "无法打开目标应用");
    signal.throwIfAborted();
    const tab = appTabs.value.find(item => item.definition.key === app.key);
    if (!tab?.connection || tab.unavailable) throw new Error("目标应用不可用");
    await new Promise<void>((resolve, reject) => {
      const controller = new AbortController();
      let settled = false;
      const delivery = { handoffId, document, signal: controller.signal, complete(error?: Error) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal.removeEventListener("abort", abort);
        tab.fileDeliveries = tab.fileDeliveries?.filter(item => item.handoffId !== handoffId);
        if (error) { controller.abort(error); reject(error); } else resolve();
      } };
      const abort = () => delivery.complete(new Error("文件分享已取消，接收结果尚未确认"));
      const timer = setTimeout(() => delivery.complete(new Error("目标应用接收超时，请重试")), 60_000);
      signal.addEventListener("abort", abort, { once: true });
      tab.fileDeliveries = [...(tab.fileDeliveries ?? []), delivery];
    });
  }
  async function navigateApp(app: AppDefinition, navigation?: AppNavigation) {
    const revision = projectRevision;
    if (!await openApp(app) || disposed || revision !== projectRevision || !navigation) return false;
    const tab = appTabs.value.find(item => item.definition.key === app.key);
    if (!tab) return false;
    tab.navigation = { ...navigation, revision: (tab.navigation?.revision ?? 0) + 1 };
    return true;
  }
  return { deliverFile, navigateApp, apps, appTabs, appConnections, activeAppKey, activeAppTab, appError, appCatalogError, appPreferencesError, isAppsExpanded, isAllAppsOpen, appListView, toggleAppListView, appDirty, closeConfirmAppKey, appConfirmAction, appBusy, openingAppKey, appDetails, changeAppView, confirmAppAction, showAppDetails, showAppErrorDetails, availableApps, pinnedAppKeys, pinnedApps, togglePinnedApp, appIsPinned, reorderApps, loadApps, openApp, closeApp, setMobileDisplayMode, handleAppInvalidated, replaceAppConnection };
}
