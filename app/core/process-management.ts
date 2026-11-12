import { enforceExecutionAsync } from "./execution-policy.ts";
import { currentSecurityContext, withSecurityContext } from "./security/context.ts";
import { pathKey } from "./path-utils.ts";
import { processManager, type ProcessManager } from "./process-manager.ts";

export type ProcessOperation = { action: "list" | "inspect" | "stop"; id?: string; cancelActive?: boolean; extensionId?: string; limit?: number; cursor?: string };
/** Project administration. Transport arguments never supply identity, authority or a PID. */
export async function manageProcesses(caller: { projectDir: string; sessionId?: string; signal?: AbortSignal }, args: ProcessOperation, manager: ProcessManager = processManager) {
  const parent = currentSecurityContext();
  if (parent && pathKey(parent.projectDir) !== pathKey(caller.projectDir)) throw new Error("进程管理不能跨越当前授权项目");
  if (parent?.extensionCallId || parent?.chain?.some(ref => ["app", "plugin", "channel-worker", "mcp-server"].includes(ref.kind)))
    throw new Error("项目进程管理仅供项目 Agent 使用；扩展应通过自身的执行句柄管理自己的进程");
  const signal = caller.signal && parent?.signal ? AbortSignal.any([caller.signal, parent.signal]) : caller.signal ?? parent?.signal;
  return withSecurityContext({ ...parent, projectDir: caller.projectDir, sessionId: caller.sessionId ?? parent?.sessionId, signal }, async () => {
    signal?.throwIfAborted();
    if (!["list", "inspect", "stop"].includes(args.action)) throw new Error("无效的进程管理操作");
    if (args.action !== "list" && (!args.id || !/^[a-f0-9-]{36}$/i.test(args.id))) throw new Error("请使用 list 返回的进程标识，不能传入 PID");
    if (args.action !== "list") manager.assert(caller.projectDir, args.id!);
    // Existing execution permission, task ceilings and approval policy apply;
    // reading metadata neither starts code nor exposes arguments/environment.
    await enforceExecutionAsync({ ...caller, signal, source: "pi", capability: args.action === "stop" ? "process-management" : "file-read",
      operation: args.action === "stop" ? "process.stop" : "process.inspect", resourceKind: "generic", resource: args.id ?? "project-processes" });
    signal?.throwIfAborted();
    if (args.action === "list") return manager.list(caller.projectDir, args);
    if (args.action === "inspect") return manager.inspect(caller.projectDir, args.id!);
    return manager.stop(caller.projectDir, args.id!, args.cancelActive === true);
  });
}
