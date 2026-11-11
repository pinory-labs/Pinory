import { useSyncExternalStore } from "react";
import type { SecurityApprovalsController } from "../app/security-approvals-controller";
import type { Session } from "../app/types";
import { SecurityApprovalPanel } from "./SecurityApprovalPanel";

export function ConnectedSecurityApprovalPanel(props: {
  controller: SecurityApprovalsController; pendingOnly?: boolean; activeSessionId?: string;
  sessions?: Session[]; plugins?: Record<string, string>;
}) {
  const { controller, ...view } = props;
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  return <SecurityApprovalPanel {...view} {...state} onDismissNotice={controller.dismissNotice}
    onRefresh={controller.refresh} onDecide={controller.decide} onRevoke={controller.revoke} />;
}
