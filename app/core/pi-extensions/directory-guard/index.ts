import { isToolCallEventType, resolveReadPathAsync, resolveToCwd, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  assertCommandInsideProjectDirectory,
  assertPathInsideProjectDirectory,
  isDirectoryRestrictionEnabled
} from "../../directory-guard.ts";
import { enforceExecutionAsync } from "../../execution-policy.ts";
import { agentResources, agentResourceReadPath, markAgentResourceRead, sessionArtifactResource } from "../../agent-resources.ts";

export default function pinoryDirectoryGuard(pi: ExtensionAPI, options: { agentDir?: string } = {}) {
  pi.on("tool_call", async (event, ctx) => {
    try {
      const enabled = isDirectoryRestrictionEnabled(ctx.cwd);
      const resources = () => agentResources(pi.getCommands?.().filter(command => command.source === "skill").map(command => command.sourceInfo.path) ?? [], { agentDir: options.agentDir, projectDir: ctx.cwd });
      const read = async (path: string, operation: string) => {
        path = operation === "read" ? await resolveReadPathAsync(path, ctx.cwd) : resolveToCwd(path, ctx.cwd);
        const request = markAgentResourceRead({ projectDir: ctx.cwd, capability: "file-read" as const, source: "pi" as const, operation, resource: path, sessionId: ctx.sessionManager.getSessionId() },
          [...resources(), ...sessionArtifactResource(path, ctx.cwd, () => ctx.sessionManager.getBranch())]);
        if (enabled && !agentResourceReadPath(request)) assertPathInsideProjectDirectory(ctx.cwd, path, `${operation} 路径`);
        await enforceExecutionAsync(request);
      };
      if (isToolCallEventType("bash", event) || isToolCallEventType("powershell", event)) {
        if (enabled) assertCommandInsideProjectDirectory(ctx.cwd, event.input.command, resources());
        // Bash and PowerShell are backed by Pinory BashOperations. The
        // operations authorize once and then hand the same snapshot to the
        // Runner, so this guard only performs the directory check here.
        return undefined;
      }
      if (isToolCallEventType("read", event)) {
        await read(event.input.path, "read");
        return undefined;
      }
      if (isToolCallEventType("write", event)) {
        const path = resolveToCwd(event.input.path, ctx.cwd);
        if (enabled) assertPathInsideProjectDirectory(ctx.cwd, path, "write 路径");
        await enforceExecutionAsync({ projectDir: ctx.cwd, capability: "file-write", source: "pi", operation: "write", resource: path, sessionId: ctx.sessionManager.getSessionId() });
        return undefined;
      }
      if (isToolCallEventType("edit", event)) {
        const path = resolveToCwd(event.input.path, ctx.cwd);
        if (enabled) assertPathInsideProjectDirectory(ctx.cwd, path, "edit 路径");
        await enforceExecutionAsync({ projectDir: ctx.cwd, capability: "file-write", source: "pi", operation: "edit", resource: path, sessionId: ctx.sessionManager.getSessionId() });
        return undefined;
      }
      if (isToolCallEventType("grep", event)) {
        await read(event.input.path ?? ".", "grep");
        return undefined;
      }
      if (isToolCallEventType("find", event)) {
        await read(event.input.path ?? ".", "find");
        return undefined;
      }
      if (isToolCallEventType("ls", event)) {
        await read(event.input.path ?? ".", "ls");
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
