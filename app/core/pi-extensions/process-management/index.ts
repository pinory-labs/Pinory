import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { ProcessManager } from "../../process-manager.ts";

export default function processManagement(pi: ExtensionAPI, manager?: ProcessManager) {
  pi.registerTool({ name: "manage_process", label: "管理进程",
    description: "Query and stop current-project Core-managed commands, App/plugin Workers and their owned process trees. list returns opaque runtime IDs and activity; inspect samples usage on demand. stop uses the owner's cleanup, preserving saved data; it does not close UI or restart/replay work. Busy work requires explicit cancelActive=true. Never pass OS PIDs; IDs expire on exit/restart. Shared-process threads stop individually. Does not enumerate other projects or administer arbitrary host processes. Delegated App/plugin callers cannot use project administration.",
    parameters: Type.Object({ action: Type.Union([Type.Literal("list"), Type.Literal("inspect"), Type.Literal("stop")]),
      id: Type.Optional(Type.String()), cancelActive: Type.Optional(Type.Boolean()), extensionId: Type.Optional(Type.String()),
      limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })), cursor: Type.Optional(Type.String()) }),
    async execute(_id, args, signal, _update, context) {
      const { manageProcesses } = await import("../../process-management.ts");
      const value = await manageProcesses({ projectDir: context.cwd, sessionId: context.sessionManager.getSessionId(), signal }, args, manager);
      return { content: [{ type: "text", text: JSON.stringify(value) }], details: value };
    }
  });
}
