import { AsyncLocalStorage } from "node:async_hooks";
import type { ExecutionConstraints, PrincipalRef } from "./types.ts";
import { currentRequestIdentity, withRequestIdentity, type RequestIdentity } from "../request-identity.ts";

export type SecurityExecutionContext = {
  projectDir: string;
  agentId?: string;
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
  /** Host-only guard against dispatching a provider back into its own tool route. */
  browserProviderId?: string;
  /** Host-owned, request-local ceiling, including nested tool calls. */
  agentToolNames?: readonly string[];
  /** Request-local selection, only used by the governed image tool. */
  appImageModel?: string;
  collaborationTaskId?: string;
  collaborationBranchId?: string;
  /** Host-owned project task lease propagated through nested extension calls. */
  projectTaskId?: string;
  /** Host-only authenticated caller, retained per call rather than per Worker. */
  requestIdentity?: RequestIdentity;
};
const executionContext = new AsyncLocalStorage<SecurityExecutionContext>();
export function currentSecurityContext(): SecurityExecutionContext | undefined { return executionContext.getStore(); }
export function withSecurityContext<T>(context: SecurityExecutionContext, run: () => T): T {
  const captured = captureSecurityContext(context);
  return withRequestIdentity(captured.requestIdentity, () => executionContext.run(captured, run));
}

/** Capture before asynchronous dispatch; never reconstruct authority from Worker messages. */
export function captureSecurityContext(context: SecurityExecutionContext): SecurityExecutionContext {
  return { ...context, requestIdentity: context.requestIdentity ?? currentRequestIdentity() };
}
