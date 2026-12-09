import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { HttpError, readBinaryBody } from "../../../resources/extension-runtime/http.ts";
import { botFileSegments, maxBotOutputBytes, type TaskFile } from "./task-files.ts";
import { isBotAttachmentName, maxBotInputBytes, maxBotFileCount } from "../../shared/bots.ts";
import { BotServiceError } from "./failure.ts";

export { maxBotInputBytes, maxBotFileCount } from "../../shared/bots.ts";
const maxMetadataBytes = 256 * 1024;
const contentType = "application/octet-stream";

export function botRequestBody(command: unknown, files: readonly TaskFile[]) {
  if (!files.length) return { body: JSON.stringify(command), contentType: "application/json" };
  const body = new FormData();
  body.set("command", JSON.stringify(command));
  for (const file of files) body.append("attachment", new Blob([Uint8Array.from(file.content)]), file.name);
  return { body };
}

export async function readBotRequest(request: IncomingMessage, allowAttachments = true) {
  const type = request.headers["content-type"] ?? "";
  const multipart = type.startsWith("multipart/form-data;");
  if (multipart && !allowAttachments) throw new HttpError(400, "此 Bot 操作不接受附件");
  const bytes = await readBinaryBody(request, maxMetadataBytes + (multipart ? maxBotInputBytes : 0),
    AbortSignal.timeout(30_000)).catch(error => {
    if (error instanceof DOMException && error.name === "TimeoutError")
      throw new HttpError(408, "读取 Bot 消息超时，请重新发送");
    throw error;
  });
  if (!multipart) return { command: JSON.parse(bytes.toString("utf8")) as unknown, files: [] as TaskFile[] };
  const parsed = await new Response(bytes, { headers: { "content-type": type } }).formData();
  const commands = parsed.getAll("command"), entries = parsed.getAll("attachment");
  if (commands.length !== 1 || typeof commands[0] !== "string" || Buffer.byteLength(commands[0]) > maxMetadataBytes ||
      entries.length > maxBotFileCount || [...parsed.keys()].some(key => key !== "command" && key !== "attachment"))
    throw new Error("Bot 附件参数无效");
  const files: TaskFile[] = [];
  const names = new Set<string>();
  let total = 0;
  for (const entry of entries) {
    if (typeof entry === "string" || !isBotAttachmentName(entry.name))
      throw new Error("Bot 附件名称无效");
    const normalized = entry.name.normalize("NFC").toLowerCase();
    total += entry.size;
    if (total > maxBotInputBytes || names.has(normalized)) throw new Error("Bot 附件过大或名称重复");
    names.add(normalized);
    files.push({ name: entry.name, content: new Uint8Array(await entry.arrayBuffer()) });
  }
  return { command: JSON.parse(commands[0]) as unknown, files };
}

export function writeBotFileHeaders(response: ServerResponse, fileName: string, size: number) {
  const name = encodeURIComponent(botFileSegments(fileName).at(-1)!);
  response.writeHead(200, {
    "Content-Type": contentType, "Content-Disposition": `attachment; filename*=UTF-8''${name}`,
    "Content-Length": size, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
    "X-Pinory-Bot-Filename": encodeURIComponent(fileName),
  });
}

export function sendBotFile(response: ServerResponse, file: TaskFile) {
  writeBotFileHeaders(response, file.name, file.content.byteLength);
  response.end(file.content);
}

async function botFileResponse(response: Response, limit = maxBotOutputBytes) {
  try {
    // The same response contract serves downloads, save-to-project and
    // workspace exports. Downstream callers must not see a missing result as
    // invalid input or receive a raw error body from the other host.
    if (response.status === 404 || response.status === 410)
      throw new BotServiceError(404, "Bot 文件已过期或不存在");
    if (response.status === 403) throw new BotServiceError(403, "无权读取此 Bot 文件");
    if (response.status === 429) throw new BotServiceError(429, "Bot 当前繁忙，请稍后再试");
    const filename = response.headers.get("X-Pinory-Bot-Filename");
    const length = response.headers.get("content-length");
    if (response.status !== 200 || !filename || !response.body || response.headers.get("content-type") !== contentType ||
      !length || !/^\d{1,9}$/.test(length)) throw new BotServiceError(502, "作者主机未返回可用的 Bot 文件");
    const name = decodeURIComponent(filename), size = Number(length);
    botFileSegments(name);
    if (size > limit) throw new BotServiceError(413, "Bot 文件超出大小限制");
    return { name, size, body: response.body };
  } catch (error) {
    await response.body?.cancel().catch(() => {});
    if (error instanceof BotServiceError) throw error;
    throw new BotServiceError(502, "作者主机返回的 Bot 文件信息无效");
  }
}

async function* botFileChunks(body: ReadableStream<Uint8Array>, size: number) {
  const reader = body.getReader();
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > size) throw new Error("Bot 文件大小与记录不符");
      yield value;
    }
    if (total !== size) throw new Error("Bot 文件下载不完整");
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}

export async function readBotFile(response: Response): Promise<TaskFile> {
  const { name, size, body } = await botFileResponse(response);
  const content = Buffer.allocUnsafe(size);
  let offset = 0;
  for await (const chunk of botFileChunks(body, size)) {
    content.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { name, content };
}

/** Relay a download with backpressure and a byte limit, without a second full server-side copy. */
export async function forwardBotFile(upstream: Response, response: ServerResponse, assertAccess: () => void, limit?: number) {
  const { name, size, body } = await botFileResponse(upstream, limit);
  try { assertAccess(); }
  catch (error) { await body.cancel().catch(() => {}); throw error; }
  writeBotFileHeaders(response, name, size);
  try { await pipeline(Readable.from(botFileChunks(body, size), { objectMode: false }), response); }
  catch (error) { if (!response.destroyed) response.destroy(error instanceof Error ? error : undefined); }
}
