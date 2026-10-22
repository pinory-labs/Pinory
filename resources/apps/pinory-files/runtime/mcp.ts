import { join } from "node:path";
import { z } from "zod/v4";
import { createAppServer, appResult, type AppMcpContext } from "../../../extension-runtime/app-server.ts";
import { notifyAppDataChanged } from "../../../extension-runtime/app-data-changed.ts";
import { listProjectDirectory, searchProjectFiles, createProjectEntry, moveProjectEntry, deleteProjectEntry } from "./project-files.ts";
import { readFilePreview, saveProjectTextFile } from "./file-api.ts";
const servers = new Map<string, ReturnType<typeof createAppServer>>();
export async function handleMcp(request: Request, context: AppMcpContext): Promise<Response> {
  let server = servers.get(context.projectDir);
  if (!server) {
    const root = context.projectDir, resourceUri = "ui://pinory-files/main.html", ui = { ui: { resourceUri } };
    server = createAppServer({ name: "pinory-files", resourceUri, htmlPath: join(import.meta.dirname, "../ui/dist/index.html"), stateUri: "files://project/state",
      readState: () => listProjectDirectory(root), watchPaths: [root], notifyChanged: () => notifyAppDataChanged("pinory-files", context.projectDir), configure(mcp, changed) {
        mcp.registerTool("files.polish", { description: "Generate a text candidate using the configured model; does not modify files", inputSchema: z.object({ text: z.string().max(100000) }), _meta: { ui: { resourceUri, visibility: ["app"] } } }, async (args, extra) => {
          const progressToken = extra.mcpReq._meta?.progressToken;
          let text = "", progress = 0;
          return appResult(await context.pinory.ai.generate({ prompt: args.text, systemPrompt: "润色用户文本，保持事实和原意，只返回润色后的正文。", signal: extra.mcpReq.signal,
            onText(delta) { text += delta; if (progressToken !== undefined) void extra.mcpReq.notify({ method: "notifications/progress", params: { progressToken, progress: ++progress, message: text } }).catch(() => {}); }
          }));
        });
        mcp.registerTool("files.list", { description: "List a project directory", inputSchema: z.object({ path: z.string().default(""), showHidden: z.boolean().default(false) }), _meta: ui, annotations: { readOnlyHint: true } }, async args => appResult(listProjectDirectory(root, args.path, args)));
        mcp.registerTool("files.search", { description: "Search project filenames", inputSchema: z.object({ query: z.string(), path: z.string().default("") }), _meta: ui, annotations: { readOnlyHint: true } }, async args => appResult(searchProjectFiles(root, args.query, args)));
        mcp.registerTool("files.read", { description: "Read bounded file preview and revision", inputSchema: z.object({ path: z.string() }), _meta: ui, annotations: { readOnlyHint: true } }, async args => appResult(await readFilePreview(root, args.path)));
        mcp.registerTool("files.write", { description: "Save text using the revision from files.read; concurrent changes reject the write", inputSchema: z.object({ path: z.string(), content: z.string(), expectedRevision: z.string() }), _meta: ui }, async args => { saveProjectTextFile(root, args.path, args.content, args.expectedRevision); changed(); return appResult(await readFilePreview(root, args.path)); });
        mcp.registerTool("files.create", { description: "Create a project file or folder", inputSchema: z.object({ parentPath: z.string().default(""), name: z.string(), type: z.enum(["file", "folder"]) }), _meta: ui }, async args => { const entry = createProjectEntry(root, args.parentPath, args.name, args.type); changed(); return appResult({ entry }); });
        mcp.registerTool("files.move", { description: "Move or rename a project entry", inputSchema: z.object({ sourcePath: z.string(), targetDirectoryPath: z.string(), name: z.string().optional() }), _meta: ui }, async args => { const entry = moveProjectEntry(root, args.sourcePath, args.targetDirectoryPath, args.name); changed(); return appResult({ entry }); });
        mcp.registerTool("files.delete", { description: "Delete a project file or directory", inputSchema: z.object({ path: z.string() }), _meta: ui, annotations: { destructiveHint: true } }, async args => { deleteProjectEntry(root, args.path); changed(); return appResult({ deleted: args.path }); });
      } });
    servers.set(context.projectDir, server);
  }
  return server.fetch(request);
}
