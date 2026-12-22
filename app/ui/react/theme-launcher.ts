import type { WorkspaceView } from "../app/workspace-controller";
import type { WorkspaceNavigationModel } from "./WorkspaceFrontend";

/** Catalog entries and running windows have different lifetimes and identifiers. */
export class ThemeLauncher {
  readonly artwork = new Map<string,string>();
  private readonly v: WorkspaceView;
  private readonly nav: WorkspaceNavigationModel;
  private readonly enabled: boolean;

  constructor(v: WorkspaceView, nav: WorkspaceNavigationModel, enabled: boolean) {
    this.v=v;
    this.nav=nav;
    this.enabled=enabled;
  }

  private get failure() {
    const {v}=this;
    return v.appCatalogError ? "catalog" : v.appPreferencesError ? "preferences" : v.appError ? "app" : undefined;
  }

  private actions(tab: WorkspaceView["appTabs"][number]): Parameters<WorkspaceView["platformMenuAction"]>[0][] {
    if (!this.enabled || this.v.appBusy) return [];
    return tab.connection ? ["details","refresh","reload","install"] : ["details","refresh","reload"];
  }

  async window(command:"select"|"close"|"action",id:string,requested?:unknown) {
    const {v}=this;
    const tab=v.appTabs.find(item=>`app:${item.id}`===id);
    if (!tab) return false;
    if (command==="close") {
      await v.closeApp(tab.definition.key);
      return true;
    }
    const action=command==="action" ? this.actions(tab).find(name=>name===requested) : undefined;
    if (command==="action" && !action) return false;
    v.activeAppKey=tab.definition.key;
    if (action) await v.platformMenuAction(action);
    return true;
  }

  snapshot() {
    const {v,nav,enabled}=this;
    const running = new Set(v.appTabs.map(tab=>tab.definition.key));
    const apps = enabled ? nav.applications.available.map(app => {
      if (app.iconRevision) this.artwork.set(`icon:${app.key}`, `/api/apps/icon?${new URLSearchParams({
        projectId:v.activeProjectId, key:app.key, v:app.iconRevision,
      })}`);
      return { id:app.key, name:app.label, packageName:app.packageName, version:app.packageVersion,
        pinned:v.pinnedAppKeys.has(app.key), loading:app.key===v.openingAppKey, running:running.has(app.key) };
    }) : [];
    const tabs = v.appTabs.map(tab => ({
      id:`app:${tab.id}`, app:tab.definition.key, name:tab.definition.label, dirty:!!v.appDirty[tab.id],
      active:v.activeAppKey===tab.definition.key && !v.previews.workspace, actions:this.actions(tab),
      transition:tab.transition, failed:!!(tab.startupError || tab.unavailable || tab.operationError),
    }));
    const launcher = enabled ? { view:v.appListView, expanded:v.isAppsExpanded, all:v.isAllAppsOpen,
      busy:v.appBusy, error:this.failure } : undefined;
    return { apps, tabs, launcher };
  }

  async invoke(command:string, id:string, options:Record<string,unknown>) {
    if (!this.enabled) return false;
    const {v,nav}=this;
    const apps=nav.applications.available;
    switch (command) {
      case "app": case "pin": case "app.move": {
        const app=apps.find(item=>item.key===id);
        if (!app) return false;
        if (command==="app") return nav.openApp(app);
        if (command==="pin") {
          const previous=v.pinnedAppKeys.has(id);
          await v.togglePinnedApp(app);
          return previous!==v.pinnedAppKeys.has(id);
        }
        const target=apps.find(item=>item.key===options.target);
        if (!target || target.key===id) return false;
        await v.reorderApps(id,target.key);
        return true;
      }
      case "app.view":
        if (id!=="list" && id!=="icons") return false;
        if (v.appListView!==id) await v.toggleAppListView();
        return true;
      case "app.expand":
        if (typeof options.expanded!=="boolean") return false;
        v.isAppsExpanded=options.expanded;
        return true;
      case "app.all":
        if (typeof options.all!=="boolean") return false;
        v.isAllAppsOpen=options.all;
        v.isAppsExpanded=true;
        return true;
      case "app.errors":
        if (!this.failure) return false;
        v.showAppErrorDetails();
        return true;
      case "app.select": return this.window("select",id);
      case "app.close": return this.window("close",id);
      case "app.action": return this.window("action",id,options.action);
      default: return false;
    }
  }
}
