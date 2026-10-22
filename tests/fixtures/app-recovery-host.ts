import { createApp, h, ref } from "vue";
import WorkspaceAppView from "../../app/ui/components/WorkspaceAppView.vue";
import { useAppWorkspace } from "../../app/ui/app/app-workspace.ts";
import "../../app/ui/styles.css";

createApp({ setup() {
  const projectId = ref("test");
  const workspace = useAppWorkspace({ projectId, onActivate() {}, onEmpty() {} });
  (window as any).recoveryHost = {
    workspace,
    async open(key: string) {
      await workspace.loadApps();
      const app = workspace.apps.value.find(app => app.key === key)!;
      if (!await workspace.openApp(app)) throw new Error(workspace.appError.value);
      return workspace.activeAppTab.value!.connection;
    },
    snapshot() { return workspace.appTabs.value.map(tab => ({ id: tab.id, connection: tab.connection, dirty: workspace.appDirty.value[tab.id], revision: tab.viewRevision })); },
    close(key: string) { return workspace.closeApp(key, true); }
  };
  return () => h("div", workspace.appTabs.value.map(tab => h(WorkspaceAppView, {
    key: tab.id, tab, projectId: "test", projectPath: "", refreshKey: 0,
    dark: false, active: true, mobile: false, mobileImmersive: false, overlayOpen: false, menuOpen: false,
    dirty: workspace.appDirty.value[tab.id] === true,
    requestDisplayMode: async () => "inline" as const,
    onDirty: (dirty: boolean) => { workspace.appDirty.value[tab.id] = dirty; },
    onInvalidated: message => workspace.handleAppInvalidated(tab.connection!, message),
    onConnectionRecovered: workspace.replaceAppConnection,
    style: { height: "360px", width: "100%" }
  })));
} }).mount("#root");
