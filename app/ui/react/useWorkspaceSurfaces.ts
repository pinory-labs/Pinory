import { useLayoutEffect, useMemo, useState } from "react";
import type { AppDefinition, AppWorkspaceTab } from "../../shared/apps";
import type { WorkspaceView } from "../app/workspace-controller";
import type { SettingsPageKey } from "../app/types";
import { useWorkspaceDesktopWindows } from "./useWorkspaceDesktopWindows";

export const agentWindowId = "system:agent";
export const settingsWindowId = "system:settings";
export const auxiliarySurfaceId = "system:auxiliary";
export const appWindowId = (tab: AppWorkspaceTab) => `app:${tab.id}`;

/** A theme can place a surface; the same system entry points open it everywhere. */
export function useWorkspaceSurfaces(v: WorkspaceView, floating: boolean, scope: string, chatDocked: boolean) {
  const [agentScope, setAgentScope] = useState<string>();
  const agentOpen = agentScope === scope;
  const settingsPage = v.activeSettingsPage;
  const tabs = v.appTabs;
  const previews=v.previews.tabs;
  const appIds = useMemo(() => [...tabs.map(appWindowId),...previews.filter(p=>p.placement==="workspace").map(p=>p.id)], [tabs,previews]);
  const registered = useMemo(() => [auxiliarySurfaceId, agentWindowId, settingsWindowId, ...appIds], [appIds]);
  const open = [...appIds, ...(agentOpen && !chatDocked ? [agentWindowId] : []), ...(settingsPage ? [settingsWindowId] : [])];
  const windows = useWorkspaceDesktopWindows(scope, registered, open);
  const raise = windows.raise;
  const activeApp = v.activeAppTab;
  const activeAppId = activeApp ? appWindowId(activeApp) : undefined;
  useLayoutEffect(() => {
    if (floating && activeAppId) raise(activeAppId);
  }, [floating, activeAppId, raise]);
  useLayoutEffect(() => {
    if (floating && settingsPage) raise(settingsWindowId);
  }, [floating, settingsPage, raise]);
  return {
    windows,
    agentOpen,
    showAgent() {
      if (!floating) return;
      setAgentScope(scope);
      raise(agentWindowId);
    },
    closeAgent() { setAgentScope(undefined); },
    openApp(app: AppDefinition) {
      const existing = floating && tabs.find(tab => tab.definition.key === app.key);
      if (existing) raise(appWindowId(existing));
      return v.openApp(app);
    },
    openSettings(page?: SettingsPageKey) {
      if (!page) {
        if (floating && settingsPage) raise(settingsWindowId);
        else return v.openSettings();
      } else {
        return v.openSettingsPage(page).then(opened => { if (opened && floating) raise(settingsWindowId); return opened; });
      }
    },
  };
}
