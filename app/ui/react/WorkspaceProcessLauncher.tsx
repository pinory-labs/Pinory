import { useSyncExternalStore } from "react";
import { Activity } from "lucide-react";
import { useTrustedUiText } from "../app/interface-messages";

import type { ThemeProcesses } from "./theme-processes";

export type ProcessLauncherProps = {
  processes: ThemeProcesses;
  projectId: string;
};

export function WorkspaceProcessLauncher(props: ProcessLauncherProps) {
  const state = useSyncExternalStore(props.processes.subscribe, props.processes.getSnapshot, props.processes.getSnapshot);
  const text = useTrustedUiText();
  return <>
    <button className="topbar-icon-button" type="button" title={text("projectProcessTitle")}
      aria-label={text("projectProcessTitle")} aria-haspopup="dialog" aria-expanded={!!state.hostPanel}
      onClick={() => state.hostPanel ? props.processes.close() : props.processes.open("host")}>
      <Activity size={17} aria-hidden />
    </button>
  </>;
}
