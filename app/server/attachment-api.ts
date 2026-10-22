import type { IncomingMessage, ServerResponse } from "node:http";
import { createReadStream, existsSync, lstatSync, mkdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import { isSameOrInsideDirectory } from "../core/path-utils.ts";
import { enforceExecutionAsync } from "../core/execution-policy.ts";
import { HttpError, contentType, isJsonRequest, readBinaryBody, readJsonBody, readString, requestBodyMaxBytes, sendJson } from "./http.ts";

/** Chat attachment transport remains usable when every App is uninstalled. */
export async function handleAttachmentApi(options: {
  request: IncomingMessage; response: ServerResponse; url: URL;
  findProject: (id: string) => { id: string; path: string } | undefined;
}): Promise<boolean> {
  const { request, response, url } = options;
  if (url.pathname !== "/api/attachments") return false;
  const operation = url.searchParams.get("operation");
  if (operation === "download" && (request.method === "GET" || request.method === "HEAD")) {
    const project = options.findProject(url.searchParams.get("projectId") ?? "");
    if (!project) throw new HttpError(404, "Project not found");
    const root = realpathSync(project.path);
    const requested = resolve(root, url.searchParams.get("path") ?? "");
    if (!isSameOrInsideDirectory(root, requested) || !existsSync(requested)) throw new HttpError(404, "Attachment not found");
    const file = realpathSync(requested);
    if (!isSameOrInsideDirectory(root, file) || !statSync(file).isFile()) throw new HttpError(403, "Attachment path is outside project");
    await enforceExecutionAsync({ projectDir: project.path, source: "system", capability: "file-read", operation: "attachment.download", resourceKind: "path", resource: file });
    const disposition = url.searchParams.get("inline") === "1" ? "inline" : "attachment";
    const size = statSync(file).size;
    const range = request.method === "GET" && !request.headers["if-range"] ? readByteRange(request.headers.range, size) : undefined;
    if (range === false) {
      response.writeHead(416, { "Content-Range": "bytes */" + size, "Accept-Ranges": "bytes", "Content-Length": 0 });
      response.end(); return true;
    }
    response.writeHead(range ? 206 : 200, { "Content-Type": contentType(file), "Content-Length": range ? range.end - range.start + 1 : size,
      "Accept-Ranges": "bytes", ...(range ? { "Content-Range": "bytes " + range.start + "-" + range.end + "/" + size } : {}),
      "Content-Disposition": `${disposition}; filename*=UTF-8''${encodeURIComponent(basename(file))}`, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    if (request.method === "HEAD") { response.end(); return true; }
    const stream = createReadStream(file, range || undefined);
    response.on("close", () => stream.destroy());
    stream.on("error", error => response.destroy(error)); stream.pipe(response); return true;
  }
  if ((operation === "upload" || operation === "upload-temp") && request.method === "POST") {
    const body = isJsonRequest(request) ? await readJsonBody(request) : undefined;
    const project = options.findProject(body ? readString(body, "projectId") : url.searchParams.get("projectId") ?? "");
    if (!project) throw new HttpError(404, "Project not found");
    const root = realpathSync(project.path);
    const segments = operation === "upload-temp" ? [".pi", "tmp"] : ["Attachments"];
    const directory = join(root, ...segments);
    await enforceExecutionAsync({ projectDir: project.path, source: "system", capability: "file-write", operation: `attachment.${operation}`, resourceKind: "path", resource: directory });
    let current = root;
    for (const segment of segments) {
      current = join(current, segment);
      if (!existsSync(current)) mkdirSync(current);
      if (lstatSync(current).isSymbolicLink() || !lstatSync(current).isDirectory()) throw new HttpError(403, "Attachment directory cannot be a link");
    }
    const rawName = body ? readString(body, "name") : url.searchParams.get("name") ?? "attachment";
    const name = basename(rawName.replaceAll("\\", "/")).replace(/[<>:"|?*\x00-\x1f]/g, "_").replace(/[. ]+$/, "") || "attachment";
    const data = body ? Buffer.from(readString(body, "contentBase64"), "base64") : await readBinaryBody(request, requestBodyMaxBytes);
    if (data.length > requestBodyMaxBytes) throw new HttpError(413, "Attachment too large");
    let fileName = name;
    for (let suffix = 1; existsSync(join(directory, fileName)); suffix++) fileName = `${suffix}-${name}`;
    const file = join(directory, fileName); writeFileSync(file, data, { flag: "wx" });
    sendJson(response, 200, { name: fileName, path: file, relativePath: relative(root, file).replaceAll("\\", "/"),
      mimeType: body?.mimeType ?? url.searchParams.get("mimeType") ?? request.headers["content-type"] ?? contentType(file) }); return true;
  }
  throw new HttpError(405, "Attachment operation unavailable");
}

function readByteRange(value: string | undefined, size: number): { start: number; end: number } | false | undefined {
  if (!value) return undefined;
  const match = /^bytes=(\d*)-(\d*)$/.exec(value.trim());
  if (!match || (!match[1] && !match[2]) || size === 0) return false;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= size || end < start) return false;
  return { start, end };
}
