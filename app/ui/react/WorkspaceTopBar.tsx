import { ChatStatistics, ChatToolbar, type ChatToolbarProps } from "../../../sdk/theme/@pinory/theme-ui/ChatToolbar";
import { SessionTransferMenu } from "./SessionTransferMenu";
import { useUiText } from "../app/interface-messages";
import { WorkspaceProcessLauncher, type ProcessLauncherProps } from "./WorkspaceProcessLauncher";

type TransferProps = {
  isDarkMode: boolean;
  isBlankSession: boolean;
  isMobileLayout: boolean;
  onExportSession: (format: "html" | "jsonl") => void;
  onImportSession: (file: File) => void;
};

export type WorkspaceTopBarProps = ChatToolbarProps & TransferProps & { processLauncher?: ProcessLauncherProps };

export function WorkspaceChatTransfer(props: TransferProps) {
  return <SessionTransferMenu blank={props.isBlankSession} mobile={props.isMobileLayout} dark={props.isDarkMode}
    onExport={props.onExportSession} onImport={props.onImportSession} />;
}

export function WorkspaceTopBar({ isDarkMode, isBlankSession, isMobileLayout, onExportSession, onImportSession, processLauncher, ...props }: WorkspaceTopBarProps) {
  return <ChatToolbar {...props} text={useUiText()} transfer={<>
    <WorkspaceChatTransfer {...{ isDarkMode, isBlankSession, isMobileLayout, onExportSession, onImportSession }}/>
    {processLauncher && <WorkspaceProcessLauncher key={processLauncher.projectId} {...processLauncher}/>}
  </>} />;
}

export function WorkspaceChatStatistics(props: Pick<ChatToolbarProps, "topbarStats" | "tokenBreakdownRows" | "onTokenDetails">) {
  return <ChatStatistics {...props} text={useUiText()} />;
}
