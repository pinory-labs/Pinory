import { useUiText, type UiText } from "../app/interface-messages";
import type { ReactNode } from "react";
import type { WorkspaceViews } from "../../../resources/extension-runtime/workspace-theme-views";
import { RightPanelTabs, type InspectorTab } from "./RightPanelTabs";
import { WorkspaceThemeView, type ThemeViewRecord } from "./WorkspaceThemeView";

export type {InspectorTab} from "./RightPanelTabs";
export function workspacePanelTabs(activeTab: string, panels: readonly InspectorTab[], showChat: boolean,
  select: (tab: string) => void, text: UiText, showReview = false, closeTab?: (tab: string) => void): ThemeViewRecord[] {
  const rows = [
    ...(showChat ? [{ key: "chat", type: "chat", name: text("conversationsLabel"), icon: "chat" }] : []),
    ...(showReview ? [{ key: "review", type: "review", name: text("reviewLabel"), icon: "review",
      ...(closeTab ? { actions: { close: () => closeTab("review") }, actionLabels: { close: text("closeAction") } } : {}) }] : []),
    ...panels.map(item => ({
      key: item.key, type: "extension", name: item.label, icon: item.kind === "preview" ? item.icon : item.icon === "browser" ? "browser" : "auxiliary",
      ...(closeTab && item.key.startsWith("preview:") ? {
        actions: { close: () => closeTab(item.key) }, actionLabels: { close: text("closeAction") },
      } : {}),
    })),
  ];
  return rows.map(tab => ({
    key: tab.key, fields: { name: tab.name, type: tab.type, icon: tab.icon, active: tab.key === activeTab },
    invoke: () => select(tab.key), ...("actions" in tab ? { actions: tab.actions, actionLabels: tab.actionLabels } : {}),
  }));
}

export function WorkspaceInspectorLayout({ views, activeTab, panels, showChat, showReview, onSelect, onClose, onCloseTab, children }: {
  views?: WorkspaceViews; activeTab: string; panels: InspectorTab[]; showChat: boolean; showReview?: boolean;
  onSelect: (tab: string) => void; onClose: () => void; onCloseTab?: (tab: string) => void; children: ReactNode;
}) {
  const text = useUiText();
  const closableTabs = panels.filter(panel => panel.key.startsWith("preview:")).map(panel => panel.key);
  if (showReview && onCloseTab) closableTabs.push("review");
  const tabs = <RightPanelTabs activeTab={activeTab} showChat={showChat} showReview={showReview} panels={panels}
    closableTabs={closableTabs} onSelect={onSelect} onCloseTab={onCloseTab} onClose={onClose} />;
  const panel = views?.panels.inspector;
  if (!views || !panel) return <>{tabs}{children}</>;
  const close: ThemeViewRecord = {
    key: "close", fields: { type: "close", name: text("closeAction"), label: text("hideRightSidebar"), icon: "close" }, invoke: onClose,
  };
  return <WorkspaceThemeView views={views} panel={panel} area="inspector" model={{
    sources: { tabs: workspacePanelTabs(activeTab, panels, showChat, onSelect, text, showReview, onCloseTab), commands: [close] },
    slots: { "inspector-tabs": tabs, "inspector-content": children },
  }} />;
}
