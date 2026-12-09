import { useSyncExternalStore } from "react";
import type { SecurityApprovalsController } from "../app/security-approvals-controller";
import type { Session } from "../app/types";
import { SecurityApprovalPanel } from "./SecurityApprovalPanel";

export function ConnectedSecurityApprovalPanel(props: {
  controller: SecurityApprovalsController; pendingOnly?: boolean; activeSessionId?: string;
  sessions?: Session[]; plugins?: Record<string, string>; ids?: string[];
}) {
  const { controller, ids, ...view } = props;
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  return <SecurityApprovalPanel {...view} {...state} approvals={ids ? state.approvals.filter(item=>ids.includes(item.id)) : state.approvals}
    notice={Boolean(view.pendingOnly && state.notice)} hideEmpty={state.approvals.length > 0} onDismissNotice={controller.dismissNotice}
    onRefresh={controller.refresh} onDecide={controller.decide} onRevoke={controller.revoke} />;
}
