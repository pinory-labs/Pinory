import { randomUUID } from "node:crypto";
import { searchFilesAuthorized, type FileAccess } from "./file-access.ts";
import { readTextPrefix } from "../../../extension-runtime/text.ts";
import type { IncomingMessage, OutgoingHttpHeaders, ServerResponse } from "node:http";
import { closeSync, createReadStream, existsSync, openSync, readSync, statSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { normalizeRelativePathForCompare } from "../../../extension-runtime/path.ts";
import { assertProjectPathWritable, listProjectDirectory, projectFileFromPath, resolveExistingProjectPath } from "./project-files.ts";
import type { JsonValue, PinoryHostApi } from "../../../extension-runtime/pinory-host.ts";

type UiProject = { id: string; path: string };
import { estimateBase64DecodedBytes } from "../../../extension-runtime/media.ts";
import { readFileImageMetadata } from "./file-image-preview.ts";
import { HttpError, requestBodyMaxBytes, readJsonBody, readBinaryBody, readString, readOptionalString, readStringArray, readIntegerQuery, readRequiredQueryString, readRequestMimeType, isJsonRequest, sendJson, contentType } from "../../../extension-runtime/http.ts";

/** File transport belongs to the Files App; the host owns runtime invalidation. */
export async function handleFileApi(options: {
  request: IncomingMessage; response: ServerResponse; url: URL;
  project: UiProject;
  access: FileAccess;
  files: PinoryHostApi["files"];
  onFilesChanged?: () => void;
  onProjectFilesChanged: (project: UiProject) => Promise<void>;
}): Promise<boolean> {
  const { request, response, url } = options;
  const operation = url.searchParams.get("operation");
  const project = options.project;
  const files=options.files;
  const nativePath = files.nativePath;
  const reference = <T extends { path: string }>(entry: T): T => ({ ...entry, path: files.referencePath(entry.path) });
  const access: FileAccess = (path, write, recursive) => options.access(nativePath(path), write, recursive);
  const queryPath = () => nativePath(url.searchParams.get("path") ?? "");
  async function capabilities<T extends {path:string}>(entries:T[]) {
    const result=await files.request({action:"inspect",paths:entries.map(e=>e.path)}) as {entries:Array<{path:string;canRead:boolean;canWrite:boolean;canDelete:boolean}>};
    const grants=new Map(result.entries.map(e=>[e.path,e]));
    return entries.filter(e=>grants.get(e.path)?.canRead).map(e=>({...e,canWrite:grants.get(e.path)!.canWrite,canDelete:grants.get(e.path)!.canDelete}));
  }
  async function preview(path:string) {
    const result=await readFilePreview(project.path,nativePath(path)) as Record<string,JsonValue>;
    const [grant]=await capabilities([{path}]);
    return {...result,path:files.referencePath(String(result.path)),canWrite:grant?.canWrite===true};
  }
  if(operation==="locations"&&request.method==="GET"){sendJson(response,200,await files.request({action:"locations"}));return true;}
  if(operation==="revision"&&request.method==="GET"){const path=queryPath();await access(path);const file=resolveExistingProjectPath(project.path,path),stat=statSync(file);const revision=isTextPreviewPath(file)?readTextPrefix(file,textPreviewMaxBytes,true).version:`${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}`;const [grant]=await capabilities([{path}]);sendJson(response,200,{revision,canWrite:grant?.canWrite===true});return true;}
  async function notifyChanges(project: UiProject, paths: string[]): Promise<boolean> {
    options.onFilesChanged?.();
    const reloaded = paths.map(files.referencePath).some(shouldReloadAfterProjectTextFileSave);
    if (reloaded) await options.onProjectFilesChanged(project);
    return reloaded;
  }
  if (operation === "directory" && request.method === "GET") {
    try {
      await access(url.searchParams.get("path") ?? "");
      const page=listProjectDirectory(project.path, queryPath(), {
        cursor: readIntegerQuery(url, "cursor"),
        limit: readIntegerQuery(url, "limit"),
        showHidden: url.searchParams.get("showHidden") === "1"
      });
      const grants=await capabilities([{path:page.path},...page.entries]);
      sendJson(response,200,{...reference(page),canWrite:grants.find(e=>e.path===page.path)?.canWrite===true,entries:grants.filter(e=>e.path!==page.path).map(reference)});
    } catch (error) {
      sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
    }
    return true;
  }

  if (operation === "search" && request.method === "GET") {
    try {
      const result=await searchFilesAuthorized(project.path, url.searchParams.get("query") ?? "", {
        path: queryPath(),
        limit: readIntegerQuery(url, "limit"),
        showHidden: url.searchParams.get("showHidden") === "1"
      }, access);
      sendJson(response,200,{...result,entries:(await capabilities(result.entries)).map(reference)});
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
      const path=join(nativePath(readOptionalString(body,"parentPath")??""),name);
      await files.request(type==="folder"?{action:"mkdir",path}:{action:"commit",path,text:""});
      const entry = projectFileFromPath(project.path,resolveExistingProjectPath(project.path,path));
      sendJson(response, 200, { entry: reference(entry), reloaded: await notifyChanges(project, [entry.path]) });
    } catch (error) {
      sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
    }
    return true;
  }

  if (operation === "move" && request.method === "POST") {
    const body = await readJsonBody(request);
    try {
      const sourcePath = nativePath(readString(body, "sourcePath"));
      const destination=nativePath(readOptionalString(body,"targetDirectoryPath")??""),name=readOptionalString(body,"name");
      await files.request({action:"move",path:sourcePath,destination,name});
      const entry=projectFileFromPath(project.path,resolveExistingProjectPath(project.path,join(destination,name??basename(sourcePath))));
      sendJson(response, 200, { entry: reference(entry), reloaded: await notifyChanges(project, [sourcePath, entry.path]) });
    } catch (error) {
      sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
    }
    return true;
  }

  if (operation === "batch" && request.method === "POST") {
    const body = await readJsonBody(request);
    try {
      const action = readString(body, "action");
      const paths = readStringArray(body, "paths").map(nativePath);
      if (action === "delete") {
        await files.request({action:"delete",paths});
        sendJson(response, 200, { action, paths: paths.map(files.referencePath), reloaded: await notifyChanges(project, paths) });
      } else if (action === "move") {
        const destination=nativePath(readOptionalString(body,"targetDirectoryPath")??"");
        await files.request({action:"move",paths,destination});
        const entries=paths.map(path=>projectFileFromPath(project.path,resolveExistingProjectPath(project.path,join(destination,basename(path)))));
        sendJson(response, 200, { action, entries: entries.map(reference), reloaded: await notifyChanges(project, [...paths, ...entries.map(entry => entry.path)]) });
      } else {
        sendJson(response, 400, { error: "Invalid project batch action" });
      }
    } catch (error) {
      sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
    }
    return true;
  }

  if (operation === "preview" && request.method === "GET") {
    await access(url.searchParams.get("path") ?? "");
    sendJson(response, 200, await preview(url.searchParams.get("path") ?? ""));
    return true;
  }

  if (operation === "download" && request.method === "GET") {
    await access(url.searchParams.get("path") ?? "");
    sendFileDownload(
      request,
      response,
      resolveExistingProjectPath(project.path, queryPath()),
      url.searchParams.get("inline") === "1" ? "inline" : "attachment"
    );
    return true;
  }

  if (operation === "delete" && request.method === "POST") {
    const body = await readJsonBody(request);
    try {
      await files.request({action:"delete",path:readString(body,"path")});
      await notifyChanges(project, [readString(body, "path")]);
    } catch (error) {
      sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
      return true;
    }
    sendJson(response, 200, { success: true, files: listProjectDirectory(project.path).entries.map(reference) });
    return true;
  }

  if (operation === "text" && request.method === "PATCH") {
    const body = await readJsonBody(request);
    const relativePath = nativePath(readString(body, "path"));
    const shouldReload = shouldReloadAfterProjectTextFileSave(files.referencePath(relativePath));
    try {
      await saveProjectTextFile(project.path, relativePath, readString(body, "content"), readOptionalString(body, "expectedRevision"),files);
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
      preview: await preview(relativePath),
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

type UploadRequestPayload = {
  projectId: string;
  name: string;
  mimeType?: string;
  directory?: string;
  data: Buffer;
};

async function handleUploadRequest(request: IncomingMessage, response: ServerResponse, url: URL, project: UiProject, files:PinoryHostApi["files"],onProjectFilesChanged?: (project: UiProject) => Promise<void>): Promise<void> {
  const payload = await readUploadRequestPayload(request, url);

  const name = sanitizeUploadName(payload.name);
  const mimeType = payload.mimeType ?? contentType(name);
  if(payload.directory===undefined&&!existsSync(join(project.path,"Attachments")))await files.request({action:"mkdir",path:"Attachments"});
  const uploadDir=resolveExistingProjectPath(project.path,files.nativePath(payload.directory??"Attachments"));
  if (!statSync(uploadDir).isDirectory()) throw new Error("Upload target is not a directory");
  assertProjectPathWritable(project.path, uploadDir);
  const fileName = getAvailableUploadName(uploadDir, name);
  const filePath = join(uploadDir, fileName);
  await files.request({action:"commit",path:filePath,contentBase64:payload.data.toString("base64")});
  const relativePath = files.referencePath(filePath);
  const reloaded = shouldReloadAfterProjectTextFileSave(relativePath);
  if (reloaded) await onProjectFilesChanged?.(project);

  sendJson(response, 200, {
    name: fileName,
    path: relativePath,
    relativePath,
    reloaded,
    mimeType
  });
}

async function readUploadRequestPayload(request: IncomingMessage, url: URL): Promise<UploadRequestPayload> {
  // A raw JSON file carries its name in the query; only the legacy envelope
  // puts upload metadata and base64 content in the JSON body.
  if (isJsonRequest(request) && !url.searchParams.has("name")) {
    const body = await readJsonBody(request);
    const contentBase64 = readString(body, "contentBase64");
    const decodedBytes = estimateBase64DecodedBytes(contentBase64);
    if (decodedBytes > requestBodyMaxBytes) {
      throw new HttpError(413, "Upload too large");
    }
    const data = Buffer.from(contentBase64, "base64");
    if (data.length > requestBodyMaxBytes) {
      throw new HttpError(413, "Upload too large");
    }
    return {
      projectId: readOptionalString(body, "projectId") ?? "",
      name: readString(body, "name"),
      mimeType: readOptionalString(body, "mimeType"),
      directory: readOptionalString(body, "directory"),
      data
    };
  }

  return {
    projectId: url.searchParams.get("projectId") ?? "",
    name: readRequiredQueryString(url, "name"),
    mimeType: url.searchParams.get("mimeType") ?? readRequestMimeType(request),
    directory: url.searchParams.has("directory") ? url.searchParams.get("directory") ?? "" : undefined,
    data: await readBinaryBody(request, requestBodyMaxBytes)
  };
}

export function sendFileDownload(
  request: IncomingMessage,
  response: ServerResponse,
  filePath: string,
  disposition: "attachment" | "inline" = "attachment"
): void {
  const stats = statSync(filePath);
  const inline = disposition === "inline";
  const etag = `"${stats.size.toString(16)}-${Math.trunc(stats.mtimeMs).toString(16)}"`;
  const headers: OutgoingHttpHeaders = {
    "Content-Type": downloadMimeType(filePath, readFileHeader(filePath)),
    "Content-Disposition": getContentDisposition(disposition, basename(filePath)),
    "Content-Length": stats.size,
    "Cache-Control": inline ? "private, no-cache" : "no-store",
    ...(inline ? { ETag: etag, "Last-Modified": stats.mtime.toUTCString() } : {})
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

function getContentDisposition(disposition: "attachment" | "inline", fileName: string): string {
  return `${disposition}; ${getDispositionFileName(fileName)}`;
}

export function getAttachmentDisposition(fileName: string): string {
  return getContentDisposition("attachment", fileName);
}


function getDispositionFileName(fileName: string): string {
  const fallback = fileName.replace(/[^\x20-\x7e]|["\\;\r\n]/g, "_") || "session.html";
  return `filename="${fallback}"; filename*=UTF-8''${encodeHeaderValue(fileName)}`;
}

function encodeHeaderValue(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (character) =>
    `%${character.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

const textPreviewMaxBytes = 256 * 1024;

const binaryPreviewMaxBytes = 10 * 1024 * 1024;


const previewMimeTypes: Record<string, string> = {
  ".avif": "image/avif",
  ".bmp": "image/bmp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".aac": "audio/aac",
  ".flac": "audio/flac",
  ".m4a": "audio/mp4",
  ".mp3": "audio/mpeg",
  ".oga": "audio/ogg",
  ".ogg": "audio/ogg",
  ".opus": "audio/ogg",
  ".wav": "audio/wav",
  ".weba": "audio/webm",
  ".m4v": "video/mp4",
  ".mov": "video/quicktime",
  ".mp4": "video/mp4",
  ".ogv": "video/ogg",
  ".webm": "video/webm",
  ".pdf": "application/pdf",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
};

function downloadMimeType(filePath: string, data: Buffer): string {
  return mediaMimeTypeFromBytes(data) ?? previewMimeTypes[extname(filePath).toLowerCase()] ?? contentType(filePath);
}

function filePreviewMimeType(filePath: string): string {
  return mediaMimeTypeFromBytes(readFileHeader(filePath)) ?? previewMimeTypes[extname(filePath).toLowerCase()] ?? textMimeType(filePath);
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

function mediaMimeTypeFromBytes(data: Buffer): string | undefined {
  if (startsWithBytes(data, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return "image/jpeg";
  if (startsWithAscii(data, "GIF87a") || startsWithAscii(data, "GIF89a")) return "image/gif";
  if (data.length >= 12 && startsWithAscii(data, "RIFF") && data.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp";
  if (startsWithAscii(data, "BM")) return "image/bmp";
  if (startsWithBytes(data, [0x00, 0x00, 0x01, 0x00])) return "image/x-icon";
  if (data.length >= 12 && data.subarray(4, 8).toString("ascii") === "ftyp") {
    const brand = data.subarray(8, Math.min(data.length, 32)).toString("ascii");
    if (brand.includes("avif") || brand.includes("avis")) return "image/avif";
  }
  return undefined;
}

function startsWithBytes(data: Buffer, prefix: number[]): boolean {
  return data.length >= prefix.length && prefix.every((byte, index) => data[index] === byte);
}

function startsWithAscii(data: Buffer, prefix: string): boolean {
  return data.length >= prefix.length && data.subarray(0, prefix.length).toString("ascii") === prefix;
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

export async function readFilePreview(projectDir: string, relativePath: string): Promise<JsonValue> {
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
    return { ...base, kind: "image", ...await readFileImageMetadata(filePath, stats.size) };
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
