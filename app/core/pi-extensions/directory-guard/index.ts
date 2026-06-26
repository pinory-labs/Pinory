import { isToolCallEventType, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  assertCommandInsideProjectDirectory,
  assertPathInsideProjectDirectory,
  isDirectoryRestrictionEnabled
} from "../../directory-guard.ts";

export default function piAgentUiDirectoryGuard(pi: ExtensionAPI) {
  let enabled = false;

  pi.on("session_start", (_event, ctx) => {
    enabled = isDirectoryRestrictionEnabled(ctx.cwd);
  });

  pi.on("tool_call", (event, ctx) => {
    if (!enabled) return undefined;

    try {
      if (isToolCallEventType("bash", event)) {
        assertCommandInsideProjectDirectory(ctx.cwd, event.input.command);
        return undefined;
      }
      if (isToolCallEventType("read", event)) {
        assertPathInsideProjectDirectory(ctx.cwd, event.input.path, "read 路径");
        return undefined;
      }
      if (isToolCallEventType("write", event)) {
        assertPathInsideProjectDirectory(ctx.cwd, event.input.path, "write 路径");
        return undefined;
      }
      if (isToolCallEventType("edit", event)) {
        assertPathInsideProjectDirectory(ctx.cwd, event.input.path, "edit 路径");
        return undefined;
      }
      if (isToolCallEventType("grep", event)) {
        assertPathInsideProjectDirectory(ctx.cwd, event.input.path ?? ".", "grep 路径");
        return undefined;
      }
      if (isToolCallEventType("find", event)) {
        assertPathInsideProjectDirectory(ctx.cwd, event.input.path ?? ".", "find 路径");
        return undefined;
      }
      if (isToolCallEventType("ls", event)) {
        assertPathInsideProjectDirectory(ctx.cwd, event.input.path ?? ".", "ls 路径");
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
