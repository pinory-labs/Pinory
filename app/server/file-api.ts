import { randomUUID } from "node:crypto";
import { readTextPrefix } from "../core/text-file.ts";
import { ensureProjectDirectory } from "../core/project-files.ts";
import { findProjectOrDefault } from "../core/project-store.ts";
import type { IncomingMessage, OutgoingHttpHeaders, ServerResponse } from "node:http";
import { closeSync, createReadStream, existsSync, mkdirSync, openSync, readSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join, relative } from "node:path";
import { findProject, listProjectFiles } from "../core/project-store.ts";
import { normalizeRelativePathForCompare } from "../core/path-utils.ts";
import { assertProjectPathWritable, createProjectEntry, deleteProjectEntry, deleteProjectEntries, listProjectDirectory, moveProjectEntry, moveProjectEntries, resolveExistingProjectPath, searchProjectFiles } from "../core/project-files.ts";
import type { JsonValue, UiFilePreview, UiProject } from "../core/types.ts";
import { estimateBase64DecodedBytes } from "../shared/media-policy.ts";
import { readFileImageMetadata } from "./file-image-preview.ts";
import { loadMammoth } from "./runtime-loader.ts";
import { HttpError, requestBodyMaxBytes, readJsonBody, readBinaryBody, readString, readOptionalString, readStringArray, readIntegerQuery, readRequiredQueryString, readRequestMimeType, isJsonRequest, sendJson, contentType } from "./http.ts";

/** File transport belongs to the Files App; the host owns runtime invalidation. */
export async function handleFileApi(options: {
  request: IncomingMessage; response: ServerResponse; url: URL;
  onProjectFilesChanged: (project: UiProject) => Promise<void>;
}): Promise<boolean> {
  const { request, response, url } = options;
  const pathname = url.pathname;
  async function notifyChanges(project: UiProject, paths: string[]): Promise<boolean> {
    const reloaded = paths.some(shouldReloadAfterProjectTextFileSave);
    if (reloaded) await options.onProjectFilesChanged(project);
    return reloaded;
  }
  if (pathname === "/api/project-directory" && request.method === "GET") {
    const project = findProject(url.searchParams.get("projectId") ?? "");
    if (!project) {
      sendJson(response, 404, { error: "Project not found" });
      return true;
    }
    try {
      sendJson(response, 200, listProjectDirectory(project.path, url.searchParams.get("path") ?? "", {
        cursor: readIntegerQuery(url, "cursor"),
        limit: readIntegerQuery(url, "limit"),
        showHidden: url.searchParams.get("showHidden") === "1"
      }));
    } catch (error) {
      sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
    }
    return true;
  }

  if (pathname === "/api/project-search" && request.method === "GET") {
    const project = findProject(url.searchParams.get("projectId") ?? "");
    if (!project) {
      sendJson(response, 404, { error: "Project not found" });
      return true;
    }
    try {
      sendJson(response, 200, searchProjectFiles(project.path, url.searchParams.get("query") ?? "", {
        path: url.searchParams.get("path") ?? "",
        limit: readIntegerQuery(url, "limit"),
        showHidden: url.searchParams.get("showHidden") === "1"
      }));
    } catch (error) {
      sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
    }
    return true;
  }

  if (pathname === "/api/project-entry" && request.method === "POST") {
    const body = await readJsonBody(request);
    const project = findProject(readString(body, "projectId"));
    if (!project) {
      sendJson(response, 404, { error: "Project not found" });
      return true;
    }
    const type = readOptionalString(body, "type");
    if (type !== "file" && type !== "folder") {
      sendJson(response, 400, { error: "Invalid entry type" });
      return true;
    }
    try {
      const entry = createProjectEntry(project.path, readOptionalString(body, "parentPath") ?? "", readString(body, "name"), type);
      sendJson(response, 200, { entry, reloaded: await notifyChanges(project, [entry.path]) });
    } catch (error) {
      sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
    }
    return true;
  }

  if (pathname === "/api/project-move" && request.method === "POST") {
    const body = await readJsonBody(request);
    const project = findProject(readString(body, "projectId"));
    if (!project) {
      sendJson(response, 404, { error: "Project not found" });
      return true;
    }
    try {
      const sourcePath = readString(body, "sourcePath");
      const entry = moveProjectEntry(
          project.path,
          sourcePath,
          readOptionalString(body, "targetDirectoryPath") ?? "",
          readOptionalString(body, "name")
        );
      sendJson(response, 200, { entry, reloaded: await notifyChanges(project, [sourcePath, entry.path]) });
    } catch (error) {
      sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
    }
    return true;
  }

  if (pathname === "/api/project-batch" && request.method === "POST") {
    const body = await readJsonBody(request);
    const project = findProject(readString(body, "projectId"));
    if (!project) {
      sendJson(response, 404, { error: "Project not found" });
      return true;
    }
    try {
      const action = readString(body, "action");
      const paths = readStringArray(body, "paths");
      if (action === "delete") {
        const deleted = deleteProjectEntries(project.path, paths);
        sendJson(response, 200, { action, paths: deleted, reloaded: await notifyChanges(project, paths) });
      } else if (action === "move") {
        const entries = moveProjectEntries(project.path, paths, readOptionalString(body, "targetDirectoryPath") ?? "");
        sendJson(response, 200, { action, entries, reloaded: await notifyChanges(project, [...paths, ...entries.map(entry => entry.path)]) });
      } else {
        sendJson(response, 400, { error: "Invalid project batch action" });
      }
    } catch (error) {
      sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
    }
    return true;
  }

  if (pathname === "/api/file-preview" && request.method === "GET") {
    const project = findProjectOrDefault(url.searchParams.get("projectId"));
    if (!project) {
      sendJson(response, 404, { error: "Project not found" });
      return true;
    }
    sendJson(response, 200, await readFilePreview(project.path, url.searchParams.get("path") ?? ""));
    return true;
  }

  if (pathname === "/api/file-download" && request.method === "GET") {
    const project = findProjectOrDefault(url.searchParams.get("projectId"));
    if (!project) {
      sendJson(response, 404, { error: "Project not found" });
      return true;
    }
    sendFileDownload(
      request,
      response,
      resolveExistingProjectPath(project.path, url.searchParams.get("path") ?? ""),
      url.searchParams.get("inline") === "1" ? "inline" : "attachment"
    );
    return true;
  }

  if (pathname === "/api/file-delete" && request.method === "POST") {
    const body = await readJsonBody(request);
    const project = findProjectOrDefault(readOptionalString(body, "projectId"));
    if (!project) {
      sendJson(response, 404, { error: "Project not found" });
      return true;
    }
    try {
      deleteProjectEntry(project.path, readString(body, "path"));
      await notifyChanges(project, [readString(body, "path")]);
    } catch (error) {
      sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
      return true;
    }
    sendJson(response, 200, { success: true, files: listProjectFiles(project.id) });
    return true;
  }

  if (pathname === "/api/file-text" && request.method === "PATCH") {
    const body = await readJsonBody(request);
    const project = findProjectOrDefault(readOptionalString(body, "projectId"));
    if (!project) {
      sendJson(response, 404, { error: "Project not found" });
      return true;
    }
    const relativePath = readString(body, "path");
    const shouldReload = shouldReloadAfterProjectTextFileSave(relativePath);
    try {
      saveProjectTextFile(project.path, relativePath, readString(body, "content"));
    } catch (error) {
      sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
      return true;
    }
    if (shouldReload) {
      await options.onProjectFilesChanged(project);
    }
    sendJson(response, 200, {
      success: true,
      preview: await readFilePreview(project.path, relativePath),
      reloaded: shouldReload
    });
    return true;
  }

  if (pathname === "/api/upload" && request.method === "POST") {
    await handleUploadRequest(request, response, url, false, options.onProjectFilesChanged);
    return true;
  }

  if (pathname === "/api/upload-temp" && request.method === "POST") {
    await handleUploadRequest(request, response, url, true);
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

async function handleUploadRequest(request: IncomingMessage, response: ServerResponse, url: URL, temporary: boolean, onProjectFilesChanged?: (project: UiProject) => Promise<void>): Promise<void> {
  const payload = await readUploadRequestPayload(request, url);
  const project = findProject(payload.projectId);
  if (!project) {
    sendJson(response, 404, { error: "Project not found" });
    return;
  }

  const name = sanitizeUploadName(payload.name);
  const mimeType = payload.mimeType ?? contentType(name);
  const uploadDir = temporary
    ? ensureProjectDirectory(project.path, ".pi/tmp")
    : payload.directory !== undefined
      ? resolveExistingProjectPath(project.path, payload.directory)
      : ensureProjectDirectory(project.path, "Attachments");
  if (!temporary && payload.directory === undefined) mkdirSync(uploadDir, { recursive: true });
  if (!temporary) {
    if (!statSync(uploadDir).isDirectory()) throw new Error("Upload target is not a directory");
    assertProjectPathWritable(project.path, uploadDir);
  }
  mkdirSync(uploadDir, { recursive: true });
  if (temporary) cleanupTempUploadDir(uploadDir);
  const fileName = getAvailableUploadName(uploadDir, name);
  const filePath = join(uploadDir, fileName);
  writeFileSync(filePath, payload.data, { flag: "wx" });
  const relativePath = relative(project.path, filePath).replace(/\\/g, "/");
  const reloaded = !temporary && shouldReloadAfterProjectTextFileSave(relativePath);
  if (reloaded) await onProjectFilesChanged?.(project);

  sendJson(response, 200, {
    name: fileName,
    path: filePath,
    relativePath,
    reloaded,
    mimeType
  });
}

async function readUploadRequestPayload(request: IncomingMessage, url: URL): Promise<UploadRequestPayload> {
  if (isJsonRequest(request)) {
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

const tempUploadMaxAgeMs = 7 * 24 * 60 * 60 * 1000;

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

async function readFilePreview(projectDir: string, relativePath: string): Promise<JsonValue> {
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
  const base: Pick<UiFilePreview, "path" | "name" | "size" | "mime" | "language"> = {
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
      const mammoth = await loadMammoth();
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
  const preview = readTextPrefix(filePath, textPreviewMaxBytes);
  return { ...base, kind: "text", content: preview.content, ...(preview.truncated ? { truncated: true } : {}) };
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
  return Boolean(previewLanguages[ext]) || base === "dockerfile" || base.startsWith("dockerfile.") || base === "makefile";
}

function saveProjectTextFile(projectDir: string, relativePath: string, content: string): void {
  const filePath = resolveProjectFilePath(projectDir, relativePath);
  assertProjectPathWritable(projectDir, filePath);
  if (!existsSync(filePath)) {
    throw new Error("Invalid request");
  }
  const stats = statSync(filePath);
  if (!stats.isFile()) {
    throw new Error("Invalid request");
  }
  if (!isTextPreviewPath(filePath)) {
    throw new Error("Invalid request");
  }
  writeFileSync(filePath, content, "utf8");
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

function cleanupTempUploadDir(uploadDir: string): void {
  const cutoff = Date.now() - tempUploadMaxAgeMs;
  try {
    for (const entry of readdirSync(uploadDir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const filePath = join(uploadDir, entry.name);
      try {
        if (statSync(filePath).mtimeMs < cutoff) {
          rmSync(filePath, { force: true });
        }
      } catch {
        // Best-effort temp cleanup must not block upload.
      }
    }
  } catch {
    // The temp directory may not exist yet or may be transiently unavailable.
  }
}
