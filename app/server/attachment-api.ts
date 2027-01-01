import { streamProjectFile, UploadLimitError, projectUploadFolder } from '../core/project-file-upload.ts';
import { projectStorageFailure } from '../core/project-storage-policy.ts';
import type { IncomingMessage, ServerResponse } from "node:http";
import { constants, existsSync, lstatSync, mkdirSync, realpathSync, statSync } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { authorizeExecutionAsync, type ExecutionRequest } from "../core/execution-policy.ts";
import { agentDir } from "../core/paths.ts";
import { extensionInstallations } from "../core/extension-installations.ts";
import { isPackageCodePath } from "../core/extension-code.ts";
import { HttpError, contentType, readJsonBody, readString, sendJson, svgImageResponseHeaders } from "./http.ts";
import { svgImageMimeType, svgImagePreviewMaxBytes } from "../../resources/extension-runtime/browser-image-formats.ts";
import { createFileHandoff, releaseFileHandoff } from "../core/apps/file-handoffs.ts";
import { serverFilePath, fileReference, ServerFilePathError } from "../../resources/extension-runtime/server-files.ts";
import { discoverApps } from "../core/apps/registry.ts";
import { appOpensFile, fileAssociationType } from "../shared/file-associations.ts";
import { readFileAssociations } from "../core/apps/file-associations.ts";
import { sendChatImagePreview } from "./chat-image-preview.ts";
import { chatFileLink } from "../shared/chat-file-link.ts";
import type { ExecutionMode } from "../shared/execution-mode.ts";
import { readByteRange } from "./file-range.ts";
import { workspaceAccess } from "../core/workspace-access.ts";
import { parseSharedFileReference } from "../../resources/extension-runtime/file-references.mjs";
import { fileTransferPermission } from "../core/security/file-transfer-permission.ts";
import { verifiedFileChunks } from "../core/security/verified-file-chunks.ts";
import { AnchoredDirectory } from "../core/security/anchored-files.ts";
import { assertProjectRunnable, currentProjectExecutionGeneration } from "../core/project-execution-gate.ts";

/** Chat attachment transport remains usable when every App is uninstalled. */
export async function handleAttachmentApi(options: {
  request: IncomingMessage; response: ServerResponse; url: URL;
  findProject: (id: string) => { id: string; path: string; executionMode: ExecutionMode } | undefined;
}): Promise<boolean> {
  const { request, response, url } = options;
  if (url.pathname !== "/api/attachments") return false;
  const operation = url.searchParams.get("operation");
  const href = url.searchParams.get("href");
  if (href !== null && (operation !== "inspect" || url.searchParams.has("path") || url.searchParams.has("scope") || url.searchParams.getAll("href").length !== 1))
    throw new HttpError(400, "Expected a single chat link or a file path");
  if (operation === "inspect" && request.method === "GET" || (operation === "handoff" || operation === "release-handoff") && request.method === "POST") {
    const body = request.method === "POST" ? await readJsonBody(request) : undefined;
    const project = options.findProject(String(body?.projectId ?? url.searchParams.get("projectId") ?? ""));
    if (!project) throw new HttpError(404, "项目不存在");
    const sourceInstanceId = `workspace:${project.id}`;
    if (operation === "release-handoff") {
      releaseFileHandoff(readString(body!, "handoffId"), sourceInstanceId, project.path);
      sendJson(response, 200, {}); return true;
    }
    const root = realpathSync(project.path);
    // A chat href is encoded Markdown; an attachment path is already a literal file name.
    const link = href === null ? undefined : chatFileLink(href, root, project.executionMode);
    if (link?.kind === "outside-project") {
      sendJson(response, 403, { code: "outside-project", error: "File outside isolated project" });
      return true;
    }
    if (link && link.kind !== "file") throw new HttpError(400, link.kind === "invalid" ? link.message : "Expected a file link");
    const path = link?.path ?? String(body?.path ?? url.searchParams.get("path") ?? "");
    assertFileScope(project.executionMode, link?.scope ?? url.searchParams.get("scope"), path);
    const shared = isSharedAttachment(path);
    const { file: actual } = await readAttachmentPath(project.path, root, path, "file.inspect");
    const stats = statSync(actual);
    if (!stats.isFile() && !stats.isDirectory()) throw new HttpError(400, "这个路径不是普通文件或文件夹");
    const name = basename(actual), mimeType = contentType(actual).split(";")[0]!;
    const relativePath = shared ? path : fileReference(root, actual);
    if (operation === "handoff") {
      const handoff = await createFileHandoff({ projectDir: project.path, sourceInstanceId, targetKey: readString(body!, "targetKey"), origin: "project", path: relativePath, name, mimeType });
      sendJson(response, 200, handoff); return true;
    }
    const file = { name, mimeType, type: stats.isDirectory() ? "folder" as const : "file" as const };
    const targets = discoverApps(project.path).filter(app => app.enabled && app.available && appOpensFile(app, file));
    const associations = readFileAssociations(project.path);
    const associationType = fileAssociationType(file, [...Object.keys(associations), ...targets.flatMap(app => app.fileTypes ?? [])]);
    sendJson(response, 200, { path: relativePath, scope: shared ? "shared" : isAbsolute(relativePath) ? "native" : "project",
      fragment: link?.fragment, line: link?.line, siteEntry: link?.siteEntry, name, mimeType, size: stats.size, type: file.type,
      targets: targets.map(({ key, label }) => ({ key, label })), associationType, defaultKey: associations[associationType] }); return true;
  }
  if (operation === "download" && (request.method === "GET" || request.method === "HEAD")) {
    const project = options.findProject(url.searchParams.get("projectId") ?? "");
    if (!project) throw new HttpError(404, "Project not found");
    const root = realpathSync(project.path);
    const path = url.searchParams.get("path") ?? "";
    assertFileScope(project.executionMode, url.searchParams.get("scope"), path);
    const { file, verify } = await readAttachmentPath(project.path, root, path, "attachment.download");
    if (url.searchParams.get("variant") === "chat" && !isSharedAttachment(path)) {
      const stats = statSync(file);
      if (!stats.isFile()) throw new HttpError(400, "请选择普通文件");
      await sendChatImagePreview(request, response, root, fileReference(root, file), stats);
      return true;
    }
    const disposition = url.searchParams.get("inline") === "1" ? "inline" : "attachment";
    await sendAttachmentDownload(request, response, file, disposition, verify);
    return true;
  }
  if (operation === "upload" && request.method === "POST") {
    if (!url.searchParams.has('name')) throw new HttpError(400,'Upload requires a raw body and name query');
    const project = options.findProject(url.searchParams.get('projectId') ?? '');
    if (!project) throw new HttpError(404, "Project not found");
    const root = realpathSync(project.path);
    const segments = [projectUploadFolder];
    const directory = join(root, ...segments);
    const verify = await verifyAttachmentPermission({
      projectDir: project.path, source: "system", capability: "file-write",
      operation: "attachment.upload", resourceKind: "path", resource: directory
    });
    verify();
    let current = root;
    for (const segment of segments) {
      current = join(current, segment);
      if (!existsSync(current)) mkdirSync(current);
      if (lstatSync(current).isSymbolicLink() || !lstatSync(current).isDirectory()) throw new HttpError(403, "Attachment directory cannot be a link");
    }
    const rawName = url.searchParams.get("name")!;
    const name = basename(rawName.replaceAll("\\", "/")).replace(/[<>:"|?*\x00-\x1f]/g, "_").replace(/[. ]+$/, "") || "attachment";
    let fileName = name;
    for (let suffix = 1; existsSync(join(directory, fileName)); suffix++) fileName = `${suffix}-${name}`;
    const file = join(directory, fileName);
    const controller = new AbortController();
    const disconnected = () => { if (!response.writableFinished) controller.abort(); };
    response.once('close', disconnected);
    let lastCheck = performance.now();
    const validate = () => {
      verify();
      if (realpathSync(root) !== root || lstatSync(directory).isSymbolicLink()) throw new HttpError(403, "Attachment directory changed");
    };
    try { await streamProjectFile(project.path, file, request, {
      signal: controller.signal, contentLength: request.headers['content-length'] === undefined ? undefined : Number(request.headers['content-length']),
      checkpoint: () => { if (performance.now() - lastCheck >= 1_000) { validate(); lastCheck = performance.now(); } },
      validate
    }); } catch(error) {
      if(error instanceof UploadLimitError) throw new HttpError(413,error.message);
      const storage = projectStorageFailure(error);
      if (storage) throw new HttpError(507, storage === 'quota' ? '项目存储已满，请清理文件或增加额度' : '主机磁盘空间不足');
      throw error;
    }
    finally { response.off('close', disconnected); }
    sendJson(response, 200, { name: fileName, path: file, relativePath: relative(root, file).replaceAll("\\", "/"),
      mimeType: url.searchParams.get("mimeType") ?? request.headers["content-type"] ?? contentType(file) }); return true;
  }
  throw new HttpError(405, "Attachment operation unavailable");
}

// Scope can narrow an ordinary attachment read, never grant one. In particular
// an old native link cannot be used after the project switches execution modes.
function isSharedAttachment(path: string) {
  return /^pinory-share:\/\//i.test(path);
}

function assertFileScope(mode: ExecutionMode, scope: string | null, path: string) {
  if (isSharedAttachment(path)) {
    try { parseSharedFileReference(path); }
    catch { throw new HttpError(400, "Invalid shared file reference"); }
    if (scope === "shared" || scope === null) return;
    throw new HttpError(403, "File reference unavailable in this environment");
  }
  if (scope === null) return;
  if (scope === "project" && !/^(?:[/\\]|[a-z]:)/i.test(path) && !path.split(/[\\/]/).includes("..")) return;
  if (scope === "native" && isAbsolute(path) && mode === "host-unrestricted") return;
  throw new HttpError(403, "File reference unavailable in this environment");
}

async function readAttachmentPath(projectDir: string, root: string, path: string, operation: string) {
  const shared = isSharedAttachment(path);
  const resolvePath = () => {
    try { return shared ? workspaceAccess.resolveFileReference(projectDir, path) : serverFilePath(root, path); }
    catch (error) {
      if (shared || error instanceof ServerFilePathError || ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? ""))
        throw new HttpError(404, "File not available");
      throw error;
    }
  };
  const actual = resolvePath();
  assertAttachmentPathVisible(root, actual);
  const checkPermission = await verifyAttachmentPermission({
    projectDir, source: "system", capability: "file-read", operation, resourceKind: "path", resource: actual
  });
  const verify = () => {
    if (resolvePath() !== actual) throw new HttpError(404, "File location changed");
    checkPermission();
  };
  verify();
  return { file: actual, verify };
}

async function verifyAttachmentPermission(request: ExecutionRequest): Promise<() => void> {
  const generation = currentProjectExecutionGeneration(request.projectDir);
  const allowed = fileTransferPermission(request, await authorizeExecutionAsync(request));
  return () => {
    assertProjectRunnable(request.projectDir);
    if (generation !== currentProjectExecutionGeneration(request.projectDir) || !allowed())
      throw new HttpError(403, "File access changed");
  };
}

async function sendAttachmentDownload(request: IncomingMessage, response: ServerResponse, path: string,
  disposition: "inline" | "attachment", verify: () => void) {
  const controller = new AbortController();
  const abort = () => { if (!response.writableFinished) controller.abort(); };
  response.once("close", abort);
  if (response.destroyed) abort();
  let directory: AnchoredDirectory | undefined;
  let opened: FileHandle | undefined;
  try {
    if (process.platform === "linux") directory = await AnchoredDirectory.open(dirname(path), controller.signal, "download");
    const name = basename(path);
    const entry = () => directory ? directory.stat(name) : lstatSync(path, { bigint: true });
    const before = entry();
    if (!before?.isFile() || before.size > BigInt(Number.MAX_SAFE_INTEGER)) throw new HttpError(400, "请选择普通文件");
    const handle = opened = await (directory ? directory.openFile(name) : open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)));
    const check = async () => {
      const actual = await handle.stat({ bigint: true });
      controller.signal.throwIfAborted();
      verify();
      directory?.assertCurrent();
      for (const current of [actual, entry()]) {
        if (!current?.isFile() || current.dev !== before.dev || current.ino !== before.ino || current.size !== before.size
          || current.mtimeNs !== before.mtimeNs || current.ctimeNs !== before.ctimeNs)
          throw new HttpError(409, "File changed during download");
      }
    };
    await check();
    const size = Number(before.size), mimeType = contentType(path);
    if (disposition === "inline" && mimeType === svgImageMimeType && size > svgImagePreviewMaxBytes)
      throw new HttpError(413, "SVG 超过预览大小，请下载后查看。");
    const range = request.method === "GET" && !request.headers["if-range"] ? readByteRange(request.headers.range, size) : undefined;
    if (range === false) {
      response.writeHead(416, { "Content-Range": "bytes */" + size, "Accept-Ranges": "bytes", "Content-Length": 0 });
      response.end(); return;
    }
    const length = range ? range.end - range.start + 1 : size;
    response.writeHead(range ? 206 : 200, { "Content-Type": mimeType, "Content-Length": length,
      "Accept-Ranges": "bytes", ...(range ? { "Content-Range": `bytes ${range.start}-${range.end}/${size}` } : {}),
      "Content-Disposition": `${disposition}; filename*=UTF-8''${encodeURIComponent(basename(path))}`, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
      ...(mimeType.startsWith("text/html") ? { "Content-Security-Policy": "sandbox; default-src 'none'" } : {}),
      ...svgImageResponseHeaders(mimeType) });
    if (request.method === "HEAD" || length === 0) { response.end(); return; }
    const offset = range ? range.start : 0;
    const chunks = verifiedFileChunks(handle, offset, offset + length, controller.signal, check,
      () => new HttpError(409, "File changed during download"));
    await pipeline(Readable.from(chunks, { objectMode: false }), response, { signal: controller.signal });
  } catch (error) {
    if (response.headersSent || response.destroyed) { response.destroy(); return; }
    throw error;
  } finally {
    response.off("close", abort);
    try { await opened?.close(); }
    finally { await directory?.close(); }
  }
}

function assertAttachmentPathVisible(projectDir: string, target: string): void {
  const segments = relative(projectDir, target).replaceAll("\\", "/").split("/");
  const privateIndex = segments.findIndex(segment => segment.toLowerCase() === ".pi");
  if (privateIndex < 0) return;
  const kind = segments[privateIndex + 1] === "apps" ? "app" : segments[privateIndex + 1] === "extensions" ? "plugin" : undefined;
  const installation = kind && extensionInstallations(projectDir, agentDir, kind).find(item => {
    const packagePath = relative(item.path, target).replaceAll("\\", "/");
    return packagePath !== ".." && !packagePath.startsWith("../") && !packagePath.startsWith("/") && isPackageCodePath(packagePath);
  });
  if (!installation) throw new HttpError(403, "项目 Pinory 内部文件不可作为附件读取");
}
