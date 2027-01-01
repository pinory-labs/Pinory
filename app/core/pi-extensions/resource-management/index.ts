import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

export default function resourceManagement(pi: ExtensionAPI) {
  pi.registerTool({
    name: "manage_resource", label: "管理扩展",
    description: "Manage Apps, plugins and Skills without browser login. list discovers installed paths; export copies distributable code to a NEW project work directory (check omitted files, prepare dependencies/build); preview validates sourcePath and shows target; install uses the same host transaction as UI import, stopping old resources, replacing and refreshing, restoring on failure. uninstall uses kind and installedPath from list; it requires scoped authorization, keeps data by default and deletes non-shared data only with explicit deleteData: true. Global uninstall requires scope: global. Default scope is project; overwrite must be explicit. Do not edit installed App/plugin packages directly. Project standalone Skills remain editable with normal file tools. Does not enable packages or grant permissions. App/plugin delegated callers cannot use this tool.",
    parameters: Type.Object({
      action: Type.Union([Type.Literal("list"), Type.Literal("export"), Type.Literal("preview"), Type.Literal("install"), Type.Literal("uninstall")]),
      kind: Type.Optional(Type.Union([Type.Literal("app"), Type.Literal("plugin"), Type.Literal("skill")])),
      scope: Type.Optional(Type.Union([Type.Literal("project"), Type.Literal("global")])),
      sourcePath: Type.Optional(Type.String()), installedPath: Type.Optional(Type.String()),
      destination: Type.Optional(Type.String()), overwrite: Type.Optional(Type.Boolean()),
      deleteData: Type.Optional(Type.Boolean({ description: "For uninstall only. Default false keeps data. Set true only when the user asks to delete data; shared data is kept." })),
      contents: Type.Optional(Type.Union([Type.Literal("light"), Type.Literal("bundled")], {
        description: "Export a finished sourcePath directory to a new destination. Default light for publication. Use bundled only on explicit request; it fetches missing locked archives. Use installedPath alone for an editable copy."
      })),
      target: Type.Optional(Type.String({ description: "Delivery target for export from sourcePath, e.g. linux-x64 or win32-arm64. Defaults to the actual project runner." })),
      offline: Type.Optional(Type.Boolean({ description: "For preview/install: require complete local dependencies and preinstalled runtimes. Never download missing files." }))
    }),
    async execute(_id, args, signal, _update, context) {
      const { manageAgentResource } = await import("../../agent-resource-management.ts");
      const value = await manageAgentResource({ projectDir: context.cwd, sessionId: context.sessionManager.getSessionId(), signal }, args);
      return { content: [{ type: "text", text: JSON.stringify(value) }], details: {} };
    }
  });
}
