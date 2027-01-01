import { spawn, type ChildProcessByStdio } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { buildDir } from "../paths.ts";
import { BinaryFileError, staleBinaryFile, uncertainBinarySave, unsupportedBinaryStorage,
  type BinaryLocation, type BinaryStageLocation, type BinaryStorage } from "./binary-storage.ts";

const bound = 128 * 1024;
const versionPattern = /^bin1-[a-f0-9]{64}$/;
type Reply = { error?: string; exists?: boolean; version?: string; size: number; length?: number };

export function nativeBinaryExecutable() {
  const platform = process.platform;
  if (platform !== "win32" && platform !== "darwin") return undefined;
  const path = join(buildDir, "security", "native-binary", `${platform}-${process.arch}`, platform === "win32" ? "transfer.exe" : "transfer");
  return existsSync(path) ? path : undefined;
}

class NativeBinarySession {
  private readonly worker: ChildProcessByStdio<Writable, Readable, null>;
  private readonly input: AsyncIterator<Buffer>;
  private remainder: Buffer = Buffer.alloc(0);
  private readonly exited: Promise<void>;
  private readonly signal: AbortSignal;
  private closing?: Promise<void>;
  private busy = false;
  private readonly abort = () => { void this.close(); };

  constructor(executable: string, signal: AbortSignal) {
    signal.throwIfAborted();
    this.signal = signal;
    this.worker = spawn(executable, [], {
      stdio: ["pipe", "pipe", process.env.PINORY_TRACE_FILE_PROTOCOLS === "1" ? "inherit" : "ignore"], windowsHide: true,
      env: process.platform === "win32" && process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {},
    });
    this.worker.stdin.on("error", () => {});
    this.worker.on("error", () => {});
    this.input = this.worker.stdout[Symbol.asyncIterator]();
    this.exited = new Promise(resolve => this.worker.once("close", () => resolve()));
    signal.addEventListener("abort", this.abort, { once: true });
  }

  close() {
    return this.closing ??= (async () => {
      this.signal.removeEventListener("abort", this.abort);
      this.worker.stdin.end();
      this.worker.stdout.resume();
      const stop = setTimeout(() => this.worker.kill(), 2_000);
      stop.unref();
      try { await this.exited; }
      finally { clearTimeout(stop); }
    })();
  }

  private async fill() {
    const next = await this.input.next();
    if (next.done) throw new Error(`Native file helper stopped responding (exit=${this.worker.exitCode}, signal=${this.worker.signalCode}, aborted=${this.signal.aborted})`);
    this.remainder = this.remainder.length ? Buffer.concat([this.remainder, next.value]) : next.value;
  }

  private async respond(): Promise<Reply> {
    let separator: number;
    while ((separator = this.remainder.indexOf(10)) === -1) {
      if (this.remainder.length >= 1024) throw new Error("Malformed native file response");
      await this.fill();
    }
    if (separator > 1024) throw new Error("Malformed native file response");
    const output = JSON.parse(this.remainder.subarray(0, separator).toString("utf8")) as Reply;
    this.remainder = this.remainder.subarray(separator + 1);
    return output;
  }

  private send(buffer: Buffer) {
    return new Promise<void>((resolve, reject) => this.worker.stdin.write(buffer, error => error ? reject(error) : resolve()));
  }

  async request(command: { op: string; [key: string]: unknown }, upload?: Buffer, download?: Buffer) {
    this.signal.throwIfAborted();
    if (this.closing || this.busy) throw new Error("Native file operation already in progress or closed");
    this.busy = true;
    try {
      const header = Buffer.from(JSON.stringify(command) + "\n");
      if (header.length > 48 * 1024) throw unsupportedBinaryStorage();
      if (upload) {
        this.worker.stdin.cork();
        const sendingHeader = this.send(header);
        const sendingContent = this.send(upload);
        this.worker.stdin.uncork();
        await Promise.all([sendingHeader, sendingContent]);
      } else await this.send(header);
      const output = await this.respond();
      if (output.error) throw nativeError(output.error);
      if (download) {
        const length = output.length ?? 0;
        if (!Number.isInteger(length) || length < 0 || length > download.length) throw new Error("Invalid native read length");
        for (let offset = 0; offset < length;) {
          if (!this.remainder.length) await this.fill();
          const count = this.remainder.copy(download, offset, 0, Math.min(this.remainder.length, length - offset));
          this.remainder = this.remainder.subarray(count);
          offset += count;
        }
      }
      return output;
    } catch (error) {
      if (command.op === "commit" && !(error instanceof BinaryFileError)) throw uncertainBinarySave();
      throw error;
    } finally { this.busy = false; }
  }
}

function nativeError(code: string) {
  switch (code) {
    case "conflict": return staleBinaryFile();
    case "uncertain": return uncertainBinarySave();
    case "unsupported": return unsupportedBinaryStorage();
    case "missing": return new BinaryFileError(404, "FILE_NOT_AVAILABLE", "文件不存在、位置已变化或不能访问");
    case "denied": return new BinaryFileError(403, "FILE_ACCESS_DENIED", "当前应用无权访问此文件");
    case "full": return new BinaryFileError(507, "FILE_STORAGE_FULL", "项目配额或磁盘空间不足");
    default: return new BinaryFileError(500, "FILE_TRANSFER_FAILED", "文件传输未确认完成，请检查后再试");
  }
}

export class NativeBinaryStorage implements BinaryStorage {
  readonly canOverwrite = true;
  private readonly executable: string;
  constructor(executable: string) { this.executable = executable; }

  async inspect({ path, signal }: BinaryLocation) {
    const session = new NativeBinarySession(this.executable, signal);
    try {
      const { exists, version } = await session.request({ op: "inspect", path });
      if (!exists) return { exists: false as const };
      if (!version || !versionPattern.test(version)) throw unsupportedBinaryStorage();
      return { exists: true as const, version };
    }
    finally { await session.close(); }
  }

  async openRead({ path, signal, anchor }: BinaryLocation) {
    // The registry's directory identity needs a verified native mapping before
    // registered shared roots can use this adapter.
    if (anchor) throw unsupportedBinaryStorage();
    const session = new NativeBinarySession(this.executable, signal);
    try {
      const { size, version } = await session.request({ op: "openRead", path });
      if (!Number.isSafeInteger(size) || size < 0 || !version || !versionPattern.test(version)) throw unsupportedBinaryStorage();
      return {
        size, version,
        verify: async () => { await session.request({ op: "verify" }); },
        read: async (buffer: Buffer, offset: number, length: number, position: number) => ({
          bytesRead: (await session.request({ op: "read", offset: position, length }, undefined, buffer.subarray(offset, offset + length))).length ?? 0,
        }),
        close: () => session.close(),
      };
    } catch (error) { await session.close(); throw error; }
  }

  async openWrite({ path, signal }: BinaryLocation, stage: BinaryStageLocation, expectedVersion?: string) {
    const session = new NativeBinarySession(this.executable, signal);
    try {
      await session.request({ op: "openWrite", path, root: stage.root, parts: stage.parts, stage: stage.name, expected: expectedVersion });
      return {
        write: async (buffer: Buffer, offset: number, length: number) => {
          length = Math.min(length, bound);
          return { bytesWritten: (await session.request({ op: "write", length }, buffer.subarray(offset, offset + length))).length ?? 0 };
        },
        flush: async () => { await session.request({ op: "flush" }); },
        commit: async () => {
          const { version } = await session.request({ op: "commit" });
          if (!version || !versionPattern.test(version)) throw uncertainBinarySave();
          return version;
        },
        close: () => session.close(),
      };
    } catch (error) { await session.close(); throw error; }
  }
}
