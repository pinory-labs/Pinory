import type { ReactNode } from "react";
import { RightPanelTabs, type InspectorTab } from "./RightPanelTabs";

export type {InspectorTab} from "./RightPanelTabs";
export function WorkspaceInspectorLayout({ activeTab, panels, showChat, showReview, onSelect, onClose, onCloseTab, children, contentOnly }: {
  contentOnly?: boolean;
   activeTab: string; panels: InspectorTab[]; showChat: boolean; showReview?: boolean;
  onSelect: (tab: string) => void; onClose: () => void; onCloseTab?: (tab: string) => void; children: ReactNode;
}) {
  const closableTabs = panels.filter(panel => panel.key.startsWith("preview:")).map(panel => panel.key);
  if (showReview && onCloseTab) closableTabs.push("review");
  const tabs = <RightPanelTabs activeTab={activeTab} showChat={showChat} showReview={showReview} panels={panels}
    closableTabs={closableTabs} onSelect={onSelect} onCloseTab={onCloseTab} onClose={onClose} />;
  return <>{!contentOnly && tabs}{children}</>;
}
