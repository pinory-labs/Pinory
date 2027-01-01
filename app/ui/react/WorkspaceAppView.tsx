import { type CSSProperties } from "react";
import type { AppConnection, AppDocumentOpen, AppFileHandoffOpen, AppSharePrompt, AppWorkspaceTab } from "../../shared/apps";
import type { AppOpenTarget } from "../../../resources/extension-runtime/platform-contract";
import { ReactAppHost } from "./ReactAppHost";

export type WorkspaceAppViewInput = {
  tab: AppWorkspaceTab; exclusive?: boolean; agentPanel?: boolean; sessionId?: string; agentId?: string; sessionPending?: boolean;
  projectId: string; projectPath: string; refreshKey: number; dark: boolean; themeRevision?: number; active: boolean;
  mobile: boolean; mobileImmersive: boolean; overlayOpen: boolean; menuOpen: boolean; dirty: boolean;
  openDocument?: (file: AppDocumentOpen, signal: AbortSignal, ownPreviewKey?:string) => Promise<unknown>;
  openTarget?: (target: AppOpenTarget) => Promise<void>;
  openAgent?: (sessionId?: string, agentId?: string) => Promise<void>;
  openFileHandoff?: (value: AppFileHandoffOpen, signal: AbortSignal) => Promise<void>;
  requestDisplayMode: (mode: "inline" | "fullscreen") => Promise<"inline" | "fullscreen">;
};
export type WorkspaceAppViewProps = WorkspaceAppViewInput & {
  style?: CSSProperties;
  onReady?: () => void; onClose?: () => void; onCompose?: (text: string) => void; onDirty?: (value: boolean) => void;
  onDraft?: Parameters<typeof ReactAppHost>[0]["onDraft"];
  onStartupError?: (message: string) => void;
  onInvalidated?: (message: string) => void; onConnectionRecovered?: (previous: AppConnection, replacement: AppConnection) => void;
  onDetails?: (message?: string) => void; onAgentWork?: (work: Record<string, unknown>) => void;
  onShareFile?: (prompt: AppSharePrompt) => void; onShareFileCancel?: (requestId: string) => void;
  onChat?: () => void; onReload?: () => void; onRefresh?: () => void; onClearSession?: () => void;
  onMenuOpen?: (value: boolean) => void;
};

/** Host owns App view identity; business dialogs remain inside each App. */
export function WorkspaceAppView(props: WorkspaceAppViewProps) {
  const connection = props.tab.connection;
  return <div className="workspace-app-view" style={props.style}>
    <div className="workspace-app-react-surface" style={{ width: "100%", height: "100%", minWidth: 0, minHeight: 0 }}>
      {connection && <ReactAppHost key={props.tab.id + ":" + (props.tab.viewRevision ?? 0)}
        displayName={props.tab.definition.label} connection={connection} projectId={props.projectId} projectPath={props.projectPath}
        sessionId={props.sessionId} agentId={props.agentId} sessionPending={props.sessionPending}
        navigation={props.tab.navigation} dark={props.dark} themeRevision={props.themeRevision} active={props.active}
        refreshKey={props.refreshKey} unavailable={props.tab.unavailable}
        operationError={props.tab.operationError} transition={props.tab.transition} discardOnReload={props.tab.discardOnReload}
        platform={props.mobile ? "mobile" : "desktop"}
        presentation={props.tab.definition.presentation} runtime={props.tab.definition.runtime}
        mobileImmersive={props.mobileImmersive} overlayOpen={props.overlayOpen}
        menuOpen={props.menuOpen} dirty={props.dirty} exclusive={props.exclusive}
        agentPanel={props.agentPanel} fileDeliveries={props.tab.fileDeliveries}
        onRequestDisplayMode={props.requestDisplayMode}
        onOpenDocument={props.openDocument} onOpenTarget={props.openTarget}
        onOpenAgent={props.openAgent} onOpenFileHandoff={props.openFileHandoff}
        onReady={props.onReady} onStartupError={props.onStartupError} onClose={props.onClose} onCompose={props.onCompose} onDirty={props.onDirty} onDraft={props.onDraft}
        onInvalidated={props.onInvalidated} onConnectionRecovered={props.onConnectionRecovered}
        onDetails={props.onDetails} onAgentWork={props.onAgentWork} onShareFile={props.onShareFile}
        onShareFileCancel={props.onShareFileCancel} onChat={props.onChat} onReload={props.onReload}
        onRefresh={props.onRefresh} onClearSession={props.onClearSession} onMenuOpen={props.onMenuOpen} />}
    </div>

  </div>;
}
