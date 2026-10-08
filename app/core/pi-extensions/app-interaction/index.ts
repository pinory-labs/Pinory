import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { listAppViews, callAppUi } from "../../apps/service.ts";
import { readExtensionWork, cancelExtensionWork } from "../../extension-ai.ts";
/** Generic view gateway discovers the standard UI schemas declared by live MCP Apps. */
export default function (pi: ExtensionAPI) {
  pi.registerTool({ name: "app_ui", label: "App interface", description: "Discover open App views and their tools/context in this project, or execute a declared UI tool in an explicit instance. list returns the actual MCP tools/list schemas; call returns tools/call execution receipt. Closed views are unavailable. request reads or cancels an App Agent request.",
    parameters: Type.Object({ action: Type.Union([Type.Literal("list"), Type.Literal("call"), Type.Literal("request"), Type.Literal("cancel")]), instanceId: Type.Optional(Type.String()), tool: Type.Optional(Type.String()), arguments: Type.Optional(Type.Record(Type.String(), Type.Unknown())), requestId: Type.Optional(Type.String()) }),
    async execute(_id, args, signal, _update, context) {
      const value = args.action === "list" ? listAppViews(context.cwd) : args.action === "call" ? await callAppUi(context.cwd, args.instanceId ?? "", args.tool ?? "", args.arguments ?? {}, signal)
        : args.action === "request" ? readExtensionWork(context.cwd, args.requestId ?? "") : await cancelExtensionWork(context.cwd, args.requestId ?? "");
      return { content: [{ type: "text", text: JSON.stringify(value) }], details: value };
    } });
}
