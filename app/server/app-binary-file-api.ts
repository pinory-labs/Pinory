import type { IncomingMessage, ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { appFileAccess } from "../core/apps/binary-file-access.ts";
import { AppUnavailable, type getAppConnection } from "../core/apps/service.ts";
import { workspaceBinaryFiles, type BinaryFileRange } from "../core/workspace-binary-files.ts";
import { BinaryFileError, staleBinaryFile, unsupportedBinaryStorage } from "../core/security/binary-storage.ts";
import { currentSecurityContext, withSecurityContext } from "../core/security/context.ts";
import { SecurityAuthorizationError } from "../core/security/broker.ts";
import { ExecutionPolicyError } from "../core/execution-policy.ts";
import { UploadLimitError } from "../core/project-file-upload.ts";
import { projectStorageFailure, projectStoragePolicy } from "../core/project-storage-policy.ts";
import { notifyWorkspaceFiles } from "../core/workspace-files.ts";
import { ServerFilePathError } from "../../resources/extension-runtime/server-files.ts";
import { appBinaryDiagnosticHeader, appBinaryFileEndpoint, appBinaryFileHeader } from "../../resources/extension-runtime/app-binary-file-contract.ts";
import { svgImageMimeType, svgImagePreviewMaxBytes } from "../../resources/extension-runtime/browser-image-formats.ts";
import { downloadMimeType, fileDisposition, fileDownloadSafetyHeaders } from "../../resources/extension-runtime/file-download.ts";
import { sendJson } from "../../resources/extension-runtime/http.ts";
import { createRequestLifetime } from "./request-lifecycle.ts";
import { readByteRange } from "./file-range.ts";
import { RunnerUnavailableError } from "../core/security/sandbox/types.ts";

const fileIdleMs = 90_000;
function transferActivity(lifetime: ReturnType<typeof createRequestLifetime>) {
  let reset = performance.now();
  return () => {
    if (performance.now() - reset >= 10_000) { lifetime.resetTimeout(fileIdleMs); reset = performance.now(); }
  };
}

async function pipeFile(chunks: AsyncIterable<Buffer>, response: ServerResponse, signal: AbortSignal, touch: () => void,
  onChunk?: (bytes: number) => void) {
  await pipeline(Readable.from((async function* () {
    for await (const block of chunks) { touch(); onChunk?.(block.byteLength); yield block; }
  })(), { objectMode: false }), response, { signal });
}

/** Internal continuation of the bundled Files App's authenticated view request.
 * Unlike binary tickets, browser downloads and media ranges may reuse this URL. */
export async function sendFilesAppSharedDownload(input: {
  request: IncomingMessage; response: ServerResponse; connection: ReturnType<typeof getAppConnection>;
  path: string; inline: boolean; lifetime: ReturnType<typeof createRequestLifetime>; signal: AbortSignal;
}) {
  const { request, response, connection, path, inline, lifetime } = input;
  const revoked = new AbortController();
  const signal = AbortSignal.any([input.signal, revoked.signal, AbortSignal.timeout(30 * 60_000)]);
  try {
    lifetime.resetTimeout(fileIdleMs);
    await withSecurityContext({ ...currentSecurityContext(), projectDir: connection.projectDir, appConnectionId: connection.id, signal }, async () => {
      const access = appFileAccess.download(connection, path, signal);
      const send = async (file: { size: number; version?: string; chunks: (range?: BinaryFileRange) => AsyncGenerator<Buffer> }) => {
        const etag = file.version && `"${file.version}"`;
        const lastKnown = request.headers["if-range"];
        const range = etag && request.method === "GET" && (!lastKnown || lastKnown === etag) ? readByteRange(request.headers.range, file.size) : undefined;
        const length = range ? range.end - range.start + 1 : file.size;
        const name = basename(access.path);
        const prefix: Buffer[] = [];
        if (file.size && (etag || inline)) {
          for await (const block of file.chunks({ start: 0, end: Math.min(file.size, 64) - 1 })) prefix.push(block);
        }
        const mimeType = downloadMimeType(name, Buffer.concat(prefix));
        if (inline && mimeType === svgImageMimeType && file.size > svgImagePreviewMaxBytes)
          throw new BinaryFileError(413, "FILE_PREVIEW_LIMIT", "SVG 超过预览大小，请下载后查看");
        const headers = {
          "Content-Type": mimeType, "Content-Disposition": fileDisposition(inline ? "inline" : "attachment", name),
          "Cache-Control": etag && inline ? "private, no-cache" : "no-store", "Accept-Ranges": etag ? "bytes" : "none",
          "X-Accel-Buffering": "no",
          "Access-Control-Expose-Headers": "Content-Disposition, Content-Range, ETag",
          ...(etag && { ETag: etag }), ...fileDownloadSafetyHeaders(mimeType),
        };
        if (etag && inline && request.headers["if-none-match"] === etag) { response.writeHead(304, headers); response.end(); return; }
        if (range === false) {
          response.writeHead(416, { ...headers, "Content-Range": `bytes */${file.size}`, "Content-Length": 0 });
          response.end(); return;
        }
        response.writeHead(range ? 206 : 200, { ...headers, "Content-Length": length,
          ...(range && { "Content-Range": `bytes ${range.start}-${range.end}/${file.size}` }) });
        if (request.method === "HEAD" || !length) { response.end(); return; }
        await pipeFile(file.chunks(range), response, signal, transferActivity(lifetime));
      };
      if (access.type === "local") await workspaceBinaryFiles.read(access, send);
      else await workspaceBinaryFiles.download(access, async (useReader, verify) => {
        const release = access.track(revoked);
        try {
          const source = await access.bind(verify);
          const { withDockerFileDownload } = await import("../core/security/sandbox/docker.ts");
          return await withDockerFileDownload(access.projectDir, source, access.path, signal, useReader, verify);
        } finally { release(); }
      }, send);
    });
  } catch (error) {
    if (response.headersSent || response.destroyed) { if (!response.destroyed) response.destroy(); return; }
    const failure = revoked.signal.aborted ? new BinaryFileError(403, "FILE_PERMISSION_CHANGED", "服务器连接或文件访问权限已变化")
      : transferFailure(error, lifetime.timedOut, signal.aborted);
    sendJson(response, failure.status, { error: failure.message, code: failure.code });
  }
}

function transferFailure(error: unknown, timedOut = false, aborted = false) {
  const cause = error as NodeJS.ErrnoException | undefined;
  const code = cause?.code ?? "";
  if (error instanceof BinaryFileError) return error;
  if (timedOut) return new BinaryFileError(408, "FILE_TRANSFER_TIMEOUT", "文件传输超时");
  if (aborted) return new BinaryFileError(409, "FILE_TRANSFER_INTERRUPTED", "文件传输已中断，写入结果尚未确认");
  if (error instanceof RunnerUnavailableError)
    return new BinaryFileError(503, "FILE_SOURCE_UNAVAILABLE", "项目隔离环境未就绪，请检查运行环境设置后重试");
  if (error instanceof UploadLimitError) return new BinaryFileError(413, "FILE_SIZE_LIMIT", error.message);
  if (projectStorageFailure(error)) return new BinaryFileError(507, "FILE_STORAGE_FULL", "项目配额或磁盘空间不足");
  if (error instanceof AppUnavailable || error instanceof ExecutionPolicyError || error instanceof SecurityAuthorizationError
    || ["EACCES", "EPERM"].includes(code)) return new BinaryFileError(403, "FILE_ACCESS_DENIED", "当前应用无权访问此文件");
  if (error instanceof ServerFilePathError || ["ENOENT", "ELOOP", "ENOTDIR"].includes(code)) {
    return new BinaryFileError(404, "FILE_NOT_AVAILABLE", "文件不存在、位置已变化或不能访问");
  }
  if (["EXDEV", "ENOSYS", "ENOTSUP"].includes(code)) return unsupportedBinaryStorage();
  console.warn("[Pinory] File transfer failed", code || cause?.name);
  return new BinaryFileError(500, "FILE_TRANSFER_FAILED", "文件传输未确认完成，请检查后再试");
}

export async function inspectAppFileDestination(connection: ReturnType<typeof getAppConnection>, path: unknown, signal: AbortSignal) {
  try {
    const access = appFileAccess.inspect(connection, path, signal);
    const target = await workspaceBinaryFiles.inspectDestination(access);
    return { status: 200, value: { path: access.stablePath, ...target } };
  } catch (error) {
    const failure = transferFailure(error, false, signal.aborted);
    return { status: failure.status, value: { error: failure.message, code: failure.code } };
  }
}

export async function inspectAppFileStat(connection: ReturnType<typeof getAppConnection>, path: unknown, signal: AbortSignal) {
  try {
    const access = appFileAccess.inspect(connection, path, signal);
    const file = await workspaceBinaryFiles.stat(access);
    const saveMaxBytes = projectStoragePolicy(access.projectDir).maxUploadBytes;
    return { status: 200, value: {
      path: access.stablePath, name: access.stablePath.split("/").at(-1) ?? access.stablePath,
      ...file, readable: true as const, limits: { ...(saveMaxBytes === undefined ? {} : { saveMaxBytes }) },
    } };
  } catch (error) {
    const failure = transferFailure(error, false, signal.aborted);
    return { status: failure.status, value: { error: failure.message, code: failure.code } };
  }
}

export async function handleAppBinaryFile(request: IncomingMessage, response: ServerResponse) {
  const method = request.method;
  const json = (status: number, value: unknown) => {
    response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    response.end(JSON.stringify(value));
  };
  if (request.headers.origin !== "null" || request.url !== appBinaryFileEndpoint) {
    json(403, { error: "File transfer requires an App view" }); return;
  }
  response.setHeader("Access-Control-Allow-Origin", "null");
  response.setHeader("Access-Control-Expose-Headers", `ETag, Content-Range, X-Pinory-File-Size, ${appBinaryDiagnosticHeader}`);
  response.setHeader("Vary", "Origin");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Referrer-Policy", "no-referrer");
  if (method === "OPTIONS") {
    response.writeHead(204, { "Access-Control-Allow-Methods": "GET, PUT", "Access-Control-Max-Age": "300",
      "Access-Control-Allow-Headers": `${appBinaryFileHeader}, ${appBinaryDiagnosticHeader}, Content-Type, Range` });
    response.end(); return;
  }
  if (method !== "GET" && method !== "PUT") { json(405, { error: "Method not allowed" }); return; }
  const lifetime = createRequestLifetime(request, response, fileIdleMs);
  const suppliedId = request.headers[appBinaryDiagnosticHeader];
  const transferId = method === "GET"
    ? typeof suppliedId === "string" && /^[0-9a-f-]{36}$/i.test(suppliedId) ? suppliedId : randomUUID()
    : undefined;
  let transferSignal: AbortSignal | undefined;
  let streamedBytes = 0, failedOffset = 0;
  try {
    const transfer = appFileAccess.consume(request.headers[appBinaryFileHeader], method === "GET" ? "read" : "write");
    const signal = transferSignal = AbortSignal.any([lifetime.signal, transfer.connection.controller.signal, AbortSignal.timeout(30 * 60_000)]);
    const touch = transferActivity(lifetime);
    await withSecurityContext({ projectDir: transfer.connection.projectDir, requestIdentity: transfer.identity,
      appConnectionId: transfer.connection.id, signal }, async () => {
      const access = appFileAccess.access(transfer, signal);
      if (method === "GET") {
        await workspaceBinaryFiles.read(access, async file => {
          if (transfer.version !== undefined && transfer.version !== file.version) throw staleBinaryFile();
          const requestedRange = readByteRange(request.headers.range, file.size);
          // An empty representation has no satisfiable byte range. Ignore the
          // SDK's first bounded read and return its valid zero-byte body.
          const range = file.size === 0 && requestedRange === false ? undefined : requestedRange;
          if (range === false) {
            response.setHeader("Content-Range", `bytes */${file.size}`);
            throw new BinaryFileError(416, "FILE_RANGE_INVALID", "请求的文件范围无效");
          }
          const size = range ? range.end - range.start + 1 : file.size;
          failedOffset = range?.start ?? 0;
          response.writeHead(range ? 206 : 200, { "Content-Type": "application/octet-stream", "Content-Length": size,
            "Cache-Control": "no-store", "Accept-Ranges": "bytes", "X-Accel-Buffering": "no",
            "Content-Security-Policy": "default-src 'none'; sandbox", ETag: `"${file.version}"`,
            "X-Pinory-File-Size": file.size, [appBinaryDiagnosticHeader]: transferId!,
            ...(range && { "Content-Range": `bytes ${range.start}-${range.end}/${file.size}` }) });
          await pipeFile(file.chunks(range), response, signal, touch, bytes => {
            streamedBytes += bytes;
            failedOffset = (range?.start ?? 0) + streamedBytes;
          });
        });
      } else {
        if (request.headers["content-type"] !== "application/octet-stream") {
          throw new BinaryFileError(415, "FILE_BODY_INVALID", "需要二进制文件内容");
        }
        const length = request.headers["content-length"];
        const saved = await workspaceBinaryFiles.save(access, { body: request, onActivity: touch, expectedVersion: transfer.version,
          contentLength: length === undefined ? undefined : Number(length) });
        try { notifyWorkspaceFiles(access.projectDir, access.path); }
        catch (error) { console.warn("[Pinory] Saved file, but could not notify workspace", (error as NodeJS.ErrnoException).code); }
        if (!response.destroyed) json(200, { status: "saved", path: access.stablePath, version: saved.version });
      }
    });
  } catch (error) {
    const known = transferFailure(error, lifetime.timedOut, transferSignal?.aborted);
    if (response.headersSent || response.destroyed) {
      if (method === "GET" && (!transferSignal?.aborted || lifetime.timedOut)) console.warn("[Pinory] App file transfer interrupted", JSON.stringify({
        transferId, code: known.code, sourceBytesRead: streamedBytes, failedOffset,
      }));
      if (!response.destroyed) response.destroy();
      return;
    }
    // Do not drain arbitrarily large rejected request bodies into the host.
    if (method === "PUT" && !request.complete) response.setHeader("Connection", "close");
    json(known.status, { error: known.message, code: known.code, ...(method === "GET" && {
      transferId, bytesTransferred: streamedBytes, failedOffset,
    }) });
  } finally { lifetime.dispose(); }
}
