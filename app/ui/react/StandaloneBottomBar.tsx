import type { AppDefinition } from "../app/types";
import { useLayoutEffect, useRef } from "react";
import { observeLayout } from "../app/observe-layout";
import type { WorkspaceViewPanel, WorkspaceViews } from "../../../resources/extension-runtime/workspace-theme-views";
import { workspaceAppRecord, type ToggleWorkspaceAppPin } from "./workspace-theme-apps";
import { WorkspaceThemeView, type ThemeViewRecord } from "./WorkspaceThemeView";
import { useUiText } from "../app/interface-messages";
import { useThemeText } from "./workspace-theme-text";

export type StandaloneBottomBarProps = {
  views: WorkspaceViews;
  panel: WorkspaceViewPanel;
  apps: readonly AppDefinition[];
  availableApps: readonly AppDefinition[];
  pinnedKeys: ReadonlySet<string>;
  onTogglePin: ToggleWorkspaceAppPin;
  activeApp?: AppDefinition;
  activeKey: string;
  sidebarOpen: boolean;
  showClose: boolean;
  closeLabel?: string;
  showChat: boolean;
  chatOpen: boolean;
  onOpenSidebar: () => void;
  onOpenSettings: () => void;
  onOpenApp: (app: AppDefinition) => void;
  onCloseApp: () => void;
  onOpenChat: () => void;
};

export function StandaloneBottomBar(props: StandaloneBottomBarProps) {
  const text = useUiText();
  const translate = useThemeText();
  const nav = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const element = nav.current;
    const shell = element?.parentElement;
    if (!element || !shell) return;
    const update = () => shell.style.setProperty("--ui-bottom-bar-height", `${element.getBoundingClientRect().height}px`);
    update();
    const stop = observeLayout([element], update);
    return () => { stop(); shell.style.removeProperty("--ui-bottom-bar-height"); };
  }, []);
  const apps = props.activeApp && !props.apps.some(app => app.key === props.activeApp?.key) ? [...props.apps, props.activeApp] : props.apps;
  const appRecord = (app: AppDefinition) => workspaceAppRecord(app, props.onOpenApp, text, {
    active: app.key === props.activeKey, pin: { pinned: props.pinnedKeys.has(app.key), toggle: props.onTogglePin },
  });
  const navigation: ThemeViewRecord[] = [
    { key: "directory", fields: { type: "directory", name: text("directory"), icon: "menu", expanded: props.sidebarOpen },
      invoke: props.onOpenSidebar },
    { key: "settings", fields: { type: "settings", name: text("settings"), icon: "settings", active: props.showClose && !props.showChat },
      invoke: props.onOpenSettings },
  ];
  if (props.showClose) navigation.push({ key: "close", fields: { type: "close", name: text("closeAction"), label: props.closeLabel, icon: "close" }, invoke: props.onCloseApp });
  if (props.showChat) navigation.push({ key: "chat", fields: { type: "chat", name: text("conversation"), label: text("appConversation"), icon: "chat", expanded: props.chatOpen }, invoke: props.onOpenChat });
  return <nav ref={nav} className="standalone-bottom-bar" aria-label={translate(props.panel.label)}>
    <WorkspaceThemeView views={props.views} panel={props.panel} model={{
      current: { key: "navigation", fields: { active: props.showClose } },
      sources: { navigation, shortcuts: apps.map(appRecord), applications: props.availableApps.map(appRecord) },
    }} />
  </nav>;
}
