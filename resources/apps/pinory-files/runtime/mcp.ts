import { createFileAccess, searchFilesAuthorized } from "./file-access.ts";
import { basename, join } from "node:path";
import { z } from "zod/v4";
import { createAppServer, appResult, type AppMcpContext } from "../../../extension-runtime/app-server.ts";
import { notifyAppDataChanged } from "../../../extension-runtime/app-data-changed.ts";
import { createFilePathClient } from "../../../extension-runtime/file-path-client.ts";
import { createSharedFileReference, parseSharedFileReference } from "../../../extension-runtime/file-references.mjs";
import { listProjectDirectory, projectFileFromPath, resolveExistingProjectPath } from "./project-files.ts";
import { readFilePreview, saveProjectTextFile } from "./file-api.ts";
import { appDirectoryPages } from './directory-pages.ts';
import { sourceEntry, sourceFileEntry, createEmptyFile } from './source-entry.ts';
import type { WorkspaceFileListing, WorkspaceFileSearch } from '../../../extension-runtime/workspace-contract.ts';

const servers = new Map<string, ReturnType<typeof createAppServer>>();

export async function handleMcp(request: Request, context: AppMcpContext): Promise<Response> {
  let server = servers.get(context.projectDir);
  if (!server) {
    const files = context.pinory.files;
    const paths = createFilePathClient(files);
    const toNative = async (path: string) => (await paths.toOperationPaths([path]))[0]!;
    const isShared = (path: string) => Boolean(parseSharedFileReference(path));
    const childOf = (parent: string, name: string) => {
      const parsed=parseSharedFileReference(parent);
      if(!parsed)throw new Error("共享目录引用无效");
      return createSharedFileReference(parsed.id,[parsed.relativePath,name].filter(Boolean).join("/"));
    };
    const toReferences = async <T extends { path: string }>(entries: T[]): Promise<T[]> => {
      const converted = await paths.toReference(entries.map(entry => entry.path));
      return entries.map((entry, index) => ({ ...entry, path: converted[index]! }));
    };
    const nativeAccess = createFileAccess(context.projectDir, context.pinory.security.enforceExecution);
    const access: typeof nativeAccess = nativeAccess;
    const directory = async (path = "", options: { cursor?: string; limit?: number; showHidden?: boolean } = {}) => {
      const native = await toNative(path);
      if(isShared(native)) {
        const result=await files.request({action:"list",path:native,cursor:options.cursor,limit:options.limit,showHidden:options.showHidden}) as WorkspaceFileListing;
        return {...result,entries:result.entries.map(sourceFileEntry)};
      }
      await nativeAccess(native, false);
      const page = listProjectDirectory(context.projectDir, native, options);
      const [referencedPage] = await toReferences([page]);
      const entries = await toReferences(page.entries);
      return { ...referencedPage!, entries };
    };
    const preview = async (path: string, nativePath?: string) => {
      const native=nativePath??await toNative(path);
      const result = await readFilePreview(context.projectDir, native, files) as { path: string };
      return { ...result, path };
    };
    const root = context.projectDir;
    const resourceUri = "ui://pinory-files/main.html";
    const ui = { ui: { resourceUri } };

    server = createAppServer({
      name: "pinory-files",
      resourceUri,
      htmlPath: join(import.meta.dirname, "../ui/dist/index.html"),
      stateUri: "files://project/state",
      readState: async () => directory(),
      watchPaths: [root],
      notifyChanged: () => notifyAppDataChanged("pinory-files", context.projectDir, true),
      configure(mcp, notifyChanged) {
        const changed = () => { appDirectoryPages.invalidate(context.projectDir); notifyChanged(); };
        mcp.registerTool("files.polish", {
          description: "Generate a text candidate using the configured model; does not modify files",
          inputSchema: z.object({ text: z.string().max(100000) }),
          _meta: { ui: { resourceUri, visibility: ["app"] } }
        }, async (args, extra) => {
          const progressToken = extra.mcpReq._meta?.progressToken;
          let text = "", progress = 0;
          return appResult(await context.pinory.ai.generate({
            prompt: args.text,
            systemPrompt: "润色用户文本，保持事实和原意，只返回润色后的正文。",
            signal: extra.mcpReq.signal,
            onText(delta) {
              text += delta;
              if (progressToken !== undefined) void extra.mcpReq.notify({
                method: "notifications/progress",
                params: { progressToken, progress: ++progress, message: text }
              }).catch(() => {});
            }
          }));
        });

        mcp.registerTool("files.list", {
          description: "List a project directory",
          inputSchema: z.object({ path: z.string().default(""), cursor: z.string().optional(), limit: z.number().int().min(1).max(500).optional(), showHidden: z.boolean().default(false) }),
          _meta: ui,
          annotations: { readOnlyHint: true }
        }, async args => appResult(await directory(args.path, args)));

        mcp.registerTool("files.search", {
          description: "Search project filenames",
          inputSchema: z.object({ query: z.string(), path: z.string().default("") }),
          _meta: ui,
          annotations: { readOnlyHint: true }
        }, async args => {
          const path=await toNative(args.path);
          if(isShared(path)) {
            const result=await files.request({action:"search",path,query:args.query,limit:200}) as WorkspaceFileSearch;
            return appResult({...result,entries:result.entries.map(sourceFileEntry)});
          }
          const result = await searchFilesAuthorized(root, args.query, { ...args, path: await toNative(args.path) }, access);
          return appResult({ ...result, entries: await toReferences(result.entries) });
        });

        mcp.registerTool("files.read", {
          description: "Read bounded file preview and revision",
          inputSchema: z.object({ path: z.string() }),
          _meta: ui,
          annotations: { readOnlyHint: true }
        }, async args => {
          const path = await toNative(args.path);
          if(!isShared(path))await access(path);
          return appResult(await preview(args.path, path));
        });

        mcp.registerTool("files.write", {
          description: "Save text using the revision from files.read; concurrent changes reject the write",
          inputSchema: z.object({ path: z.string(), content: z.string(), expectedRevision: z.string() }),
          _meta: ui
        }, async args => {
          const path = await toNative(args.path);
          await saveProjectTextFile(root, path, args.content, args.expectedRevision, files);
          changed();
          return appResult(await preview(args.path, path));
        });

        mcp.registerTool("files.create", {
          description: "Create a project file or folder",
          inputSchema: z.object({
            parentPath: z.string().default(""),
            name: z.string().min(1).refine(name => !/[\\/\x00-\x1f<>:"|?*]/.test(name)
              && ![".", ".."].includes(name) && Boolean(name.trim()), "文件名称无效"),
            type: z.enum(["file", "folder"])
          }),
          _meta: ui
        }, async args => {
          const parent=await toNative(args.parentPath),target=isShared(parent)?childOf(parent,args.name):join(parent,args.name);
          if (args.type === 'folder') await files.request({ action: 'mkdir', path: target });
          else await createEmptyFile(files,target);
          if(isShared(target)) {
            const entry = await sourceEntry(files,target);
            changed();return appResult({entry});
          }
          const entry = projectFileFromPath(root, resolveExistingProjectPath(root, target));
          changed();
          return appResult({ entry: (await toReferences([entry]))[0] });
        });

        mcp.registerTool("files.move", {
          description: "Move or rename a project entry",
          inputSchema: z.object({ sourcePath: z.string(), targetDirectoryPath: z.string(), name: z.string().optional() }),
          _meta: ui
        }, async args => {
          const [source, destination] = await paths.toOperationPaths([args.sourcePath, args.targetDirectoryPath]);
          await files.request({ action: "move", path: source!, destination: destination!, name: args.name });
          if(isShared(destination!)) {
            const sourceName=parseSharedFileReference(source!)?.relativePath.split('/').at(-1)??basename(source!);
            const entry=await sourceEntry(files,childOf(destination!,args.name??sourceName));
            changed();return appResult({entry});
          }
          const entry = projectFileFromPath(root, resolveExistingProjectPath(root,
            join(destination!, args.name ?? basename(source!))));
          changed();
          return appResult({ entry: (await toReferences([entry]))[0] });
        });

        mcp.registerTool("files.delete", {
          description: "Delete a project file or directory",
          inputSchema: z.object({ path: z.string() }),
          _meta: ui,
          annotations: { destructiveHint: true }
        }, async args => {
          await files.request({ action: "delete", path: await toNative(args.path) });
          changed();
          return appResult({ deleted: args.path });
        });
      }
    });
    servers.set(context.projectDir, server);
  }
  return server.fetch(request);
}
