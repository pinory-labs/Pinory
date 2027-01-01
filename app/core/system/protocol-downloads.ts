import { constants } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { BinaryFileError, staleBinaryFile } from "../security/binary-storage.ts";
import type { LinuxFileProtocols, NativeSourceLease, ProtocolCredential, ProtocolSource } from "./file-protocol.ts";

const unavailable = () => new BinaryFileError(404, "FILE_NOT_AVAILABLE", "服务器文件不存在或不可读取");
const busy = () => new BinaryFileError(429, "FILE_TRANSFER_BUSY", "服务器文件下载繁忙，请稍后重试");
const maxBlock = 128 * 1024;

async function openOriginal(root: string, path: string) {
  const names = path.split("/");
  if (!path || names.some(part => !part || /[\\\x00-\x1f\x7f]/.test(part)
    || [".", "..", ".git", ".pi"].includes(part.toLowerCase()))) throw unavailable();
  const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
  let directory = await open(root, flags | constants.O_DIRECTORY);
  try {
    for (const name of names.slice(0, -1)) {
      const next = await open(`/proc/self/fd/${directory.fd}/${name}`, flags | constants.O_DIRECTORY);
      await directory.close();
      directory = next;
    }
    return await open(`/proc/self/fd/${directory.fd}/${names.at(-1)}`, flags);
  } finally { await directory.close(); }
}

type Download = {
  owner: string;
  stop: AbortController;
  ready: Promise<{ file: FileHandle; stamp: string; size: number }>;
  task?: Promise<unknown>;
  file?: FileHandle;
  lease?: NativeSourceLease;
  closing?: Promise<void>;
};
const stamp = (stat: Awaited<ReturnType<typeof readStat>>) => `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
const readStat = (file: FileHandle) => file.stat({ bigint: true });

/** Read-only transport leases in the trusted protocol service. The App never
 * receives an execution mount or a credential for downloading a file. */
export class ProtocolDownloads {
  private readonly active = new Map<string, Download>();
  private readonly protocols: LinuxFileProtocols;
  constructor(protocols: LinuxFileProtocols) { this.protocols = protocols; }

  async open(owner: string, id: string, source: ProtocolSource, path: string, credential: ProtocolCredential | undefined, signal: AbortSignal) {
    if (this.active.size >= 16 || this.active.has(id)) throw busy();
    const item: Download = { owner, stop: new AbortController(), ready: Promise.resolve(undefined!) };
    const combined = AbortSignal.any([signal, item.stop.signal]);
    this.active.set(id, item);
    item.ready = (async () => {
      item.lease = await this.protocols.acquire({ ...source, access: "read" }, { stop: () => this.close(owner, id) }, combined, credential);
      item.file = await openOriginal(item.lease.path, path);
      combined.throwIfAborted();
      const stat = await readStat(item.file);
      if (!stat.isFile() || stat.size > BigInt(Number.MAX_SAFE_INTEGER)) throw unavailable();
      return { file: item.file, size: Number(stat.size), stamp: stamp(stat) };
    })();
    try { return { size: (await item.ready).size }; }
    catch (error) { await this.close(owner, id); throw error; }
  }

  private async use<T>(owner: string, id: string, signal: AbortSignal, action: (file: Awaited<Download["ready"]>) => Promise<T>) {
    const item = this.active.get(id);
    if (!item || item.owner !== owner || item.closing) throw unavailable();
    if (item.task) throw busy();
    const task = item.task = (async () => {
      const file = await item.ready;
      const check = () => { signal.throwIfAborted(); item.stop.signal.throwIfAborted(); };
      check();
      const result = await action(file);
      check();
      return result;
    })();
    try { return await task; } finally { item.task = undefined; }
  }

  read(owner: string, id: string, position: number, length: number, signal: AbortSignal) {
    return this.use(owner, id, signal, async opened => {
      if (!Number.isSafeInteger(position) || !Number.isSafeInteger(length) || position < 0 || length < 1
        || length > maxBlock || length > opened.size - position) throw unavailable();
      const buffer = Buffer.allocUnsafe(length);
      const { bytesRead } = await opened.file.read(buffer, 0, length, position);
      return buffer.subarray(0, bytesRead).toString("base64");
    });
  }

  verify(owner: string, id: string, signal: AbortSignal) {
    return this.use(owner, id, signal, async opened => {
      if (stamp(await readStat(opened.file)) !== opened.stamp) throw staleBinaryFile();
    });
  }

  async close(owner: string, id: string) {
    const item = this.active.get(id);
    if (!item || item.owner !== owner) return;
    return item.closing ??= (async () => {
      item.stop.abort();
      await Promise.allSettled([item.ready, item.task]);
      try { await item.file?.close(); }
      finally {
        try { await item.lease?.release(); }
        finally { this.active.delete(id); }
      }
    })();
  }

  async release(owner: string) {
    await Promise.all([...this.active].filter(([, item]) => item.owner === owner).map(([id]) => this.close(owner, id)));
  }
}
