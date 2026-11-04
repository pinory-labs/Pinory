import { isToolCallEventType, resolveReadPathAsync, resolveToCwd, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  assertPathInsideProjectDirectory,
  isDirectoryRestrictionEnabled
} from "../../directory-guard.ts";
import { resolveHostFilePath } from "../../security/sandbox/environment.ts";
import { enforceExecutionAsync } from "../../execution-policy.ts";
import { agentResources, agentResourceReadPath, markAgentResourceRead, sessionArtifactResource } from "../../agent-resources.ts";
import { workspaceAccess } from "../../workspace-access.ts";

function unmappedContainerPath(operation: string, path: string): Error {
  return new Error(`${operation} 路径 ${path} 不在隔离环境当前项目或已授权共享目录的挂载范围内；请在隔离环境命令中访问该路径。`);
}

export default function pinoryDirectoryGuard(pi: ExtensionAPI, options: { agentDir?: string } = {}) {
  pi.on("tool_call", async (event, ctx) => {
    try {
      const enabled = isDirectoryRestrictionEnabled(ctx.cwd);
      const resources = () => agentResources(pi.getCommands?.().filter(command => command.source === "skill").map(command => command.sourceInfo.path) ?? [], { agentDir: options.agentDir, projectDir: ctx.cwd });
      const read = async (path: string, operation: string) => {
        const resolution = enabled ? workspaceAccess.hostPathFromMount(ctx.cwd, path) : undefined;
        const hostResolution = resolution ? { kind: "host" as const, path: resolution.path } : resolveHostFilePath(ctx.cwd, path, enabled ? "mapped" : "host");
        path = operation === "read" ? await resolveReadPathAsync(hostResolution.path, ctx.cwd) : resolveToCwd(hostResolution.path, ctx.cwd);
        if (hostResolution.kind === "host" && enabled && "path" in event.input) event.input.path = path;
        const request = markAgentResourceRead({ projectDir: ctx.cwd, capability: "file-read" as const, source: "pi" as const, operation, resource: path, sessionId: ctx.sessionManager.getSessionId() },
          [...resources(), ...sessionArtifactResource(path, ctx.cwd, () => ctx.sessionManager.getBranch())]);
        if (enabled && resolution?.access === "read") {
          // The shared grant is also checked by the execution policy below.
        } else if (enabled && !agentResourceReadPath(request)) {
          if (hostResolution.kind === "container-only") throw unmappedContainerPath(operation, hostResolution.path);
          assertPathInsideProjectDirectory(ctx.cwd, path, `${operation} 路径`);
        }
        await enforceExecutionAsync(request);
      };
      // Shell commands are authorized by BashOperations and confined by the
      // selected sandbox. Host file tools below need their own path checks.
      if (isToolCallEventType("read", event)) {
        await read(event.input.path, "read");
        return undefined;
      }
      if (isToolCallEventType("write", event)) {
        const shared = enabled ? workspaceAccess.hostPathFromMount(ctx.cwd, event.input.path) : undefined;
        if (shared?.access === "read") throw new Error("共享位置当前只允许读取");
        const resolution = shared ? { kind: "host" as const, path: shared.path } : resolveHostFilePath(ctx.cwd, event.input.path, enabled ? "mapped" : "host");
        if (resolution.kind === "container-only") throw unmappedContainerPath("write", resolution.path);
        const path = resolveToCwd(resolution.path, ctx.cwd);
        if (enabled) assertPathInsideProjectDirectory(ctx.cwd, path, "write 路径");
        if (enabled) event.input.path = path;
        await enforceExecutionAsync({ projectDir: ctx.cwd, capability: "file-write", source: "pi", operation: "write", resource: path, sessionId: ctx.sessionManager.getSessionId() });
        return undefined;
      }
      if (isToolCallEventType("edit", event)) {
        const shared = enabled ? workspaceAccess.hostPathFromMount(ctx.cwd, event.input.path) : undefined;
        if (shared?.access === "read") throw new Error("共享位置当前只允许读取");
        const resolution = shared ? { kind: "host" as const, path: shared.path } : resolveHostFilePath(ctx.cwd, event.input.path, enabled ? "mapped" : "host");
        if (resolution.kind === "container-only") throw unmappedContainerPath("edit", resolution.path);
        const path = resolveToCwd(resolution.path, ctx.cwd);
        if (enabled) assertPathInsideProjectDirectory(ctx.cwd, path, "edit 路径");
        if (enabled) event.input.path = path;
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
