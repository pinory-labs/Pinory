import { useState, type CSSProperties } from "react";
import { SidebarDivider } from "../../../sdk/theme/@pinory/theme-ui/SidebarDivider";
import { ConversationEditor } from "../../../sdk/theme/@pinory/theme-ui/ConversationList";
import { WorkspaceSidebar as Sidebar, type SidebarControls } from "../../../sdk/theme/@pinory/theme-ui/WorkspaceSidebar";
import type { AppDefinition } from "../../shared/apps";
import type { SettingsPageKey } from "../app/types";
import { AppsLauncher, type AppsLauncherProps } from "./AppsLauncher";
import { HomeScreenGuide } from "./HomeScreenGuide";
import { BrandMark, useBrandName } from "./BrandMark";
import { ProjectPicker, type ProjectPickerProps } from "./ProjectPicker";
import { SessionList, type SessionListProps } from "./SessionList";
import { sidebarSettingsKeys } from "./SettingsPageFrame";
import { useUiText } from "../app/interface-messages";
import { workspacePageKey } from "./workspace-bindings";
import "../../../sdk/theme/@pinory/theme-ui/sidebar-divider.css";

type AppsLauncherState = Pick<AppsLauncherProps<AppDefinition>,
  "apps" | "pinnedKeys" | "activeKey" | "openingKey" | "view" | "expanded" | "all" | "error" | "catalogError" | "preferencesError">;

export type WorkspaceSidebarProps = SidebarControls & {
  project: ProjectPickerProps;
  sessions: SessionListProps;
  apps: AppsLauncherState;
  onOpenSettings: (page: SettingsPageKey) => void;
  onOpenApp: (app: AppDefinition) => void;
  onTogglePinApp: (app: AppDefinition) => void;
  onReorderApps: (key: string, targetKey: string) => void;
  onToggleAppsExpanded: () => void;
  onExpandApps: () => void;
  onToggleAppsView: () => void;
  onToggleAllApps: () => void;
  onAppErrorDetails: () => void;
};

export function WorkspaceSidebar(props: WorkspaceSidebarProps) {
  const text = useUiText();
  const { combined: brandName } = useBrandName();
  const [sessionShare, setSessionShare] = useState(50);
  const { project, sessions, apps, onOpenSettings, onOpenApp, onTogglePinApp, onReorderApps, onToggleAppsExpanded,
    onExpandApps, onToggleAppsView, onToggleAllApps, onAppErrorDetails, ...controls } = props;
  const splitStyle = { "--directory-session-track": `${sessionShare}fr`, "--directory-app-track": `${100 - sessionShare}fr` } as CSSProperties;
  return <div className="workspace-surface-slot" data-surface="directory" style={splitStyle}>
    <Sidebar {...controls} text={text} brandName={brandName} logo={<BrandMark className="brand-mark" size={26}/>}
      expanded={apps.expanded} guide={dismiss => <HomeScreenGuide onOpen={dismiss}/>}
      pages={sidebarSettingsKeys.map(key => ({id:key, label:text(key), open:()=>onOpenSettings(workspacePageKey(key))}))}
      project={<ProjectPicker {...project} mobile={props.mobile}/>}
      sessions={<><SessionList {...sessions}/>{apps.expanded &&
        <SidebarDivider label={text("sessionList")} share={sessionShare} onResize={setSessionShare}/>}</>}
      apps={<AppsLauncher {...apps} onOpen={onOpenApp} onTogglePin={onTogglePinApp}
        onReorder={onReorderApps} onToggleExpanded={onToggleAppsExpanded} onExpand={onExpandApps}
        onToggleView={onToggleAppsView} onToggleAll={onToggleAllApps} onDetails={onAppErrorDetails}/>} />
  </div>;
}

export function WorkspaceSessionEditor({ sessions, editing }: SessionListProps) {
  const text = useUiText();
  const session = sessions.find(row => row.id === editing?.deletingSessionId || row.id === editing?.renamingSessionId);
  return session && editing ? <div data-surface="directory-session-editor" className="workspace-surface-slot">
    <div className={`session-item${editing.deletingSessionId === session.id ? " deleting" : ""}`} style={{paddingLeft:10 + session.depth * 12}}>
      <ConversationEditor key={session.id} session={session} editing={editing} text={text}/>
    </div>
  </div> : null;
}
