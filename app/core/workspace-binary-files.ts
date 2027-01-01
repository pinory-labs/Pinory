import { randomUUID } from "node:crypto";
import { isAbsolute, relative, sep } from "node:path";
import { prepareProjectStorage } from "./project-storage-policy.ts";
import { checkUploadLength, writeUploadBody } from "./project-file-upload.ts";
import { acquireExtensionLock, releaseExtensionLock } from "./extension-resource-locks.ts";
import { appFileStagingLocation } from "./project-storage-location.ts";
import { verifiedFileChunks } from "./security/verified-file-chunks.ts";
import { BinaryFileError, staleBinaryFile, unsupportedBinaryPlatform, unsupportedBinaryStorage, type BinaryReader, type DirectoryAnchor } from "./security/binary-storage.ts";
import { localBinaryStorage } from "./security/local-binary-storage.ts";

type FileAccess = {
  projectDir: string;
  path: string;
  signal: AbortSignal;
  authorize: () => Promise<() => void>;
};
type FileReadAccess = FileAccess & { anchor?: DirectoryAnchor };
export type BinaryFileRange = { start: number; end: number };
type TransferRead = { size: number; chunks: (range?: BinaryFileRange) => AsyncGenerator<Buffer> };

function requireLocalStorage() {
  const storage = localBinaryStorage();
  if (!storage) throw unsupportedBinaryPlatform();
  return storage;
}

/** Shared authorization, quota and transport lifecycle. Storage owns OS handles. */
export class WorkspaceBinaryFiles {
  private readonly active = new Map<string, number>();
  private count = 0;
  private readonly storageHome?: string;
  constructor(storageHome?: string) { this.storageHome = storageHome; }

  private requireProjectDestination(access: FileAccess) {
    const child = relative(access.projectDir, access.path);
    if (!child || isAbsolute(child) || child === ".." || child.startsWith(".." + sep)
      || child.split(sep).some(part => [".pi", ".git"].includes(part.toLowerCase()))) throw unsupportedBinaryStorage();
  }

  private async transfer<T>(access: FileAccess, use: (verify: () => void) => Promise<T>) {
    const previous = this.active.get(access.projectDir) ?? 0;
    if (previous >= 4 || this.count >= 32) throw new BinaryFileError(429, "FILE_TRANSFER_BUSY", "文件传输繁忙，请稍后重试");
    this.active.set(access.projectDir, previous + 1); this.count++;
    try {
      const checkAuthority = await access.authorize();
      const verify = () => { access.signal.throwIfAborted(); checkAuthority(); };
      verify();
      return await use(verify);
    } finally {
      const remaining = this.active.get(access.projectDir)! - 1;
      if (remaining) this.active.set(access.projectDir, remaining);
      else this.active.delete(access.projectDir);
      this.count--;
    }
  }

  async inspectDestination(access: FileAccess) {
    this.requireProjectDestination(access);
    const storage = requireLocalStorage();
    return this.transfer(access, async verify => {
      const result = await storage.inspect(access);
      verify();
      return result;
    });
  }

  stat(access: FileReadAccess) {
    const storage = requireLocalStorage();
    return this.transfer(access, async verify => {
      const reader = await storage.openRead(access);
      try {
        await reader.verify();
        verify();
        return { size: reader.size, version: reader.version };
      } finally { await reader.close(); }
    });
  }

  read<T>(access: FileReadAccess, use: (file: TransferRead & { version: string }) => Promise<T>) {
    const storage = requireLocalStorage();
    return this.transfer(access, async verify => {
      const reader = await storage.openRead(access);
      return this.readChunks(access, reader, verify, file => use({ ...file, version: reader.version }));
    });
  }

  download<T>(access: FileAccess, source: (useReader: (file: BinaryReader) => Promise<T>, verify: () => void) => Promise<T>,
    use: (file: TransferRead) => Promise<T>) {
    return this.transfer(access, verify => source(file => this.readChunks(access, file, verify, use), verify));
  }

  private async readChunks<T>(access: FileAccess, file: BinaryReader, verify: () => void, use: (file: TransferRead) => Promise<T>) {
    try {
      const verifyRead = async () => { await file.verify(); verify(); };
      await verifyRead();
      function chunks(range?: BinaryFileRange) {
        const end = range ? range.end + 1 : file.size;
        const offset = range?.start ?? 0;
        if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(end) || offset < 0 || end < offset || end > file.size)
          throw new BinaryFileError(416, "FILE_RANGE_INVALID", "请求的文件范围无效");
        return verifiedFileChunks(file, offset, end, access.signal, verifyRead, staleBinaryFile);
      }
      return await use({ size: file.size, chunks });
    } finally { await file.close(); }
  }

  async save(access: FileAccess, input: {
    body: AsyncIterable<Uint8Array>;
    contentLength?: number;
    expectedVersion?: string;
    onActivity?: () => void;
  }) {
    this.requireProjectDestination(access);
    const storage = requireLocalStorage();
    return this.transfer(access, async verify => {
      const policy = await prepareProjectStorage(access.projectDir);
      const length = { limit: policy.maxUploadBytes, contentLength: input.contentLength };
      checkUploadLength(length);
      const stage = appFileStagingLocation(access.projectDir, this.storageHome);
      const file = await storage.openWrite(access, { ...stage, name: "stage-" + randomUUID() }, input.expectedVersion);
      try {
        verify();
        let lastCheck = performance.now();
        const bytes = await writeUploadBody(file, input.body, { ...length, signal: access.signal, checkpoint: () => {
          input.onActivity?.();
          if (performance.now() - lastCheck >= 1_000) { verify(); lastCheck = performance.now(); }
        } });
        await file.flush();
        const lease = await acquireExtensionLock("pinory.workspace.files", "commit", access.signal);
        try {
          verify();
          return { version: await file.commit(), bytes };
        } finally { releaseExtensionLock(lease); }
      } finally { await file.close(); }
    });
  }
}

export const workspaceBinaryFiles = new WorkspaceBinaryFiles();
