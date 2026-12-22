import { useUiText } from "../app/interface-messages";
import { observer } from "mobx-react-lite";
import { clsx as cx } from "clsx";
import type { WorkspaceView } from "../app/workspace-controller";
import { ReviewPanel } from "./ReviewPanel";
import { ExtensionPanelFrame } from "./ExtensionPanelFrame";

export const WorkspaceInspectorContent = observer(function WorkspaceInspectorContent({ v, visible, activeTab }: {
  v: WorkspaceView; visible: boolean; activeTab:string;
}) {
  const text = useUiText();
  const extension = visible ? v.activeRightExtensionPanel : undefined;
  const url = extension ? v.extensionPanelSourceUrl : undefined;
  return <div className={cx("right-panel-body", { "extension-active": extension })}>
    {visible && activeTab === "review" ? <ReviewPanel projectId={v.activeProjectId}
      agentId={v.agentWorkspace.activeId} turn={v.gitReviewSummary} loading={v.isGitReviewLoading}
      error={v.gitReviewError} onRefresh={() => { void v.refreshGitReview(); }} />
      : extension ? <div className="extension-panel-host">{url ? <ExtensionPanelFrame key={url} src={url}
        kind={extension.extensionKind} packageId={extension.extensionId} languages={extension.languages}
        title={extension.label} sandbox="allow-scripts allow-same-origin allow-forms allow-downloads" referrerPolicy="no-referrer" />
        : <div className="right-panel-empty"><strong>{extension.label}</strong><span>{text("noPersistentConversation")}</span></div>}
      </div> : <div className="right-panel-empty">{visible && text("noContent")}</div>}
  </div>;
});
