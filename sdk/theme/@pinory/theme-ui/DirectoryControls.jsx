import { useEffect, useRef, useSyncExternalStore } from "react";
import { LayoutGrid } from "lucide-react";
import { sdk } from "./react.jsx";

function LauncherIcon({ appKey }) {
  const source = useSyncExternalStore(sdk.subscribe, () => appKey ? sdk.image(`icon:${appKey}`) : undefined);
  return <span className="app-icon" aria-hidden="true">{source ? <img src={source} alt="" draggable={false}/> : <LayoutGrid/>}</span>;
}

export function DirectoryBrand() {
  const source = useSyncExternalStore(sdk.subscribe, () => sdk.image("brand"));
  return source ? <img className="brand-mark" src={source} alt="" draggable={false}/> : null;
}

export function useDirectoryMenus(menu) {
  const settings = useRef(null);
  useEffect(() => {
    const dismiss = event => {
      if (!event.target.closest?.(".project-picker-section") && menu) sdk.directory.dismiss();
      if (settings.current && !settings.current.contains(event.target)) settings.current.open = false;
    };
    const fromHost = (_snapshot, event) => {
      if (event.type === "focus" && event.id !== "directory-menu" && settings.current) settings.current.open = false;
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("focusin", dismiss);
    const stop = sdk.subscribe(fromHost);
    return () => {
      stop();
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("focusin", dismiss);
    };
  }, [menu]);
  return settings;
}

export function directoryControls(snapshot) {
  const data = snapshot.directoryControls;
  if (!data) return undefined;
  const list = data.sessions ?? { items: [], pinned: [] };
  const text = (key, args) => (data.labels[key] ?? key).replace(/\{(\w+)\}/g, (part, name) => args?.[name] ?? part);
  const app = snapshot.launcher ?? { expanded: false, all: false, view: "list" };
  const system = snapshot.system;
  return {
    text,
    sidebar: {
      text, open: true, backdropVisible: false, mobile: snapshot.narrow,
      brandName: system?.brand ?? "Pinory", expanded: app.expanded,
      canRefresh: !!system?.canRefresh, refreshing: !!system?.refreshing, refreshDone: !!system?.refreshed,
      securityPendingCount: system?.approvals ?? 0,
      pages: snapshot.settingsNavigation.pages.filter(page => !["modelManager", "skillManager"].includes(page.id))
        .map(page => ({ ...page, open: () => sdk.settings.open(page.id) })),
      onBrandSettings: () => sdk.settings.open(), onCreateSession: () => sdk.sessions.create(),
      onRefresh: sdk.system.refresh, onCloseSidebar: () => sdk.views.close("directory"),
      onOpenModelManager: () => sdk.settings.open("modelManager"), onOpenExtensionManager: () => sdk.settings.open("skillManager"),
    },
    agents: {
      text, projectId: snapshot.projects.find(project => project.active)?.id ?? "", projectName: data.project,
      loading: data.agentsLoading, showProjects: data.canOpenProjectMenu, mobile: snapshot.narrow, openMenu: data.menu,
      showAgentMenu: data.canOpenAgentMenu,
      entries: snapshot.agents.map(agent => ({ key: agent.id, name: agent.name, description: agent.description,
        bot: agent.kind === "agent" ? undefined : { kind: agent.kind } })),
      activeKey: snapshot.agents.find(agent => agent.active)?.id ?? "",
      onOpenMenu: sdk.directory.menu, onSelect: sdk.directory.selectAgent,
    },
    conversations: {
      text, sessions: list.items, pinnedSessions: list.pinned, activeSessionId: list.active,
      describe: row => row.description, hasSessionChildren: row => row.collapsible,
      collapsedSessionIds: Object.fromEntries(list.items.filter(row => row.collapsed).map(row => [row.id, true])),
      loading: list.loading, moreLoading: list.loadingMore, loadMore: list.more ? sdk.directory.append : undefined,
      error: list.failed ? text("botSessionsFailed") : undefined,
      pinError: list.pinFailed ? text("personalLayoutSaveFailed") : undefined,
      notice: list.cleanupPending ? text("botSessionCleanupPending") : undefined,
      onSelect: sdk.sessions.select, onToggleCollapsed: sdk.directory.collapseSession,
      onTogglePin: list.canPin ? sdk.directory.pinSession : undefined,
      editing: list.canDelete ? { deletingSessionId: list.deleting, renamingSessionId: list.renaming,
        onStartRename: list.canRename ? row => sdk.directory.editSession(row.id, "rename") : undefined,
        onStartDelete: id => sdk.directory.editSession(id, "delete") } : undefined,
    },
    apps: {
      text, icon: LauncherIcon, apps: data.apps, pinnedKeys: new Set(snapshot.apps.filter(item => item.pinned).map(item => item.id)),
      activeKey: data.activeApp, openingKey: data.openingApp, view: app.view, expanded: app.expanded, all: app.all,
      error: app.error, catalogError: app.error === "catalog", preferencesError: app.error === "preferences",
      onOpen: item => sdk.apps.open(item.key), onTogglePin: item => sdk.apps.pin(item.key), onReorder: sdk.apps.reorder,
      onToggleExpanded: () => sdk.apps.expand(!app.expanded), onExpand: () => { if (!app.expanded) sdk.apps.expand(true); },
      onToggleView: () => sdk.apps.view(app.view === "list" ? "icons" : "list"),
      onToggleAll: () => sdk.apps.showAll(!app.all), onDetails: sdk.apps.errors,
    },
  };
}
