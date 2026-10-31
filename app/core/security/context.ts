import { AsyncLocalStorage } from "node:async_hooks";
import type { ExecutionConstraints, PrincipalRef } from "./types.ts";

export type SecurityExecutionContext = {
  projectDir: string;
  sessionId?: string;
  taskId?: string;
  background?: boolean;
  parentRequestId?: string;
  chain?: PrincipalRef[];
  signal?: AbortSignal;
  constraints?: ExecutionConstraints;
  /** Host-issued identity for the active package request, never an authority supplied by an App. */
  extensionCallId?: string;
  /** Host-issued live App view; extensions cannot choose another view's authority. */
  appConnectionId?: string;
  /** Host-owned, request-local ceiling, including nested tool calls. */
  agentToolNames?: readonly string[];
  collaborationTaskId?: string;
  collaborationBranchId?: string;
  /** Host-owned project task lease propagated through nested extension calls. */
  projectTaskId?: string;
};
const executionContext = new AsyncLocalStorage<SecurityExecutionContext>();
export function currentSecurityContext(): SecurityExecutionContext | undefined { return executionContext.getStore(); }
export function withSecurityContext<T>(context: SecurityExecutionContext, run: () => T): T {
  return executionContext.run(context, run);
}
