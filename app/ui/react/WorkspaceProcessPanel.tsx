import { ProjectProcessManager } from "../../../sdk/theme/@pinory/theme-ui/ProjectProcessManager";
import type { ThemeProcessState } from "../../../sdk/theme/theme-sdk-v1";
import { useTrustedUiText, type UiText } from "../app/interface-messages";

type PanelProps = {
  state: ThemeProcessState;
  sessionId: string;
  mobile: boolean;
  close: () => void;
  toggle: (id: string) => void;
  stop: (id: string) => void;
  next: () => void;
  first: () => void;
  openExtensions: () => void;
};

const labels: Record<string, Parameters<UiText>[0] | undefined> = {
  "process-manager-title": "projectProcessTitle",
  "process-name": "projectProcessName",
  "process-memory": "projectProcessMemory",
  "process-actions": "projectProcessActions",
  "process-cpu-hint": "projectProcessCpuHint",
  "process-memory-hint": "projectProcessRamHint",
  "process-stop": "projectProcessStop",
  "process-confirm-title": "projectProcessTitle",
  "process-confirm-stop": "projectProcessConfirmPrompt",
  "process-cancel": "cancel",
  "process-close": "closeAction",
  "process-read-failed": "projectProcessReadFailed",
  "process-stop-failed": "projectProcessStopFailed",
  "process-cleanup-failed": "projectProcessCleanupFailed",
  "process-stopping": "projectProcessStopping",
  "process-manage-automatic": "projectProcessManageAutomatic",
  "process-app": "apps",
  "process-plugin": "plugins",
  "process-project-service": "projectProcessTitleSource",
  "process-current-conversation": "projectProcessCurrentConversation",
  "process-other-conversation": "projectProcessOtherConversation",
  "process-shared": "projectProcessShared",
  "process-shared-users": "projectProcessMembers",
  "process-shared-worker": "projectProcessSharedLabel",
  "process-command": "projectProcessCommand",
  "process-local": "projectProcessLocal",
  "process-isolated": "projectProcessIsolated",
  "process-internal": "projectProcessInternal",
  "process-time-limit": "projectProcessTimeLimitLabel",
  "process-no-children": "projectProcessNoChildren",
  "process-sampling": "projectProcessSampling",
  "process-unavailable": "projectProcessUnavailable",
  "process-partial-children": "projectProcessPartialChildren",
  "process-loading": "projectProcessLoading",
  "process-empty": "projectProcessEmpty",
  "process-first-page": "projectProcessFirstPage",
  "process-next-page": "projectProcessNextPage",
};

export default function WorkspaceProcessPanel({ state, sessionId, mobile, close, toggle, stop, next, first, openExtensions }: PanelProps) {
  const text = useTrustedUiText();
  const processText = (key: string) => key === "process-cpu" ? "CPU" : labels[key] ? text(labels[key]!) : key;
  return <ProjectProcessManager state={state} sessionId={sessionId} mobile={mobile}
    className="workspace-process-manager" text={processText}
    onClose={close} onToggle={toggle} onStop={stop}
    onNextPage={next} onFirstPage={first}
    onManageExtensions={() => { close(); openExtensions(); }}/>;
}
