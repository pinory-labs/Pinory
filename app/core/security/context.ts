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
};
const executionContext = new AsyncLocalStorage<SecurityExecutionContext>();
export function currentSecurityContext(): SecurityExecutionContext | undefined { return executionContext.getStore(); }
export function withSecurityContext<T>(context: SecurityExecutionContext, run: () => T): T {
  return executionContext.run(context, run);
}
