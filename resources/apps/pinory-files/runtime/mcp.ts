import { createFileAccess, searchFilesAuthorized } from "./file-access.ts";
import { join, basename } from "node:path";
import { z } from "zod/v4";
import { createAppServer, appResult, type AppMcpContext } from "../../../extension-runtime/app-server.ts";
import { notifyAppDataChanged } from "../../../extension-runtime/app-data-changed.ts";
import { listProjectDirectory, projectFileFromPath, resolveExistingProjectPath } from "./project-files.ts";
import { readFilePreview, saveProjectTextFile } from "./file-api.ts";
const servers = new Map<string, ReturnType<typeof createAppServer>>();
export async function handleMcp(request: Request, context: AppMcpContext): Promise<Response> {
  let server = servers.get(context.projectDir);
  if (!server) {
    const files = context.pinory.files;
    const nativePath = files.nativePath;
    const reference = <T extends { path: string }>(entry: T): T => ({ ...entry, path: files.referencePath(entry.path) });
    const nativeAccess = createFileAccess(context.projectDir, context.pinory.security.enforceExecution);
    const access: typeof nativeAccess = (path, write, recursive) => nativeAccess(nativePath(path), write, recursive);
    const directory = (path = "", options = {}) => { const page = listProjectDirectory(context.projectDir, nativePath(path), options); return { ...reference(page), entries: page.entries.map(reference) }; };
    const preview = async (path: string) => reference(await readFilePreview(context.projectDir, nativePath(path)) as { path: string });
    const root = context.projectDir, resourceUri = "ui://pinory-files/main.html", ui = { ui: { resourceUri } };
    server = createAppServer({ name: "pinory-files", resourceUri, htmlPath: join(import.meta.dirname, "../ui/dist/index.html"), stateUri: "files://project/state",
      readState: async () => { await access(""); return directory(); }, watchPaths: [root], notifyChanged: () => notifyAppDataChanged("pinory-files", context.projectDir, true), configure(mcp, changed) {
        mcp.registerTool("files.polish", { description: "Generate a text candidate using the configured model; does not modify files", inputSchema: z.object({ text: z.string().max(100000) }), _meta: { ui: { resourceUri, visibility: ["app"] } } }, async (args, extra) => {
          const progressToken = extra.mcpReq._meta?.progressToken;
          let text = "", progress = 0;
          return appResult(await context.pinory.ai.generate({ prompt: args.text, systemPrompt: "润色用户文本，保持事实和原意，只返回润色后的正文。", signal: extra.mcpReq.signal,
            onText(delta) { text += delta; if (progressToken !== undefined) void extra.mcpReq.notify({ method: "notifications/progress", params: { progressToken, progress: ++progress, message: text } }).catch(() => {}); }
          }));
        });
        mcp.registerTool("files.list", { description: "List a project directory", inputSchema: z.object({ path: z.string().default(""), showHidden: z.boolean().default(false) }), _meta: ui, annotations: { readOnlyHint: true } }, async args => { await access(args.path); return appResult(directory(args.path, args)); });
        mcp.registerTool("files.search", { description: "Search project filenames", inputSchema: z.object({ query: z.string(), path: z.string().default("") }), _meta: ui, annotations: { readOnlyHint: true } }, async args => { const result = await searchFilesAuthorized(root, args.query, { ...args, path: nativePath(args.path) }, access); return appResult({ ...result, entries: result.entries.map(reference) }); });
        mcp.registerTool("files.read", { description: "Read bounded file preview and revision", inputSchema: z.object({ path: z.string() }), _meta: ui, annotations: { readOnlyHint: true } }, async args => { await access(args.path); return appResult(await preview(args.path)); });
        mcp.registerTool("files.write", { description: "Save text using the revision from files.read; concurrent changes reject the write", inputSchema: z.object({ path: z.string(), content: z.string(), expectedRevision: z.string() }), _meta: ui }, async args => { await saveProjectTextFile(root, nativePath(args.path), args.content, args.expectedRevision, context.pinory.files); changed(); return appResult(await preview(args.path)); });
        mcp.registerTool("files.create", { description: "Create a project file or folder", inputSchema: z.object({ parentPath: z.string().default(""), name: z.string().min(1).refine(name=>!/[\\/\x00-\x1f<>:"|?*]/.test(name)&&![".",".."].includes(name)&&Boolean(name.trim()),"文件名称无效"), type: z.enum(["file", "folder"]) }), _meta: ui }, async args => { const path=join(nativePath(args.parentPath),args.name); await context.pinory.files.request(args.type==="folder"?{action:"mkdir",path}:{action:"commit",path,text:""}); const entry=projectFileFromPath(root,resolveExistingProjectPath(root,path)); changed(); return appResult({ entry: reference(entry) }); });
        mcp.registerTool("files.move", { description: "Move or rename a project entry", inputSchema: z.object({ sourcePath: z.string(), targetDirectoryPath: z.string(), name: z.string().optional() }), _meta: ui }, async args => { await context.pinory.files.request({action:"move",path:args.sourcePath,destination:args.targetDirectoryPath,name:args.name}); const entry=projectFileFromPath(root,resolveExistingProjectPath(root,join(nativePath(args.targetDirectoryPath),args.name??basename(nativePath(args.sourcePath))))); changed(); return appResult({ entry: reference(entry) }); });
        mcp.registerTool("files.delete", { description: "Delete a project file or directory", inputSchema: z.object({ path: z.string() }), _meta: ui, annotations: { destructiveHint: true } }, async args => { await context.pinory.files.request({action:"delete",path:args.path}); changed(); return appResult({ deleted: args.path }); });
      } });
    servers.set(context.projectDir, server);
  }
  return server.fetch(request);
}
