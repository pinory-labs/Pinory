/** Shared HTTP primitives; business handlers remain in their extension packages. */
import type { IncomingMessage, OutgoingHttpHeaders, ServerResponse } from "node:http";
import { extname } from "node:path";
import { browserImageMimeType, svgImageMimeType } from "./browser-image-formats.ts";

/** An SVG can also be navigated to as an active document; keep it image-only. */
export function svgImageResponseHeaders(mimeType: string): OutgoingHttpHeaders {
  return mimeType === svgImageMimeType ? {
    "Content-Security-Policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'",
    "X-Content-Type-Options": "nosniff"
  } : {};
}

export class HttpError extends Error {
  readonly statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

export const requestBodyMaxBytes = 4 * 1024 * 1024;

const jsonBodies = new WeakMap<IncomingMessage, Promise<{ body: Record<string, unknown>; size: number }>>();
export function readJsonBody(request: IncomingMessage, maxBytes = requestBodyMaxBytes): Promise<Record<string, unknown>> {
  let result = jsonBodies.get(request);
  if (!result) {
    result = parseJsonBody(request, maxBytes);
    jsonBodies.set(request, result);
  }
  return result.then(({ body, size }) => {
    if (size > maxBytes) throw new HttpError(413, "Upload too large");
    return body;
  });
}
async function parseJsonBody(request: IncomingMessage, maxBytes: number): Promise<{ body: Record<string, unknown>; size: number }> {
  const bytes = await readBinaryBody(request, maxBytes);
  const text = bytes.toString("utf8").replace(/^\uFEFF/, "");
  if (!text.trim()) return { body: {}, size: bytes.length };
  let parsed: unknown;
  try { parsed = JSON.parse(text); }
  catch { throw new HttpError(400, "Invalid JSON request"); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new HttpError(400, "Request must contain a JSON object");
  return { body: parsed as Record<string, unknown>, size: bytes.length };
}

export function readBinaryBody(request: IncomingMessage, maxBytes: number, signal?: AbortSignal): Promise<Buffer<ArrayBuffer>> {
  const contentLength = readRequestContentLength(request);
  if (contentLength !== undefined && contentLength > maxBytes) {
    throw new HttpError(413, "Upload too large");
  }

  return new Promise<Buffer<ArrayBuffer>>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let rejected = false;
    const fail = (error: unknown) => {
      if (rejected) return;
      rejected = true;
      chunks.length = 0;
      signal?.removeEventListener("abort", abort);
      reject(error);
    };
    const abort = () => fail(signal?.reason ?? new HttpError(408, "Request timed out"));
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    request.on("data", (chunk: Buffer) => {
      if (rejected) return;
      total += chunk.length;
      if (total > maxBytes) {
        fail(new HttpError(413, "Upload too large"));
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => {
      if (rejected) return;
      signal?.removeEventListener("abort", abort);
      resolve(Buffer.concat(chunks, total));
    });
    request.on("error", fail);
    request.on("aborted", () => fail(new HttpError(400, "Request aborted")));
  });
}

export function readRequestContentLength(request: IncomingMessage): number | undefined {
  const value = readHeaderValue(request, "content-length");
  if (!value) return undefined;
  const parsed = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(parsed)) throw new HttpError(400, "Invalid content length");
  return parsed;
}

export function readHeaderValue(request: IncomingMessage, key: string): string | undefined {
  const value = request.headers[key];
  if (Array.isArray(value)) return value[0];
  return typeof value === "string" ? value : undefined;
}

export function readRequestMimeType(request: IncomingMessage): string | undefined {
  const value = readHeaderValue(request, "content-type");
  return value?.split(";", 1)[0]?.trim().toLowerCase() || undefined;
}

export function isJsonRequest(request: IncomingMessage): boolean {
  return readRequestMimeType(request) === "application/json";
}

export function readRequiredQueryString(url: URL, key: string): string {
  const value = url.searchParams.get(key);
  if (value === null) {
    throw new HttpError(400, "Invalid request");
  }
  return value;
}

export function sendJson(response: ServerResponse, statusCode: number, data: unknown, headers: OutgoingHttpHeaders = {}): void {
  const body = JSON.stringify(data);
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...headers
  });
  response.end(body);
}

export function sendText(response: ServerResponse, statusCode: number, data: string): void {
  response.writeHead(statusCode, {
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "no-store"
  });
  response.end(data);
}

export function sendHtml(response: ServerResponse, statusCode: number, data: string, extraHeaders: OutgoingHttpHeaders = {}): void {
  response.writeHead(statusCode, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    ...extraHeaders
  });
  response.end(data);
}

export function contentType(filePath: string): string {
  const image = browserImageMimeType(filePath);
  if (image) return image;
  switch (extname(filePath).toLowerCase()) {
    case ".txt":
    case ".log":
      return "text/plain; charset=utf-8";
    case ".md":
      return "text/markdown; charset=utf-8";
    case ".csv":
      return "text/csv; charset=utf-8";
    case ".pdf":
      return "application/pdf";
    case ".docx":
      return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    case ".xlsx":
      return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    case ".pptx":
      return "application/vnd.openxmlformats-officedocument.presentationml.presentation";
    case ".zip":
      return "application/zip";
    case ".mp3":
      return "audio/mpeg";
    case ".mp4":
      return "video/mp4";
    case ".webm": return "video/webm";
    case ".ogg": return "audio/ogg";
    case ".wav": return "audio/wav";
    case ".woff": return "font/woff";
    case ".woff2": return "font/woff2";
    case ".ttf": return "font/ttf";
    case ".otf": return "font/otf";
    case ".htm":
    case ".html":
      return "text/html; charset=utf-8";
    case ".mjs":
    case ".js":
      return "text/javascript; charset=utf-8";
    case ".css":
      return "text/css; charset=utf-8";
    case ".json":
      return "application/json; charset=utf-8";
    default:
      return "application/octet-stream";
  }
}

export function readIntegerQuery(url: URL, key: string): number | undefined {
  const value = url.searchParams.get(key);
  if (value === null || value.trim() === "") return undefined;
  const parsed = Number(value);
  if (!/^-?\d+$/.test(value) || !Number.isSafeInteger(parsed)) throw new HttpError(400, `Invalid integer query: ${key}`);
  return parsed;
}

export function readString(body: Record<string, unknown>, key: string): string {
  const value = body[key];
  if (typeof value !== "string") {
    throw new HttpError(400, "Invalid request");
  }
  return value;
}

export function readOptionalString(body: Record<string, unknown>, key: string): string | undefined {
  const value = body[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    throw new HttpError(400, "Invalid request");
  }
  return value;
}

export function readBoolean(body: Record<string, unknown>, key: string): boolean {
  const value = body[key];
  if (typeof value !== "boolean") {
    throw new HttpError(400, "Invalid request");
  }
  return value;
}

export function readOptionalBoolean(body: Record<string, unknown>, key: string): boolean | undefined {
  const value = body[key];
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") {
    throw new HttpError(400, "Invalid request");
  }
  return value;
}

export function readStringArray(body: Record<string, unknown>, key: string): string[] {
  const value = body[key];
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new HttpError(400, "Invalid request");
  }
  return value;
}
