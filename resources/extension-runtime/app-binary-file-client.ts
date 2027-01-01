import { appBinaryDiagnosticHeader, appBinaryFileHeader, type AppBinaryFile, type AppBinaryRead, type AppBinarySaveResult, type AppFileSaveAs } from "./app-binary-file-contract.ts";
import { AppCallError, type AppCallOptions } from "./app-operation.ts";

function transferMessage(message: string, diagnostic?: { transferId?: string; bytesTransferred?: number; failedOffset?: number }) {
  const details = [
    diagnostic?.transferId && `传输编号 ${diagnostic.transferId}`,
    diagnostic?.bytesTransferred !== undefined && `已读取 ${diagnostic.bytesTransferred} 字节`,
    diagnostic?.failedOffset !== undefined && `失败偏移 ${diagnostic.failedOffset}`,
  ].filter(Boolean);
  return details.length ? `${message}（${details.join("，")}）` : message;
}

export class AppFileTransferError extends AppCallError {
  readonly status: number;
  readonly fileCode?: string;
  readonly transferId?: string;
  readonly bytesTransferred?: number;
  readonly failedOffset?: number;
  readonly baseMessage: string;
  constructor(status: number, fileCode: string | undefined, message: string,
    diagnostic?: { transferId?: string; bytesTransferred?: number; failedOffset?: number }) {
    super("REMOTE_ERROR", transferMessage(message, diagnostic));
    this.status = status;
    this.fileCode = fileCode;
    this.transferId = diagnostic?.transferId;
    this.bytesTransferred = diagnostic?.bytesTransferred;
    this.failedOffset = diagnostic?.failedOffset;
    this.baseMessage = message;
  }
}

function transferError(status: number, value?: { code?: string; error?: string; transferId?: string;
  bytesTransferred?: number; failedOffset?: number } | null, fallback?: { transferId?: string; bytesTransferred?: number; failedOffset?: number }) {
  const diagnostic = {
    transferId: value?.transferId ?? fallback?.transferId,
    bytesTransferred: value?.bytesTransferred ?? fallback?.bytesTransferred,
    failedOffset: value?.failedOffset ?? fallback?.failedOffset,
  };
  const message = value?.error ?? (status ? `HTTP ${status}` : "文件传输中断");
  return new AppFileTransferError(status, value?.code, message, diagnostic);
}

type TransferOptions = AppCallOptions & { signal: AbortSignal };
function report(options: AppCallOptions, progress: number, total?: number) {
  try { options.onprogress?.({ progress, total }); } catch { /* Observation does not change the result. */ }
}

const appBinaryChunkSize = 4 * 1024 * 1024;
type TicketForRead = (input: AppBinaryRead) => Promise<string>;

function createTransferId() {
  const bytes = new Uint8Array(16);
  try { globalThis.crypto.getRandomValues(bytes); }
  catch {
    const fallback = `${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`;
    for (let index = 0; index < bytes.length; index++)
      bytes[index] = Number.parseInt(fallback.slice(index * 2, index * 2 + 2) || "0", 16);
  }
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = [...bytes].map(value => value.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

async function fetchReadResponse(url: string, ticket: string, input: AppBinaryRead, options: TransferOptions, transferId?: string) {
  const headers: Record<string, string> = { [appBinaryFileHeader]: ticket };
  if (input.range) headers.Range = `bytes=${input.range.start}-${input.range.end}`;
  if (transferId) headers[appBinaryDiagnosticHeader] = transferId;
  let response: Response;
  try { response = await fetch(url, { headers, signal: options.signal, credentials: "omit", redirect: "error", cache: "no-store" }); }
  catch (error) {
    if (options.signal.aborted) throw error;
    throw transferError(0, { error: error instanceof Error ? error.message : String(error) }, { transferId });
  }
  if (!response.ok) throw transferError(response.status, await response.json().catch(() => undefined), { transferId });
  return response;
}

function responseMetadata(response: Response, range?: AppBinaryRead["range"], emptyRangeAllowed = false) {
  const version = response.headers.get("etag")?.replace(/^"|"$/g, "");
  const sizeText = response.headers.get("x-pinory-file-size");
  const lengthText = response.headers.get("content-length");
  const size = sizeText === null ? NaN : Number(sizeText);
  const length = lengthText === null ? NaN : Number(lengthText);
  const transferId = response.headers.get(appBinaryDiagnosticHeader) ?? undefined;
  let validRange = true;
  if (range && size > 0) {
    const expectedEnd = Math.min(range.end, size - 1);
    validRange = response.status === 206 && response.headers.get("content-range") === `bytes ${range.start}-${expectedEnd}/${size}`;
  } else if (range && emptyRangeAllowed && size === 0) {
    validRange = response.status === 200 && length === 0;
  } else if (range) validRange = false;
  if (!version || !Number.isSafeInteger(size) || size < 0 || !Number.isSafeInteger(length) || length < 0 || !response.body || !validRange) {
    void response.body?.cancel();
    throw transferError(response.status, { error: "文件传输响应无效" }, { transferId });
  }
  return { version, size, length, transferId };
}

export async function receiveAppBinaryFile(url: string, ticket: string, input: AppBinaryRead, options: TransferOptions,
  nextTicket?: TicketForRead): Promise<AppBinaryFile> {
  const automatic = !input.range;
  const firstRange = input.range ?? { start: 0, end: appBinaryChunkSize - 1 };
  const initialTransferId = createTransferId();
  const firstResponse = await fetchReadResponse(url, ticket, { ...input, range: firstRange }, options, initialTransferId);
  const first = responseMetadata(firstResponse, firstRange, automatic);
  if (input.version && input.version !== first.version) {
    await firstResponse.body?.cancel();
    throw transferError(409, { code: "FILE_VERSION_CONFLICT", error: "文件版本已变化，请重新打开" },
      { transferId: first.transferId ?? initialTransferId, bytesTransferred: 0, failedOffset: input.range?.start ?? 0 });
  }
  const requestedLength = input.range ? Math.min(input.range.end, first.size - 1) - input.range.start + 1 : first.size;
  if (input.range && (input.range.start >= first.size || first.length !== requestedLength)) {
    await firstResponse.body?.cancel();
    throw transferError(416, { code: "FILE_RANGE_INVALID", error: "请求的文件范围无效" }, { transferId: first.transferId });
  }
  let loaded = 0, reader = firstResponse.body!.getReader(), activeTransferId = first.transferId ?? initialTransferId;
  const total = automatic ? first.size : first.length;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        for (;;) {
          const next = await reader.read();
          if (!next.done) {
            loaded += next.value.byteLength;
            report(options, loaded, total);
            controller.enqueue(next.value);
            return;
          }
          reader.releaseLock();
          if (!automatic || loaded >= first.size) { controller.close(); return; }
          if (!nextTicket) throw new Error("分段读取缺少后续授权接口");
          const start = loaded, end = Math.min(start + appBinaryChunkSize, first.size) - 1;
          const nextRead = { range: { start, end }, version: first.version };
          const nextTransfer = await fetchReadResponse(url, await nextTicket(nextRead), nextRead, options, activeTransferId);
          const metadata = responseMetadata(nextTransfer, nextRead.range);
          if (metadata.version !== first.version || metadata.size !== first.size || metadata.length !== end - start + 1) {
            await nextTransfer.body?.cancel();
            throw transferError(409, { code: "FILE_VERSION_CONFLICT", error: "文件版本或大小在分段读取期间变化" }, {
              transferId: metadata.transferId ?? activeTransferId, bytesTransferred: loaded, failedOffset: start,
            });
          }
          activeTransferId = metadata.transferId ?? activeTransferId;
          reader = nextTransfer.body!.getReader();
        }
      } catch (error) {
        if (options.signal.aborted) { controller.error(error); return; }
        const failedOffset = automatic ? loaded : input.range!.start + loaded;
        const failure = error instanceof AppFileTransferError
          ? new AppFileTransferError(error.status, error.fileCode, error.baseMessage, {
            transferId: error.transferId ?? activeTransferId, bytesTransferred: loaded, failedOffset,
          })
          : transferError(0, { error: error instanceof Error ? error.message : String(error) }, {
            transferId: activeTransferId, bytesTransferred: loaded, failedOffset,
          });
        await reader.cancel(failure).catch(() => {});
        try { reader.releaseLock(); } catch { /* The fetch body may already be errored. */ }
        controller.error(failure);
      }
    },
    async cancel(reason) { await reader.cancel(reason).catch(() => {}); },
  }, { highWaterMark: 0 });
  return { version: first.version, size: first.size, body };
}

export function sendAppBinaryFile(url: string, ticket: string, content: Blob, options: TransferOptions): Promise<AppBinarySaveResult> {
  return new Promise((resolve, reject) => {
    options.signal.throwIfAborted();
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    xhr.open("PUT", url);
    xhr.responseType = "json";
    xhr.setRequestHeader(appBinaryFileHeader, ticket);
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.upload.onprogress = event => report(options, event.loaded, event.lengthComputable ? event.total : content.size);
    xhr.onload = () => {
      if (xhr.status === 200 && xhr.response?.status === "saved") resolve(xhr.response);
      else reject(transferError(xhr.status, xhr.response));
    };
    xhr.onerror = () => reject(transferError(xhr.status));
    xhr.onabort = () => reject(options.signal.reason);
    xhr.onloadend = () => options.signal.removeEventListener("abort", abort);
    options.signal.addEventListener("abort", abort, { once: true });
    try { xhr.send(content); }
    catch (error) { options.signal.removeEventListener("abort", abort); reject(error); }
  });
}

export function downloadAppFile({ name, content }: AppFileSaveAs) {
  const url = URL.createObjectURL(content);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  try { anchor.click(); }
  finally { setTimeout(() => URL.revokeObjectURL(url), 60_000); }
  return { status: "download-started" as const, name };
}
