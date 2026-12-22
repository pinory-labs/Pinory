import { PanelTabs, type PanelTabsProps } from "../../../sdk/theme/@pinory/theme-ui/PanelTabs";
import { useUiText } from "../app/interface-messages";
import type { RightExtensionPanel } from "../app/right-panel";
import { AppIconGlyph } from "./WorkspaceIcon";

export type InspectorTab = Pick<RightExtensionPanel, "key" | "extensionName" | "label" | "icon"> & { kind?: "preview" };
export type RightPanelTabsProps = PanelTabsProps<InspectorTab>;

export function RightPanelTabs(props: RightPanelTabsProps) {
  return <PanelTabs {...props} text={useUiText()} previewIcon={panel => <AppIconGlyph icon={panel.icon}/>} />;
}
