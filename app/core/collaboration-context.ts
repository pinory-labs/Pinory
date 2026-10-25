import type { SecurityExecutionContext } from "./security/context.ts";
let guard: ((context: SecurityExecutionContext) => void) | undefined;
export function installCollaborationGuard(check: (context: SecurityExecutionContext) => void) { guard = check; }
export function checkCollaborationContext(context?: SecurityExecutionContext) {
  if (!context?.collaborationTaskId) return;
  if (!guard) throw new Error("协作执行上下文不可用");
  guard(context);
}
