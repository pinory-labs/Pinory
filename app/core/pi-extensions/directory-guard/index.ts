import { isToolCallEventType, resolveReadPathAsync, resolveToCwd, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  isDirectoryRestrictionEnabled
} from "../../directory-guard.ts";
import { assertPathInsideProjectDirectory } from "../../directory-guard.ts";
import { agentResources, agentResourceReadPath, markAgentResourceRead, sessionArtifactResource } from "../../agent-resources.ts";
import { ExecutionPathContext } from "../../security/execution-path-context.ts";
import { workspaceAccess } from "../../workspace-access.ts";
import { pathInside } from "../../security/resources.ts";
import { UnmappedExecutionPathError } from "../../../../resources/extension-runtime/execution-paths.mjs";
import { bindExecutionFile } from "../../security/execution-file-resource.ts";

export default function pinoryDirectoryGuard(pi: ExtensionAPI, options: { agentDir?: string } = {}) {
  pi.on("tool_call", async (event, ctx) => {
    try {
      const enabled = isDirectoryRestrictionEnabled(ctx.cwd);
      const resources = () => agentResources(pi.getCommands?.().filter(command => command.source === "skill").map(command => command.sourceInfo.path) ?? [], { agentDir: options.agentDir, projectDir: ctx.cwd });
      const pathContext = new ExecutionPathContext(ctx.cwd, { isolated: enabled, resources: resources() });
      const resolveToolPath = (value: string) => {
        try {
          const path = value.startsWith("@") ? value.slice(1) : value;
          if (enabled && (path === "~" || path.startsWith("~/") || path.startsWith("~\\")))
            throw new Error("路径不在当前项目及已加入共享的访问范围内");
          const resource = pathContext.resource(path, "current-project");
          if (resource.scope === "reference") throw new Error("共享文件请使用 workspace_read / workspace_commit，并保留原共享引用");
          if (enabled && resource.scope === "native" && resource.path.startsWith("/")
            && !pathContext.mapper.mapPath(resource.path, "execution", "host")) {
            bindExecutionFile({ projectDir: ctx.cwd, resource: resource.path });
            return undefined; // Actual file capability is checked by the file tool.
          }
          return pathContext.toolPathToHost(resource.path);
        } catch (error) {
          if (error instanceof UnmappedExecutionPathError)
            throw new Error("路径不在当前项目及已加入共享的访问范围内");
          throw error;
        }
      };
      const read = async (inputPath: string, operation: string) => {
        const hostPath = resolveToolPath(inputPath);
        if (!hostPath) return;
        const path = operation === "read" ? await resolveReadPathAsync(hostPath, ctx.cwd) : resolveToCwd(hostPath, ctx.cwd);
        const request = markAgentResourceRead({ projectDir: ctx.cwd, capability: "file-read" as const, source: "pi" as const,
          operation, resource: path, sessionId: ctx.sessionManager.getSessionId() },
          [...resources(), ...sessionArtifactResource(path, ctx.cwd, () => ctx.sessionManager.getBranch())]);
        if (enabled && !agentResourceReadPath(request)
          && !pathInside(ctx.cwd, path) && !workspaceAccess.sharedAccess(ctx.cwd, path)) {
          assertPathInsideProjectDirectory(ctx.cwd, path, `${operation} 路径`);
        }
      };
      if (isToolCallEventType("read", event)) {
        await read(event.input.path, "read");
        return undefined;
      }
      if (isToolCallEventType("write", event)) {
        const path = resolveToolPath(event.input.path);
        if (!path) return undefined;
        const access = enabled ? workspaceAccess.sharedAccess(ctx.cwd, path) : undefined;
        if (access === "read") throw new Error("共享位置当前只允许读取");
        if (enabled && !pathInside(ctx.cwd, path) && access !== "write") assertPathInsideProjectDirectory(ctx.cwd, path, "write 路径");
        return undefined;
      }
      if (isToolCallEventType("edit", event)) {
        const path = resolveToolPath(event.input.path);
        if (!path) return undefined;
        const access = enabled ? workspaceAccess.sharedAccess(ctx.cwd, path) : undefined;
        if (access === "read") throw new Error("共享位置当前只允许读取");
        if (enabled && !pathInside(ctx.cwd, path) && access !== "write") assertPathInsideProjectDirectory(ctx.cwd, path, "edit 路径");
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
