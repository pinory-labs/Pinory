import { isToolCallEventType, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  assertCommandInsideProjectDirectory,
  assertPathInsideProjectDirectory,
  isDirectoryRestrictionEnabled
} from "../../directory-guard.ts";
import { enforceExecutionAsync } from "../../execution-policy.ts";

export default function piAgentUiDirectoryGuard(pi: ExtensionAPI) {
  let enabled = false;

  pi.on("session_start", (_event, ctx) => {
    enabled = isDirectoryRestrictionEnabled(ctx.cwd);
  });

  pi.on("tool_call", async (event, ctx) => {
    try {
      if (isToolCallEventType("bash", event) || isToolCallEventType("powershell", event)) {
        if (enabled) assertCommandInsideProjectDirectory(ctx.cwd, event.input.command);
        // Bash and PowerShell are backed by Pinory BashOperations. The
        // operations authorize once and then hand the same snapshot to the
        // Runner, so this guard only performs the directory check here.
        return undefined;
      }
      if (isToolCallEventType("read", event)) {
        if (enabled) assertPathInsideProjectDirectory(ctx.cwd, event.input.path, "read 路径");
        await enforceExecutionAsync({ projectDir: ctx.cwd, capability: "file-read", source: "pi", operation: "read", resource: event.input.path, sessionId: ctx.sessionManager.getSessionId() });
        return undefined;
      }
      if (isToolCallEventType("write", event)) {
        if (enabled) assertPathInsideProjectDirectory(ctx.cwd, event.input.path, "write 路径");
        await enforceExecutionAsync({ projectDir: ctx.cwd, capability: "file-write", source: "pi", operation: "write", resource: event.input.path, sessionId: ctx.sessionManager.getSessionId() });
        return undefined;
      }
      if (isToolCallEventType("edit", event)) {
        if (enabled) assertPathInsideProjectDirectory(ctx.cwd, event.input.path, "edit 路径");
        await enforceExecutionAsync({ projectDir: ctx.cwd, capability: "file-write", source: "pi", operation: "edit", resource: event.input.path, sessionId: ctx.sessionManager.getSessionId() });
        return undefined;
      }
      if (isToolCallEventType("grep", event)) {
        if (enabled) assertPathInsideProjectDirectory(ctx.cwd, event.input.path ?? ".", "grep 路径");
        await enforceExecutionAsync({ projectDir: ctx.cwd, capability: "file-read", source: "pi", operation: "grep", resource: event.input.path ?? ".", sessionId: ctx.sessionManager.getSessionId() });
        return undefined;
      }
      if (isToolCallEventType("find", event)) {
        if (enabled) assertPathInsideProjectDirectory(ctx.cwd, event.input.path ?? ".", "find 路径");
        await enforceExecutionAsync({ projectDir: ctx.cwd, capability: "file-read", source: "pi", operation: "find", resource: event.input.path ?? ".", sessionId: ctx.sessionManager.getSessionId() });
        return undefined;
      }
      if (isToolCallEventType("ls", event)) {
        if (enabled) assertPathInsideProjectDirectory(ctx.cwd, event.input.path ?? ".", "ls 路径");
        await enforceExecutionAsync({ projectDir: ctx.cwd, capability: "file-read", source: "pi", operation: "ls", resource: event.input.path ?? ".", sessionId: ctx.sessionManager.getSessionId() });
      }
    } catch (error) {
      return {
        block: true,
        reason: error instanceof Error ? error.message : String(error)
      };
    }

    return undefined;
  });
}
