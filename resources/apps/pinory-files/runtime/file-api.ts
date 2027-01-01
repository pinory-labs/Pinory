import { randomUUID } from "node:crypto";
import { searchFilesAuthorized, type FileAccess } from "./file-access.ts";
import { readTextPrefix } from "../../../extension-runtime/text.ts";
import type { IncomingMessage, OutgoingHttpHeaders, ServerResponse } from "node:http";
import { closeSync, createReadStream, existsSync, openSync, readSync, statSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { normalizeRelativePathForCompare } from "../../../extension-runtime/path.ts";
import { assertProjectPathWritable, listProjectDirectory, projectFileFromPath, resolveExistingProjectPath } from "./project-files.ts";
import { appDirectoryPages } from './directory-pages.ts';
import { sourceEntry, sourceFileEntry, createEmptyFile } from './source-entry.ts';
import type { WorkspaceFileListing, WorkspaceFileSearch, WorkspaceFileStat } from '../../../extension-runtime/workspace-contract.ts';
import type { JsonValue, PinoryHostApi } from "../../../extension-runtime/pinory-host.ts";

type UiProject = { id: string; path: string };
import { createFilePathClient } from "../../../extension-runtime/file-path-client.ts";
import { createSharedFileReference, parseSharedFileReference } from "../../../extension-runtime/file-references.mjs";
import { readFileImageBufferMetadata, readFileImageMetadata } from "./file-image-preview.ts";
import { browserImageMimeType, svgImageMimeType, svgImagePreviewMaxBytes } from "../../../extension-runtime/browser-image-formats.ts";
import { HttpError, readJsonBody, readString, readOptionalString, readStringArray, readIntegerQuery, readRequiredQueryString, readRequestMimeType, sendJson, contentType } from "../../../extension-runtime/http.ts";
import { downloadMimeType, fileDisposition, fileDownloadSafetyHeaders, mediaMimeTypes, rasterMimeTypeFromHeader } from "../../../extension-runtime/file-download.ts";

/** File transport belongs to the Files App; the host owns runtime invalidation. */
type FileApiOptions = {
  request: IncomingMessage; response: ServerResponse; url: URL;
  project: UiProject;
  access: FileAccess;
  files: PinoryHostApi["files"];
  onFilesChanged?: () => void;
  onProjectFilesChanged: (project: UiProject) => Promise<void>;
};
export async function handleFileApi(options: FileApiOptions): Promise<boolean> {
  try { return await routeFileApi(options); }
  catch (error) {
    if (options.response.headersSent) options.response.destroy(error instanceof Error ? error : undefined);
    else sendJson(options.response, error instanceof HttpError ? error.statusCode : 400, {
      error: error instanceof Error ? error.message : String(error)
    });
    return true;
  }
}

async function routeFileApi(options: FileApiOptions): Promise<boolean> {
  const { request, response, url } = options;
  const operation = url.searchParams.get("operation");
  const project = options.project;
  const files=options.files;
  if (operation === 'sources' && request.method === 'POST') {
    sendJson(response, 200, await files.sources(await readJsonBody(request) as import('../../../extension-runtime/file-source-management.ts').FileSourceManagementRequest));
    return true;
  }
  const pathClient = createFilePathClient(files);
  // Managed operations already understand stable shared references. Preparing
  // a native mount here would add work and bypass their shared-path branches.
  const nativePath = async (path: string) => (await pathClient.toOperationPaths([path]))[0]!;
  const references = async <T extends { path: string }>(entries: T[]): Promise<T[]> => {
    const paths = await pathClient.toReference(entries.map(entry => entry.path));
    return entries.map((entry, index) => ({ ...entry, path: paths[index]! }));
  };
  const sharedEntry = (path: string) => Boolean(parseSharedFileReference(path));
  const sharedChild = (parent: string, name: string) => {
    const parsed = parseSharedFileReference(parent);
    if (!parsed) throw new Error("共享目录引用无效");
    return createSharedFileReference(parsed.id, [parsed.relativePath, name].filter(Boolean).join("/"));
  };
  const sharedName = (path: string) => {
    const relativePath = parseSharedFileReference(path)?.relativePath ?? "";
    return relativePath.split("/").at(-1) || "共享文件";
  };
  async function listShared(path: string, cursor?: string, limit?: number, showHidden?: boolean) {
    const result = await files.request({ action: "list", path, cursor, limit, showHidden }) as WorkspaceFileListing;
    return {
      path: result.path,
      canWrite: result.canWrite,
      ...(result.operations ? { operations: result.operations } : {}),
      entries: result.entries.map(sourceFileEntry),
      ...(result.nextCursor ? { nextCursor: result.nextCursor } : {})
    };
  }
  const access: FileAccess = (path, write, recursive) => options.access(path, write, recursive);
  const queryPath = () => nativePath(url.searchParams.get("path") ?? "");
  async function capabilities<T extends {path:string}>(entries:T[]) {
    const result=await files.request({action:"inspect",paths:entries.map(e=>e.path)}) as {entries:Array<{path:string;canRead:boolean;canWrite:boolean;canDelete:boolean}>};
    const grants=new Map(result.entries.map(e=>[e.path,e]));
    return entries.filter(e=>grants.get(e.path)?.canRead).map(e=>({...e,canWrite:grants.get(e.path)!.canWrite,canDelete:grants.get(e.path)!.canDelete}));
  }
  async function preview(path:string, nativePathValue?:string) {
    const native=nativePathValue??await nativePath(path);
    const result=await readFilePreview(project.path,sharedEntry(path)?path:native,files) as Record<string,JsonValue>;
    const [grant]=await capabilities([{path}]);
    return {...result,path,canWrite:grant?.canWrite===true};
  }
  if(operation==="locations"&&request.method==="GET"){sendJson(response,200,await files.request({action:"locations"}));return true;}
  if(operation==="revision"&&request.method==="GET"){
    const path=await queryPath();
    if(sharedEntry(path)) {
      const entry = await sharedStat(files, path);
      const revision = sharedEditableText(entry) ? (await sharedPreviewBytes(files, path)).version : sharedMetadataVersion(entry);
      sendJson(response, 200, { revision, canWrite: entry.canWrite }); return true;
    }
    await access(path);const file=resolveExistingProjectPath(project.path,path),stat=statSync(file);const revision=isTextPreviewPath(file)?readTextPrefix(file,textPreviewMaxBytes,true).version:`${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}`;const [grant]=await capabilities([{path}]);sendJson(response,200,{revision,canWrite:grant?.canWrite===true});return true;
  }
  async function notifyChanges(project: UiProject, paths: string[]): Promise<boolean> {
    appDirectoryPages.invalidate(project.path);
    options.onFilesChanged?.();
    const reloaded = (await pathClient.toReference(paths)).some(shouldReloadAfterProjectTextFileSave);
    if (reloaded) await options.onProjectFilesChanged(project);
    return reloaded;
  }
  if (operation === "directory" && request.method === "GET") {
    try {
      const directoryPath=await queryPath();
      if(sharedEntry(directoryPath)) {
        sendJson(response,200,await listShared(directoryPath,url.searchParams.get('cursor') ?? undefined,readIntegerQuery(url,"limit"),url.searchParams.get("showHidden")==="1"));
        return true;
      }
      await access(directoryPath);
      const page=listProjectDirectory(project.path, directoryPath, {
        cursor: url.searchParams.get('cursor') ?? undefined,
        limit: readIntegerQuery(url, "limit"),
        showHidden: url.searchParams.get("showHidden") === "1",
        directoriesOnly: url.searchParams.get("foldersOnly") === "1"
      });
      const grants=await capabilities([{path:page.path},...page.entries]);
      const [referencedPage, ...referencedEntries] = await references([page, ...page.entries]);
      const grantsByPath = new Map(grants.map(entry => [entry.path, entry]));
      const entries = page.entries.flatMap((entry, index) => {
        const grant = grantsByPath.get(entry.path);
        return grant ? [{ ...referencedEntries[index]!, canWrite: grant.canWrite, canDelete: grant.canDelete }] : [];
      });
      sendJson(response,200,{...referencedPage!,canWrite:grantsByPath.get(page.path)?.canWrite===true,entries});
    } catch (error) {
      sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
    }
    return true;
  }

  if (operation === "search" && request.method === "GET") {
    try {
      const path=await queryPath();
      if(sharedEntry(path)) {
        const result=await files.request({action:"search",path,query:url.searchParams.get("query")??"",limit:readIntegerQuery(url,"limit"),showHidden:url.searchParams.get("showHidden")==="1"}) as WorkspaceFileSearch;
        const entries=result.entries.map(sourceFileEntry);
        sendJson(response,200,{...result,entries});return true;
      }
      const result=await searchFilesAuthorized(project.path, url.searchParams.get("query") ?? "", {
        path,
        limit: readIntegerQuery(url, "limit"),
        showHidden: url.searchParams.get("showHidden") === "1"
      }, access);
      const grants=await capabilities(result.entries);
      const grantsByPath = new Map(grants.map(entry => [entry.path, entry]));
      const referencedEntries=await references(result.entries);
      const entries=result.entries.flatMap((entry,index)=>{
        const grant=grantsByPath.get(entry.path);
        return grant?[{...referencedEntries[index]!,canWrite:grant.canWrite,canDelete:grant.canDelete}]:[];
      });
      sendJson(response,200,{...result,entries});
    } catch (error) {
      sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
    }
    return true;
  }

  if (operation === "entry" && request.method === "POST") {
    const body = await readJsonBody(request);
    const type = readOptionalString(body, "type");
    if (type !== "file" && type !== "folder") {
      sendJson(response, 400, { error: "Invalid entry type" });
      return true;
    }
    try {
      const name=readString(body,"name");if(!name.trim()||/[\\/\x00-\x1f<>:"|?*]/.test(name)||[".",".."].includes(name))throw new Error("文件名称无效");
      const parent=await nativePath(readOptionalString(body,"parentPath")??"");
      const path=sharedEntry(parent)?sharedChild(parent,name):join(parent,name);
      if (type === 'folder') await files.request({action:'mkdir',path});
      else await createEmptyFile(files,path);
      if(sharedEntry(path)) {
        const entry = await sourceEntry(files,path);
        sendJson(response,200,{entry,reloaded:await notifyChanges(project,[path])});return true;
      }
      const entry = projectFileFromPath(project.path,resolveExistingProjectPath(project.path,path));
      sendJson(response, 200, { entry: (await references([entry]))[0], reloaded: await notifyChanges(project, [entry.path]) });
    } catch (error) {
      sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
    }
    return true;
  }

  if (operation === "move" && request.method === "POST") {
    const body = await readJsonBody(request);
    try {
      const [sourcePath, destination] = await pathClient.toOperationPaths([readString(body, "sourcePath"), readOptionalString(body,"targetDirectoryPath")??""]);
      const name=readOptionalString(body,"name");
      await files.request({action:"move",path:sourcePath,destination,name});
      const targetName=name??(sharedEntry(sourcePath)?sharedName(sourcePath):basename(sourcePath));
      const target=sharedEntry(destination)?sharedChild(destination,targetName):join(destination,targetName);
      const entry=sharedEntry(target)
        ? await sourceEntry(files,target)
        : projectFileFromPath(project.path,resolveExistingProjectPath(project.path,target));
      if(!entry)throw new Error("移动成功，但未能重新读取目标目录");
      sendJson(response, 200, { entry: (await references([entry]))[0], reloaded: await notifyChanges(project, [sourcePath, entry.path]) });
    } catch (error) {
      sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
    }
    return true;
  }

  if (operation === "batch" && request.method === "POST") {
    const body = await readJsonBody(request);
    try {
      const action = readString(body, "action");
      const paths = await pathClient.toOperationPaths(readStringArray(body, "paths"));
      if (action === "delete") {
        await files.request({action:"delete",paths});
        sendJson(response, 200, { action, paths: await pathClient.toReference(paths), reloaded: await notifyChanges(project, paths) });
      } else if (action === "move") {
        const destination=await nativePath(readOptionalString(body,"targetDirectoryPath")??"");
        await files.request({action:"move",paths,destination});
        if(sharedEntry(destination)) {
          const moved=[];
          for (const path of paths) moved.push(await sourceEntry(files,sharedChild(destination,sharedEntry(path)?sharedName(path):basename(path))));
          sendJson(response,200,{action,entries:moved,reloaded:await notifyChanges(project,[...paths,...moved.map(entry=>entry.path)])});return true;
        }
        const entries=paths.map(path=>projectFileFromPath(project.path,resolveExistingProjectPath(project.path,join(destination,sharedEntry(path)?sharedName(path):basename(path)))));
        sendJson(response, 200, { action, entries: await references(entries), reloaded: await notifyChanges(project, [...paths, ...entries.map(entry => entry.path)]) });
      } else {
        sendJson(response, 400, { error: "Invalid project batch action" });
      }
    } catch (error) {
      sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
    }
    return true;
  }

  if (operation === "preview" && request.method === "GET") {
    const path=url.searchParams.get("path") ?? "";
    if(sharedEntry(path)) {
      const result=await readFilePreview(project.path,path,files) as Record<string,JsonValue>;
      const [grant]=await capabilities([{path}]);sendJson(response,200,{...result,canWrite:grant?.canWrite===true});return true;
    }
    const native=await nativePath(path);
    await access(native);
    sendJson(response, 200, await preview(path,native));
    return true;
  }

  if (operation === "download" && request.method === "GET") {
    const path=await queryPath();
    if(sharedEntry(path)) {
      throw new HttpError(501, "共享原件下载需要使用已打开的文件 App 视图");
    }
    await access(path);
    sendFileDownload(
      request,
      response,
      resolveExistingProjectPath(project.path, path),
      url.searchParams.get("inline") === "1" ? "inline" : "attachment"
    );
    return true;
  }

  if (operation === "delete" && request.method === "POST") {
    const body = await readJsonBody(request);
    try {
      await files.request({action:"delete",path:await nativePath(readString(body,"path"))});
      await notifyChanges(project, [readString(body, "path")]);
    } catch (error) {
      sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
      return true;
    }
      sendJson(response, 200, { success: true });
    return true;
  }

  if (operation === "text" && request.method === "PATCH") {
    const body = await readJsonBody(request);
    const relativePath = await nativePath(readString(body, "path"));
    const shouldReload = shouldReloadAfterProjectTextFileSave((await pathClient.toReference([relativePath]))[0]!);
    try {
      if(sharedEntry(relativePath)) await files.request({action:"commit",path:relativePath,text:readString(body,"content"),expectedVersion:readOptionalString(body,"expectedRevision")});
      else await saveProjectTextFile(project.path, relativePath, readString(body, "content"), readOptionalString(body, "expectedRevision"),files);
    } catch (error) {
      sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
      return true;
    }
    if (shouldReload) {
      await options.onProjectFilesChanged(project);
    }
    options.onFilesChanged?.();
    sendJson(response, 200, {
      success: true,
      preview: await preview(relativePath,relativePath),
      reloaded: shouldReload
    });
    return true;
  }

  if (operation === "upload" && request.method === "POST") {
    await handleUploadRequest(request, response, url, project, files, options.onProjectFilesChanged);
    options.onFilesChanged?.();
    return true;
  }
  return false;
}

async function handleUploadRequest(request: IncomingMessage, response: ServerResponse, url: URL, project: UiProject, files:PinoryHostApi['files'],onProjectFilesChanged?: (project: UiProject) => Promise<void>): Promise<void> {
  const name=sanitizeUploadName(readRequiredQueryString(url,'name'));
  const mimeType=url.searchParams.get('mimeType')??readRequestMimeType(request)??contentType(name);
  const requestedDirectory=url.searchParams.get('directory')??'Attachments';
  if(!url.searchParams.has('directory')&&!existsSync(join(project.path,'Attachments')))await files.request({action:'mkdir',path:'Attachments'});
  const directory=(await createFilePathClient(files).toOperationPaths([requestedDirectory]))[0]!;
  let fileName:string,path:string;
  if(isSharedReference(directory)){
    const listing=await files.request({action:'list',path:directory}) as WorkspaceFileListing;
    if(listing.operations?.upload===false)throw new HttpError(400,'此来源不支持受管上传，请使用原生目录工具或在本机系统中上传');
    fileName=getAvailableUploadNameFromNames(listing.entries.map(entry=>entry.name),name);
    path=sharedReferenceChild(directory,fileName);
  }else{
    const uploadDir=resolveExistingProjectPath(project.path,directory);
    if(!statSync(uploadDir).isDirectory())throw new Error('Upload target is not a directory');
    assertProjectPathWritable(project.path,uploadDir);
    fileName=getAvailableUploadName(uploadDir,name);path=join(uploadDir,fileName);
  }
  const result=await files.upload({path,body:request.iterator({destroyOnReturn:false}),contentLength:request.headers['content-length']===undefined?undefined:Number(request.headers['content-length'])});
  const reloaded=shouldReloadAfterProjectTextFileSave(result.path);
  if(reloaded)await onProjectFilesChanged?.(project);
  sendJson(response,200,{name:fileName,path:result.path,relativePath:result.path,reloaded,mimeType});
}

export function sendFileDownload(
  request: IncomingMessage,
  response: ServerResponse,
  filePath: string,
  disposition: "attachment" | "inline" = "attachment"
): void {
  const stats = statSync(filePath);
  const inline = disposition === "inline";
  const mimeType = downloadMimeType(filePath, readFileHeader(filePath));
  if (inline && mimeType === svgImageMimeType && stats.size > svgImagePreviewMaxBytes) {
    throw new HttpError(413, "SVG 超过预览大小，请下载后查看。");
  }
  const etag = `"${stats.size.toString(16)}-${Math.trunc(stats.mtimeMs).toString(16)}"`;
  const headers: OutgoingHttpHeaders = {
    "Content-Type": mimeType,
    "Content-Disposition": fileDisposition(disposition, basename(filePath)),
    "Content-Length": stats.size,
    "Cache-Control": inline ? "private, no-cache" : "no-store",
    ...(inline ? { ETag: etag, "Last-Modified": stats.mtime.toUTCString() } : {}),
    ...fileDownloadSafetyHeaders(mimeType)
  };

  if (inline && request.headers["if-none-match"] === etag) {
    delete headers["Content-Length"];
    response.writeHead(304, headers);
    response.end();
    return;
  }

  response.writeHead(200, headers);
  const stream = createReadStream(filePath);
  response.on("close", () => stream.destroy());
  stream.on("error", (error) => response.destroy(error));
  stream.pipe(response);
}

const textPreviewMaxBytes = 256 * 1024;
const binaryPreviewMaxBytes = 10 * 1024 * 1024;
const managedPreviewReadMaxBytes = 15 * 1024 * 1024;


function filePreviewMimeType(filePath: string): string {
  return previewMimeType(filePath, readFileHeader(filePath));
}

function previewMimeType(path: string, header: Buffer): string {
  return rasterMimeTypeFromHeader(header) ?? browserImageMimeType(path) ?? mediaMimeTypes[extname(path).toLowerCase()] ?? textMimeType(path);
}

function readFileHeader(filePath: string, length = 64): Buffer {
  const fd = openSync(filePath, "r");
  try {
    const buffer = Buffer.alloc(length);
    const bytesRead = readSync(fd, buffer, 0, length, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    closeSync(fd);
  }
}

const previewLanguages: Record<string, string> = {
  ".bash": "bash",
  ".c": "c",
  ".cmd": "batch",
  ".cpp": "cpp",
  ".cs": "csharp",
  ".css": "css",
  ".env": "bash",
  ".go": "go",
  ".h": "c",
  ".hpp": "cpp",
  ".htm": "html",
  ".html": "html",
  ".java": "java",
  ".js": "javascript",
  ".json": "json",
  ".jsonl": "json",
  ".jsx": "javascript",
  ".kt": "kotlin",
  ".less": "css",
  ".md": "markdown",
  ".mdx": "markdown",
  ".mjs": "javascript",
  ".ps1": "powershell",
  ".py": "python",
  ".pyi": "python",
  ".rb": "ruby",
  ".rs": "rust",
  ".scss": "css",
  ".sh": "bash",
  ".sql": "sql",
  ".swift": "swift",
  ".toml": "toml",
  ".ts": "typescript",
  ".tsx": "typescript",
  ".txt": "text",
  ".xml": "xml",
  ".yaml": "yaml",
  ".yml": "yaml"
};

function resolveProjectFilePath(projectDir: string, relativePath: string): string {
  return resolveExistingProjectPath(projectDir, relativePath);
}

const sharedStat = (files: PinoryHostApi["files"], path: string) => files.request({ action: "stat", path }) as Promise<WorkspaceFileStat>;
const sharedPreviewBytes = (files: PinoryHostApi["files"], path: string) =>
  files.request({ action: "readBinary", path }) as Promise<{ contentBase64: string; version: string }>;
const sharedMetadataVersion = (entry: WorkspaceFileStat) => `${entry.modifiedAt}:${entry.size}`;
const sharedEditableText = (entry: WorkspaceFileStat) => !entry.directory && isTextPreviewPath(entry.name) && entry.size <= textPreviewMaxBytes;

export async function readFilePreview(projectDir: string, relativePath: string, files?:PinoryHostApi["files"]): Promise<JsonValue> {
  const shared = parseSharedFileReference(relativePath);
  if (shared) {
    if(!files)throw new Error("读取共享文件需要经过 Pinory Core 文件接口");
    const entry = await sharedStat(files, relativePath);
    const { name, size } = entry, ext = extname(name).toLowerCase();
    const base = { revision: sharedMetadataVersion(entry), path: relativePath, name, size, language: previewLanguage(name) };
    const known = entry.directory ? "inode/directory" : previewMimeType(name, Buffer.alloc(0));
    if (known.startsWith("video/") || known.startsWith("audio/") || known === "application/pdf")
      return { ...base, mime: known, kind: known === "application/pdf" ? "pdf" : known.split("/")[0]! };
    if (entry.directory || size > managedPreviewReadMaxBytes || ext === ".docx" && size > binaryPreviewMaxBytes)
      return { ...base, mime: known, kind: "binary", message: "Preview unavailable" };
    const result = await sharedPreviewBytes(files, relativePath);
    const bytes = Buffer.from(result.contentBase64, "base64");
    const mime=previewMimeType(name,bytes.subarray(0,64));
    const metadata = { ...base, mime, revision: sharedEditableText(entry) ? result.version : base.revision };
    if(mime.startsWith("image/"))return{...metadata,kind:"image",...await readFileImageBufferMetadata(bytes,mime)};
    if(ext===".docx"){
      if(bytes.length>binaryPreviewMaxBytes)return{...metadata,kind:"binary",message:"Preview unavailable"};
      try{const mammoth=(await import("mammoth")).default;const converted=await mammoth.convertToHtml({buffer:bytes},{convertImage:mammoth.images.dataUri});const message=converted.messages.map(item=>item.message).filter(Boolean).join("\n");return{...metadata,kind:"docx",content:converted.value,...(message?{message}:{})};}
      catch{return{...metadata,kind:"binary",message:"Preview unavailable"};}
    }
    if(!isTextPreviewPath(name))return{...metadata,kind:"binary",message:"Preview unavailable"};
    const truncated=bytes.length>textPreviewMaxBytes;
    return{...metadata,kind:"text",content:bytes.subarray(0,textPreviewMaxBytes).toString("utf8"),...(truncated?{truncated:true}:{})};
  }
  const filePath = resolveProjectFilePath(projectDir, relativePath);
  const stats = statSync(filePath);
  const ext = extname(filePath).toLowerCase();
  const language = previewLanguage(filePath);
  if (stats.isDirectory()) {
    return {
      kind: "binary",
      path: filePath,
      name: basename(filePath),
      size: 0,
      mime: "inode/directory",
      language: "folder",
      message: "Preview unavailable"
    };
  }
  const mime = filePreviewMimeType(filePath);
  const base = {
    revision: `${stats.mtimeMs}:${stats.ctimeMs}:${stats.size}`,
    path: filePath,
    name: basename(filePath),
    size: stats.size,
    mime,
    language
  };
  if (mime.startsWith("image/")) {
    return { ...base, kind: "image", ...await readFileImageMetadata(filePath, stats.size, mime) };
  }
  if (mime.startsWith("video/")) {
    return { ...base, kind: "video" };
  }
  if (mime.startsWith("audio/")) {
    return { ...base, kind: "audio" };
  }
  if (mime === "application/pdf") {
    return { ...base, kind: "pdf" };
  }
  if (ext === ".docx") {
    if (stats.size > binaryPreviewMaxBytes) {
      return { ...base, kind: "binary", message: "Preview unavailable" };
    }
    try {
      const mammoth = (await import("mammoth")).default;
      const result = await mammoth.convertToHtml(
        { path: filePath },
        { convertImage: mammoth.images.dataUri }
      );
      const message = result.messages.map((item) => item.message).filter(Boolean).join("\n");
      return message
        ? { ...base, kind: "docx", content: result.value, message }
        : { ...base, kind: "docx", content: result.value };
    } catch (error) {
      return {
        ...base,
        kind: "binary",
        message: "Preview unavailable"
      };
    }
  }
  if (!isTextPreviewPath(filePath)) {
    return { ...base, kind: "binary", message: "Preview unavailable" };
  }
  const preview = readTextPrefix(filePath, textPreviewMaxBytes, true);
  return { ...base, ...(preview.version ? { revision: preview.version } : {}), kind: "text", content: preview.content, ...(preview.truncated ? { truncated: true } : {}) };
}

function textMimeType(filePath: string): string {
  const ext = extname(filePath).toLowerCase();
  if (previewLanguages[ext]) return "text/plain";
  return "application/octet-stream";
}

function previewLanguage(filePath: string): string {
  const base = basename(filePath).toLowerCase();
  if (base.endsWith(".docx")) return "docx";
  if (base === "dockerfile" || base.startsWith("dockerfile.")) return "dockerfile";
  if (base === "makefile" || base === "gnumakefile") return "makefile";
  if (base === ".env" || base.startsWith(".env.")) return "bash";
  return previewLanguages[extname(filePath).toLowerCase()] ?? "text";
}

function isTextPreviewPath(filePath: string): boolean {
  const ext = extname(filePath).toLowerCase();
  const base = basename(filePath).toLowerCase();
  return Boolean(previewLanguages[ext]) || base === "dockerfile" || base.startsWith("dockerfile.") || base === "makefile" || base === "gnumakefile" || base === ".env" || base.startsWith(".env.");
}

export async function saveProjectTextFile(projectDir: string, relativePath: string, content: string, expectedRevision: string|undefined,files:PinoryHostApi["files"]): Promise<void> {
  if (parseSharedFileReference(relativePath)) {
    if (typeof expectedRevision !== "string" || !expectedRevision) throw new Error("保存原件需要打开时的版本");
    const bytes=Buffer.from(content,"utf8");
    if(bytes.length>textPreviewMaxBytes)throw new Error("编辑内容超过 256 KB，请使用支持更大文件的编辑器；当前草稿已保留");
    if(!isTextPreviewPath(sharedReferenceName(relativePath)))throw new Error("Invalid request");
    await files.request({action:"commit",path:relativePath,text:content,expectedVersion:expectedRevision});
    return;
  }
  const filePath = resolveProjectFilePath(projectDir, relativePath);
  assertProjectPathWritable(projectDir, filePath);
  if (!existsSync(filePath)) {
    throw new Error("Invalid request");
  }
  const stats = statSync(filePath);
  if (!stats.isFile()) {
    throw new Error("Invalid request");
  }
  if (stats.size > textPreviewMaxBytes) throw new Error("文件已超过文本编辑大小限制；当前草稿已保留");
  if (typeof expectedRevision !== "string" || !expectedRevision) throw new Error("保存原件需要打开时的版本");
  if (!isTextPreviewPath(filePath)) {
    throw new Error("Invalid request");
  }
  const bytes = Buffer.from(content, "utf8");
  if (bytes.length > textPreviewMaxBytes) throw new Error("编辑内容超过 256 KB，请使用支持更大文件的编辑器；当前草稿已保留");
  await files.request({action:"commit",path:filePath,text:content,expectedVersion:expectedRevision});
}

function isSharedReference(path: string): boolean { return Boolean(parseSharedFileReference(path)); }
function sharedReferenceName(path: string): string {
  const parsed=parseSharedFileReference(path);
  return parsed?.relativePath.split("/").at(-1) || "共享文件";
}
function sharedReferenceChild(parent: string,name: string): string {
  const parsed=parseSharedFileReference(parent);
  if(!parsed)throw new Error("共享目录引用无效");
  return createSharedFileReference(parsed.id,[parsed.relativePath,name].filter(Boolean).join("/"));
}
function getAvailableUploadNameFromNames(existing: string[], name: string): string {
  const names=new Set(existing);
  if(!names.has(name))return name;
  const extension=extname(name),stem=extension?name.slice(0,-extension.length):name;
  for(let index=1;index<10_000;index++){const candidate=`${stem}-${index}${extension}`;if(!names.has(candidate))return candidate;}
  return `${stem}-${randomUUID().slice(0,8)}${extension}`;
}

function shouldReloadAfterProjectTextFileSave(relativePath: string): boolean {
  const normalizedPath = normalizeRelativePathForCompare(relativePath);
  if (normalizedPath === ".pi") return true;
  if ([
    ".pi/settings.json",
    ".pi/agents.md",
    ".pi/append_system.md",
    ".pi/system.md"
  ].includes(normalizedPath)) {
    return true;
  }
  return [
    ".pi/prompts/",
    ".pi/skills/",
    ".pi/extensions/",
    ".pi/apps/"
  ].some((prefix) => normalizedPath === prefix.slice(0, -1) || normalizedPath.startsWith(prefix));
}

function sanitizeUploadName(name: string): string {
  const safeName = basename(name).replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").trim();
  if (safeName === "." || safeName === "..") throw new HttpError(400, "Invalid upload name");
  return safeName || "attachment";
}

function getAvailableUploadName(uploadDir: string, name: string): string {
  if (!existsSync(join(uploadDir, name))) return name;

  const extension = extname(name);
  const stem = extension ? name.slice(0, -extension.length) : name;
  for (let index = 1; index < 10_000; index += 1) {
    const candidate = `${stem}-${index}${extension}`;
    if (!existsSync(join(uploadDir, candidate))) return candidate;
  }
  return `${stem}-${randomUUID().slice(0, 8)}${extension}`;
}
