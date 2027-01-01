import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { listAppViews, callAppUi, appDiagnostics, reloadAppInstance } from "../../apps/service.ts";
import { readExtensionWork, cancelExtensionWork } from "../../extension-ai.ts";
import { appUiCatalog, openAgentAppUi, closeAgentAppUi, requestAgentAppView } from "../../apps/ui-navigation.ts";
/** Generic view gateway discovers the standard UI schemas declared by live MCP Apps. */
export default function (pi: ExtensionAPI) {
  pi.registerTool({ name: "app_ui", label: "App interface", description: [
    "catalog discovers available App packageId/viewId on demand.",
    "open shows an App in the requesting user's current window, exactly like clicking it, reusing an existing view; it returns only after the UI is ready.",
    "Use open when the user asks to see an App, visible UI state is needed, or human interaction is required. Ordinary backend tools do not need an open UI.",
    "status with packageId/viewId reads the requesting window's view state and tracked draft/busy flags without opening anything. Use it to distinguish closed, ready, and reload_required, including when list has no live instance.",
    "reload with packageId/viewId reloads an already-open tab in place, including a stale tab. It discards unsaved edits in that tab without saving or prompting, including when you choose to reload it yourself. Inform the user if you know the tab has unsaved edits, but do not wait for confirmation. Other views' drafts or active operations can block the reload. It does not open a closed tab or repeat a business operation, and returns ready only after the replacement UI starts.",
    "close with packageId/viewId closes that App in the requesting window without starting it or stopping its background work. Omit closeMode for the ordinary close button behavior.",
    "Use closeMode save if asked to save and close. The App owns saving. If it needs a destination, encounters a conflict, or cannot confirm the draft was saved, it stays open.",
    "Use closeMode discard only if the user explicitly asks to discard and close. A standalone /discard-and-close <packageId>:<viewId> from the user authorizes that one draft; otherwise unsaved changes require confirmation. Never retry to discard or claim the view closed unless status is closed or already_closed.",
    "Background jobs cannot inspect or navigate a foreground window. list discovers live views and their actual tools/context; call executes a declared UI tool in an explicit instance.",
    "Opening does not imply UI tool support or permission to repeat business operations. request/cancel manage App Agent work. diagnostics returns bounded metadata.",
    "reload with instanceId alone retains its backend-only behavior: restart an idle, clean package without remounting any view.",
  ].join(" "),
    parameters: Type.Object({ action: Type.Union([Type.Literal("catalog"), Type.Literal("open"), Type.Literal("status"), Type.Literal("close"), Type.Literal("list"), Type.Literal("call"), Type.Literal("request"), Type.Literal("cancel"), Type.Literal("diagnostics"), Type.Literal("reload")]), packageId: Type.Optional(Type.String()), viewId: Type.Optional(Type.String()), closeMode: Type.Optional(Type.Union([Type.Literal("normal"), Type.Literal("save"), Type.Literal("discard")])), data: Type.Optional(Type.Record(Type.String(), Type.Unknown())), instanceId: Type.Optional(Type.String()), tool: Type.Optional(Type.String()), arguments: Type.Optional(Type.Record(Type.String(), Type.Unknown())), requestId: Type.Optional(Type.String()) }),
    async execute(_id, args, signal, _update, context) {
      const foreground = args.action === "status" || args.action === "reload" && (args.packageId !== undefined || args.viewId !== undefined);
      if (foreground && (!args.packageId || !args.viewId || args.instanceId !== undefined))
        throw new Error("App foreground status/reload requires packageId and viewId, without instanceId");
      const value = args.action === "catalog" ? appUiCatalog(context.cwd)
        : args.action === "open" ? await openAgentAppUi(context.cwd, args.packageId ?? "", args.viewId ?? "", args.data, signal)
        : args.action === "close" ? await closeAgentAppUi(context.cwd, args.packageId ?? "", args.viewId ?? "", signal, args.closeMode)
        : (args.action === "status" || args.action === "reload") && foreground
          ? await requestAgentAppView(context.cwd, args.packageId!, args.viewId!, args.action, signal)
        : args.action === "list" ? listAppViews(context.cwd) : args.action === "call" ? await callAppUi(context.cwd, args.instanceId ?? "", args.tool ?? "", args.arguments ?? {}, signal)
        : args.action === "diagnostics" ? appDiagnostics(context.cwd, args.instanceId ?? "") : args.action === "reload" ? await reloadAppInstance(context.cwd, args.instanceId ?? "")
        : args.action === "request" ? readExtensionWork(context.cwd, args.requestId ?? "") : await cancelExtensionWork(context.cwd, args.requestId ?? "");
      return { content: [{ type: "text", text: JSON.stringify(value) }], details: value };
    } });
}
