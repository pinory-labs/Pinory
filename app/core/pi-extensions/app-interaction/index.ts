import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { listAppViews, callAppUi, appDiagnostics, reloadAppInstance } from "../../apps/service.ts";
import { readExtensionWork, cancelExtensionWork } from "../../extension-ai.ts";
import { appUiCatalog, openAgentAppUi, closeAgentAppUi } from "../../apps/ui-navigation.ts";
/** Generic view gateway discovers the standard UI schemas declared by live MCP Apps. */
export default function (pi: ExtensionAPI) {
  pi.registerTool({ name: "app_ui", label: "App interface", description: [
    "catalog discovers available App packageId/viewId on demand.",
    "open shows an App in the requesting user's current window, exactly like clicking it, reusing an existing view; it returns only after the UI is ready.",
    "Use open when the user asks to see an App, visible UI state is needed, or human interaction is required. Ordinary backend tools do not need an open UI.",
    "close with packageId/viewId closes that App in the requesting window exactly like its close button, without starting it or stopping its background work.",
    "Close returns closed, already_closed, or confirmation_required. Unsaved changes require the user's existing confirmation; never claim closed on confirmation_required or retry to discard changes.",
    "Background jobs cannot open or close a foreground window. list discovers live views and their actual tools/context; call executes a declared UI tool in an explicit instance.",
    "Opening does not imply UI tool support or permission to repeat business operations. request/cancel manage App Agent work. diagnostics returns bounded metadata.",
    "reload restarts an idle package without unsaved changes; it does not open UI or repeat business operations.",
  ].join(" "),
    parameters: Type.Object({ action: Type.Union([Type.Literal("catalog"), Type.Literal("open"), Type.Literal("close"), Type.Literal("list"), Type.Literal("call"), Type.Literal("request"), Type.Literal("cancel"), Type.Literal("diagnostics"), Type.Literal("reload")]), packageId: Type.Optional(Type.String()), viewId: Type.Optional(Type.String()), data: Type.Optional(Type.Record(Type.String(), Type.Unknown())), instanceId: Type.Optional(Type.String()), tool: Type.Optional(Type.String()), arguments: Type.Optional(Type.Record(Type.String(), Type.Unknown())), requestId: Type.Optional(Type.String()) }),
    async execute(_id, args, signal, _update, context) {
      const value = args.action === "catalog" ? appUiCatalog(context.cwd)
        : args.action === "open" ? await openAgentAppUi(context.cwd, args.packageId ?? "", args.viewId ?? "", args.data, signal)
        : args.action === "close" ? await closeAgentAppUi(context.cwd, args.packageId ?? "", args.viewId ?? "", signal)
        : args.action === "list" ? listAppViews(context.cwd) : args.action === "call" ? await callAppUi(context.cwd, args.instanceId ?? "", args.tool ?? "", args.arguments ?? {}, signal)
        : args.action === "diagnostics" ? appDiagnostics(context.cwd, args.instanceId ?? "") : args.action === "reload" ? await reloadAppInstance(context.cwd, args.instanceId ?? "")
        : args.action === "request" ? readExtensionWork(context.cwd, args.requestId ?? "") : await cancelExtensionWork(context.cwd, args.requestId ?? "");
      return { content: [{ type: "text", text: JSON.stringify(value) }], details: value };
    } });
}
