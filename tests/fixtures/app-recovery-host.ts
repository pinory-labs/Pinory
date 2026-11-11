import { createElement, StrictMode, useSyncExternalStore, useState, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { ReactAppHost } from "../../app/ui/react/ReactAppHost";
import { AppWorkspaceController } from "../../app/ui/app/app-workspace-controller";
import "../../app/ui/styles.css";

const workspace = new AppWorkspaceController({ projectId: "test", onActivate() {}, onEmpty() {} });

function RecoveryHost() {
  const state = useSyncExternalStore(workspace.subscribe, workspace.getSnapshot);
  const [agentId, setAgentId] = useState("agent-one");
  useEffect(() => { Object.assign((window as any).recoveryHost, { selectAgent: setAgentId }); }, []);
  return createElement("div", null, state.appTabs.map(tab => {
      if (!tab.connection) return null;
      return createElement("div", { key: `${tab.id}:${tab.viewRevision}`, style: { height: "360px", width: "100%" } },
        createElement(ReactAppHost, {
          connection: tab.connection, projectId: "test", projectPath: "", refreshKey: 0, agentId, sessionId: "same-session",
          dark: false, active: true, platform: "desktop", presentation: tab.definition.presentation,
          runtime: tab.definition.runtime, dirty: state.appDirty[tab.id] === true,
          onDirty: (dirty: boolean) => workspace.setAppDirty(tab.id, dirty),
          onInvalidated: (message: string) => workspace.handleAppInvalidated(tab.connection!, message),
          onConnectionRecovered: workspace.replaceAppConnection,
          onDetails: (message?: string) => { if (message) console.error("ReactAppHost detail:", message); },
        }),
      );
    }));
}
Object.assign(window, { recoveryHost: {
    workspace,
    async open(key: string) {
      await workspace.loadApps();
      const app = workspace.getSnapshot().apps.find(app => app.key === key)!;
      if (!await workspace.openApp(app)) throw new Error(workspace.getSnapshot().appError);
      return workspace.getSnapshot().activeAppTab!.connection;
    },
    snapshot() { return workspace.getSnapshot().appTabs.map(tab => ({ id: tab.id, connection: tab.connection, dirty: workspace.getSnapshot().appDirty[tab.id], revision: tab.viewRevision })); },
    close(key: string) { return workspace.closeApp(key, true); }
} });
window.addEventListener("pagehide", () => workspace.dispose(), { once: true });
createRoot(document.querySelector("#root")!).render(createElement(StrictMode, null, createElement(RecoveryHost)));
