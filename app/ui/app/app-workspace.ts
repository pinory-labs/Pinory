import { computed, onScopeDispose, ref, watch, type Ref } from "vue";
import type { AppWorkspaceTab } from "../../shared/apps";
import type { AppConnection, AppDefinition, AppSnapshot } from "./types";

/** Own the App catalog, tabs and connection lifetimes independently of chat state. */
export function useAppWorkspace(options: {
  projectId: Ref<string>; onActivate: () => void; onEmpty: () => void; onCatalogLoaded?: () => void;
}) {
  const activeProjectId = options.projectId;
  const apps = ref<AppDefinition[]>([]);
  let disposed = false;
  const appTabs = ref<AppWorkspaceTab[]>([]);
  const appConnections = computed(() => appTabs.value.flatMap(tab => tab.connection ? [tab.connection] : []));
  const activeAppKey = ref("");
  const appError = ref("");
  const isAppsExpanded = ref(true);
  const isAllAppsOpen = ref(false);
  const appListView = ref<"list" | "icons">((() => {
    try { return window.localStorage.getItem("pinory.apps.view") === "icons" ? "icons" : "list"; }
    catch { return "list"; }
  })());
  function toggleAppListView() {
    appListView.value = appListView.value === "list" ? "icons" : "list";
    try { window.localStorage.setItem("pinory.apps.view", appListView.value); } catch { /* Storage may be unavailable. */ }
  }
  const appDirty = ref<Record<string, boolean>>({});
  const closeConfirmAppKey = ref("");
  const pinnedAppsRevision = ref(0);
  const openingApps = new Map<string, Promise<void>>();
  let projectRevision = 0;
  let appCatalogRequest = 0;

  const activeAppTab = computed(() => appTabs.value.find(tab => tab.definition.key === activeAppKey.value) ?? null);
  watch(activeProjectId, projectId => {
  projectRevision++;
  for (const tab of [...appTabs.value]) void closeApp(tab.definition.key, true);
  closeConfirmAppKey.value = "";
  apps.value = [];
  void loadApps(projectId);
  }, { flush: "sync" });
  onScopeDispose(() => {
  disposed = true;
  projectRevision++;
  for (const tab of [...appTabs.value]) void closeApp(tab.definition.key, true);
  });
  const availableApps = computed(() => apps.value.filter((item) => item.available && item.enabled));
  const pinnedAppKeys = computed(() => {
    void pinnedAppsRevision.value;
    if (!activeProjectId.value || typeof window === "undefined") return new Set<string>();
    try {
      const stored = window.localStorage.getItem(`pinory.pinnedApps.${activeProjectId.value}`);
      const raw = stored === null ? apps.value.filter(app => app.renderer === "files").map(app => app.key) : JSON.parse(stored);
      return new Set(Array.isArray(raw) ? raw.filter((item): item is string => typeof item === "string") : []);
    } catch { return new Set<string>(); }
  });
  const pinnedApps = computed(() => availableApps.value.filter((item) => pinnedAppKeys.value.has(item.key)));
  function savePinnedAppKeys(keys: Set<string>) {
    if (!activeProjectId.value || typeof window === "undefined") return;
    try { window.localStorage.setItem(`pinory.pinnedApps.${activeProjectId.value}`, JSON.stringify([...keys])); } catch { /* Preferences may be unavailable. */ }
    pinnedAppsRevision.value++;
  }
  function togglePinnedApp(app: AppDefinition) {
    const keys = new Set(pinnedAppKeys.value);
    if (keys.has(app.key)) keys.delete(app.key); else keys.add(app.key);
    savePinnedAppKeys(keys);
  }
  function appIsPinned(app: AppDefinition) { return pinnedAppKeys.value.has(app.key); }
  async function loadApps(projectId = activeProjectId.value) {
    const request = ++appCatalogRequest;
    if (!projectId) { apps.value = []; return; }
    try {
      const response = await fetch(`/api/apps/catalog?projectId=${encodeURIComponent(projectId)}`);
      const data = await response.json() as { apps?: AppDefinition[]; error?: string };
      if (!response.ok) throw new Error(data.error ?? `HTTP ${response.status}`);
      if (disposed || projectId !== activeProjectId.value || request !== appCatalogRequest) return;
      apps.value = data.apps ?? [];
      options.onCatalogLoaded?.();
      appError.value = "";
      for (const tab of appTabs.value) {
        const current = apps.value.find((item) => item.key === tab.definition.key);
        if (current?.renderer === "files" && tab.definition.renderer === "files" && current.enabled && current.available) {
          tab.definition = current;
        } else if (!current || !current.enabled || !current.available || JSON.stringify(current) !== JSON.stringify(tab.definition)) {
          void closeApp(tab.definition.key, true);
        }
      }
    } catch (error) {
      if (disposed || projectId !== activeProjectId.value || request !== appCatalogRequest) return;
      apps.value = [];
      appError.value = error instanceof Error ? error.message : String(error);
    }
  }
  async function openApp(app: AppDefinition) {
    if (disposed || !app.available || !app.enabled || !activeProjectId.value) return;
    appError.value = "";
    const existing = appTabs.value.find((item) => item.definition.key === app.key);
    if (existing) {
      activeAppKey.value = app.key; options.onActivate();
      return;
    }
    const projectId = activeProjectId.value;
    const revision = projectRevision;
    const pendingKey = `${revision}:${app.key}`;
    const pending = openingApps.get(pendingKey);
    if (pending) return pending;
    const opening = (async () => { try {
      const response = await fetch("/api/apps/open", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, key: app.key }) });
      const data = await response.json() as AppConnection & { error?: string };
      if (!response.ok || data.error) throw new Error(data.error ?? `HTTP ${response.status}`);
      if (disposed || projectId !== activeProjectId.value || revision !== projectRevision) {
        await releaseAppConnection(data); return;
      }
      appTabs.value = [...appTabs.value, { id: data.token, definition: data.definition, connection: data }];
      activeAppKey.value = app.key;
      options.onActivate();
    } catch (error) {
      if (disposed || projectId !== activeProjectId.value || revision !== projectRevision) return;
      appError.value = error instanceof Error ? error.message : String(error);
    } finally { openingApps.delete(pendingKey); } })();
    openingApps.set(pendingKey, opening);
    return opening;
  }
  async function releaseAppConnection(connection: AppConnection) {
    await fetch("/api/apps/close", { method: "POST", headers: { "Content-Type": "application/json", "x-pinory-app-connection": connection.token }, body: "{}", keepalive: true }).catch(() => {});
  }
  async function closeApp(key: string, discard = false) {
    const tab = appTabs.value.find((item) => item.definition.key === key);
    if (!tab) return;
    if (appDirty.value[tab.id] && !discard) { closeConfirmAppKey.value = key; return; }
    if (closeConfirmAppKey.value === key) closeConfirmAppKey.value = "";
    delete appDirty.value[tab.id];
    const index = appTabs.value.findIndex((item) => item.definition.key === key);
    if (index < 0) return;
    const next = appTabs.value.filter((item) => item.definition.key !== key);
    appTabs.value = next;
    if (activeAppKey.value === key) activeAppKey.value = next[Math.min(index, next.length - 1)]?.definition.key ?? "";
    if (!next.length) options.onEmpty();
    if (tab.connection) await releaseAppConnection(tab.connection);
  }
  function handleAppChanged(connection: AppConnection, snapshot: AppSnapshot) {
    appTabs.value = appTabs.value.map(tab => tab.connection?.token === connection.token && snapshot.revision >= tab.connection.snapshot.revision
      ? { ...tab, connection: { ...tab.connection, snapshot } } : tab);
  }
  function handleAppInvalidated(connection: AppConnection, message: string) {
    if (!appConnections.value.some(item => item.token === connection.token)) return;
    appError.value = message;
    void closeApp(connection.definition.key, true);
  }

  async function navigateApp(app: AppDefinition, navigation?: { path: string; type: "file" | "folder" }) {
    const revision = projectRevision;
    await openApp(app);
    if (disposed || revision !== projectRevision || !navigation) return;
    const tab = appTabs.value.find(item => item.definition.key === app.key);
    if (tab) tab.navigation = { ...navigation, revision: (tab.navigation?.revision ?? 0) + 1 };
  }
  return { navigateApp, apps, appTabs, appConnections, activeAppKey, activeAppTab, appError, isAppsExpanded, isAllAppsOpen, appListView, toggleAppListView, appDirty, closeConfirmAppKey, availableApps, pinnedAppKeys, pinnedApps, togglePinnedApp, appIsPinned, loadApps, openApp, closeApp, handleAppChanged, handleAppInvalidated };
}
