import { authorizeNonInteractiveExecution, type ExecutionRequest, type ExecutionSource } from "../execution-policy.ts";

export type CommandOrigin = { source: ExecutionSource; extensionId?: string; extensionKind?: "app" | "plugin" };
export type CommandAuthorization = (command: string, origin: CommandOrigin, signal?: AbortSignal) => Promise<void>;

/**
 * Reuse the project's execution and approval policy for commands launched by
 * detached runtimes. The caller still supplies the actual OS sandbox; this
 * function only decides whether the project policy permits the requested
 * operation. Any operation that would ask a person is denied without opening
 * an approval UI.
 */
export function projectCommandAuthorization(projectDir: string): CommandAuthorization {
  return async (command, origin, signal) => {
    if (typeof command !== "string" || !command.trim() || command.length > 64 * 1024 || command.includes("\0"))
      throw new Error("命令内容无效");
    const request: ExecutionRequest = {
      projectDir,
      capability: "command-execute",
      source: origin.source,
      operation: "bash",
      command,
      resource: command,
      resourceKind: "command",
      ...(origin.extensionId ? { extensionId: origin.extensionId } : {}),
      ...(origin.extensionKind ? { extensionKind: origin.extensionKind } : {}),
      constraints: { cwd: projectDir, network: "deny" },
      ...(signal ? { signal } : {}),
    };
    await authorizeNonInteractiveExecution(request, { deferWhenUnapproved: false });
  };
}
