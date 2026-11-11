import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { appDir, buildDir } from '../paths.ts';

import type { NativeDirectoryEntry } from '../../../resources/extension-runtime/native-directory.ts';
export type { NativeDirectoryEntry } from '../../../resources/extension-runtime/native-directory.ts';
type Reply = { entries: NativeDirectoryEntry[]; done: boolean; file?: { bytes: Uint8Array; version: string }; error?: { message: string; code?: string } };
export type DirectoryPageInput = {
  /** Bound by Core, never supplied as an authority by the caller. */
  owner: string; source: string; path: string; local: boolean;
  cursor?: string; limit: number; showHidden?: boolean; excludeNames?: string[]; signal?: AbortSignal;
};
export type NativeFileInput = Omit<DirectoryPageInput, 'cursor' | 'limit' | 'showHidden' | 'excludeNames'>;
type DirectoryReadOptions = Pick<DirectoryPageInput, 'limit' | 'showHidden' | 'excludeNames'>;
type NativeDirectoryPage = { entries: NativeDirectoryEntry[]; done: boolean };
type Pending = { resolve(value: Reply): void; reject(error: unknown): void; cleanup(): void };
type Entry = { worker: Worker; owner: string; source: string; path: string; local: boolean; options: string;
  cursor?: string; fileIdle?: boolean; idle?: ReturnType<typeof setTimeout>; pending?: Pending; retiring: boolean; exit: Promise<void>; usedAt: number };
const failure = (code: string, message: string) => Object.assign(new Error(message), { code });

/** Bounded native directory handles and regular-file reads. Registration opens nothing. A blocked
 * synchronous OS call stays off Core's event loop. A retiring worker still
 * occupies its slot until actual exit; a timeout never proves I/O cancelled. */
export class NativeFilesystem {
  private readonly entries = new Set<Entry>();
  private readonly cursors = new Map<string, Entry>();
  private readonly failedSources = new Map<string, number>();
  private readonly maxWorkers: number;
  private readonly localReserve: number;
  private readonly idleMs: number;
  private readonly timeoutMs: number;
  private readonly createWorker: () => Worker;
  private closed = false;
  private closing?: Promise<void>;

  constructor(options: { maxWorkers?: number; localReserve?: number; idleMs?: number; timeoutMs?: number; createWorker?: () => Worker } = {}) {
    this.maxWorkers = options.maxWorkers ?? 8; this.localReserve = options.localReserve ?? 2;
    this.idleMs = options.idleMs ?? 20_000; this.timeoutMs = options.timeoutMs ?? 5_000;
    if (!Number.isSafeInteger(this.maxWorkers) || this.maxWorkers < 1 || !Number.isSafeInteger(this.localReserve)
      || this.localReserve < 0 || this.localReserve >= this.maxWorkers || !Number.isFinite(this.idleMs) || this.idleMs <= 0
      || !Number.isFinite(this.timeoutMs) || this.timeoutMs <= 0) throw new Error('Invalid directory pool limits');
    this.createWorker = options.createWorker ?? (() => {
      const source = join(appDir, 'core/security/native-filesystem-worker.ts');
      return new Worker(existsSync(source) ? source : join(buildDir, 'server/native-filesystem-worker.js'), { execArgv: ['--experimental-strip-types'] });
    });
  }

  async read(input: DirectoryPageInput): Promise<{ entries: NativeDirectoryEntry[]; nextCursor?: string }> {
    return this.readNative(input);
  }
  /** Bounded regular-file reads share the directory budget and local reserve.
   * No permission state or App presentation state crosses this boundary. */
  async readFile(input: NativeFileInput): Promise<{ bytes: Uint8Array; version: string }> {
    this.checkAdmission(input);
    // Reuse execution only, never cached permissions or content. Claim before
    // yielding so concurrent callers cannot enter the same physical Worker.
    let entry = [...this.entries].find(candidate => candidate.fileIdle && !candidate.retiring
      && candidate.owner === input.owner && candidate.source === input.source && candidate.local === input.local);
    if (entry) { entry.fileIdle = false; clearTimeout(entry.idle); entry.idle = undefined; }
    else entry = await this.acquire({ ...input, limit: 1 }, 'file');
    entry.usedAt = Date.now();
    let reusable = false;
    try {
      const reply = await this.send(entry, { ...input, limit: 1, file: true });
      if (reply.error) throw Object.assign(new Error(reply.error.message), { code: reply.error.code });
      if (!reply.file) throw failure('FILE_READ_INVALID', '文件读取未返回内容');
      reusable = true;
      return reply.file;
    } finally {
      if (!reusable || entry.retiring || this.closed) this.retire(entry);
      else {
        entry.fileIdle = true; entry.worker.unref();
        entry.idle = setTimeout(() => this.retire(entry!), this.idleMs); entry.idle.unref();
      }
    }
  }
  async inspect(input: Omit<DirectoryPageInput, 'cursor' | 'limit' | 'showHidden' | 'excludeNames'>): Promise<NativeDirectoryEntry> {
    const result = await this.readNative({ ...input, limit: 1, entry: true });
    if (!result.entries[0]) throw failure('DIRECTORY_ENTRY_MISSING', '文件元数据不可用');
    return result.entries[0];
  }

  /** One bounded OS worker for a caller-controlled sequence of directories.
   * Core decides which paths may be read; the adapter owns only execution.
   * The callback's reader cannot outlive this scope or serve concurrent reads. */
  async withReader<T>(input: Omit<DirectoryPageInput, 'cursor' | 'limit' | 'showHidden' | 'excludeNames'>,
    operation: (read: (path: string, options: DirectoryReadOptions) => Promise<NativeDirectoryPage>) => Promise<T>): Promise<T> {
    const entry = await this.acquire({ ...input, limit: 1 }, 'scoped');
    let active = true;
    try {
      return await operation(async (path, options) => {
        if (!active || entry.retiring) throw failure('DIRECTORY_CLOSED', '目录读取作用域已结束');
        if (entry.pending) throw failure('DIRECTORY_BUSY', '目录正在读取，请等待当前请求完成');
        input.signal?.throwIfAborted();
        const reply = await this.send(entry, { ...input, ...options, path });
        if (reply.error) throw Object.assign(new Error(reply.error.message), { code: reply.error.code });
        return reply;
      });
    } finally { active = false; this.retire(entry); }
  }

  private async acquire(input: DirectoryPageInput, options: string): Promise<Entry> {
    this.checkAdmission(input);
    await this.makeRoom(input.local);
    input.signal?.throwIfAborted();
    if (this.closed) throw failure('DIRECTORY_CLOSED', '目录读取服务已关闭');
    // makeRoom may yield while retiring a cursor; retain the physical bound.
    this.assertCapacity(input.local);
    return this.start(input, options);
  }
  private checkAdmission(input: NativeFileInput) {
    if (this.closed) throw failure('DIRECTORY_CLOSED', '目录读取服务已关闭');
    input.signal?.throwIfAborted();
    const retryAt = this.failedSources.get(input.source);
    if (retryAt && retryAt > Date.now()) throw failure('DIRECTORY_OFFLINE', '此来源刚刚读取超时，请稍后重试');
    this.failedSources.delete(input.source);
  }
  private async readNative(input: DirectoryPageInput & { entry?: true }): Promise<{ entries: NativeDirectoryEntry[]; nextCursor?: string }> {
    if (this.closed) throw failure('DIRECTORY_CLOSED', '目录读取服务已关闭');
    input.signal?.throwIfAborted();
    const options = JSON.stringify([input.showHidden === true, [...input.excludeNames ?? []].sort()]);
    let entry: Entry;
    if (input.cursor !== undefined) {
      const found = this.cursors.get(input.cursor);
      if (!found || found.owner !== input.owner || found.source !== input.source || found.path !== input.path || found.options !== options)
        throw failure('DIRECTORY_CURSOR_EXPIRED', '目录游标已失效或不属于当前请求，请重新打开目录');
      entry = found;
      if (entry.pending) throw failure('DIRECTORY_BUSY', '目录正在读取，请等待当前请求完成');
      this.cursors.delete(input.cursor); entry.cursor = undefined;
    } else {
      entry = await this.acquire(input, options);
    }
    clearTimeout(entry.idle); entry.idle = undefined; entry.usedAt = Date.now();
    try {
      const reply = await this.send(entry, input);
      if (reply.error) throw Object.assign(new Error(reply.error.message), { code: reply.error.code });
      if (reply.done) { this.retire(entry); return { entries: reply.entries }; }
      const cursor = entry.cursor = randomUUID(); this.cursors.set(cursor, entry);
      entry.worker.unref();
      entry.idle = setTimeout(() => this.retire(entry), this.idleMs); entry.idle.unref();
      return { entries: reply.entries, nextCursor: cursor };
    } catch (error) { this.retire(entry); throw error; }
  }

  private hasCapacity(local: boolean) {
    return this.entries.size < this.maxWorkers && (local || [...this.entries].filter(entry => !entry.local).length < this.maxWorkers - this.localReserve);
  }
  private assertCapacity(local: boolean) {
    if (!this.hasCapacity(local)) throw failure('DIRECTORY_BUSY', '目录读取资源正忙，请稍后重试');
  }
  private async makeRoom(local: boolean) {
    if (this.hasCapacity(local)) return;
    const idle = [...this.entries].filter(entry => (entry.cursor || entry.fileIdle) && !entry.pending && !entry.retiring && (local || !entry.local))
      .sort((a, b) => a.usedAt - b.usedAt)[0];
    if (idle) {
      this.retire(idle);
      // Do not wait forever on an OS thread stuck in a kernel I/O call.
      let timer: ReturnType<typeof setTimeout> | undefined;
      try { await Promise.race([idle.exit, new Promise<void>(resolve => { timer = setTimeout(resolve, 50); })]); }
      finally { clearTimeout(timer); }
    }
    this.assertCapacity(local);
  }

  private start(input: DirectoryPageInput, options: string): Entry {
    const worker = this.createWorker();
    let exited!: () => void;
    const entry: Entry = { worker, owner: input.owner, source: input.source, path: input.path, local: input.local, options,
      retiring: false, usedAt: Date.now(), exit: new Promise<void>(resolve => { exited = resolve; }) };
    this.entries.add(entry);
    worker.on('message', (reply: Reply) => { const pending = entry.pending; if (!pending) return; entry.pending = undefined; pending.cleanup(); pending.resolve(reply); });
    worker.once('error', error => { entry.pending?.cleanup(); entry.pending?.reject(error); entry.pending = undefined; this.retire(entry); });
    worker.once('exit', () => {
      entry.pending?.cleanup(); entry.pending?.reject(failure('DIRECTORY_EXITED', '目录读取进程已退出')); entry.pending = undefined;
      if (entry.cursor) this.cursors.delete(entry.cursor); clearTimeout(entry.idle);
      this.entries.delete(entry); exited();
    });
    return entry;
  }

  private send(entry: Entry, input: DirectoryPageInput & { entry?: true; file?: true }): Promise<Reply> {
    entry.worker.ref();
    return new Promise((resolve, reject) => {
      const abort = () => { finish(input.signal?.reason ?? failure('ABORT_ERR', '目录读取已取消')); this.retire(entry); };
      const timer = setTimeout(() => {
        // A small bounded cooldown prevents retries multiplying stuck threads.
        this.failedSources.delete(input.source); this.failedSources.set(input.source, Date.now() + 5_000);
        if (this.failedSources.size > 128) this.failedSources.delete(this.failedSources.keys().next().value!);
        finish(failure('DIRECTORY_TIMEOUT', '目录读取超时，其他来源仍可继续使用')); this.retire(entry);
      }, this.timeoutMs);
      const cleanup = () => { clearTimeout(timer); input.signal?.removeEventListener('abort', abort); };
      const finish = (error: unknown) => { if (!entry.pending) return; entry.pending = undefined; cleanup(); reject(error); };
      entry.pending = { resolve, reject, cleanup }; input.signal?.addEventListener('abort', abort, { once: true });
      if (input.signal?.aborted) { abort(); return; }
      try { entry.worker.postMessage({ path: input.path, limit: input.limit, showHidden: input.showHidden === true, excludeNames: input.excludeNames ?? [], entry: input.entry === true, file: input.file === true }); }
      catch (error) { finish(error); this.retire(entry); }
    });
  }
  private retire(entry: Entry) {
    if (entry.retiring) return; entry.retiring = true;
    entry.fileIdle = false;
    clearTimeout(entry.idle); if (entry.cursor) this.cursors.delete(entry.cursor);
    entry.worker.unref(); void entry.worker.terminate().catch(() => {});
  }
  /** A domain grant changed. Neither an old cursor nor pending enumeration
   * may survive as a cached authority; physical slots remain until exit. */
  invalidateSource(source: string) {
    for (const entry of this.entries) if (entry.source === source) {
      entry.pending?.cleanup(); entry.pending?.reject(failure('DIRECTORY_REVOKED', '共享设置已变化，请重新打开目录')); entry.pending = undefined;
      this.retire(entry);
    }
    this.failedSources.delete(source);
  }
  status() { return { workers: this.entries.size, busy: [...this.entries].filter(entry => entry.pending).length, cursors: this.cursors.size, retiring: [...this.entries].filter(entry => entry.retiring).length }; }
  /** Shutdown/disposal is explicit; idle cursors never keep the host alive. */
  close(): Promise<void> {
    this.closed = true;
    return this.closing ??= Promise.resolve().then(async () => {
      const entries = [...this.entries];
      for (const entry of entries) this.retire(entry);
      await Promise.all(entries.map(entry => entry.exit)); this.failedSources.clear();
    });
  }
}
export const nativeFilesystem = new NativeFilesystem();
