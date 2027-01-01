import type { Stats } from "node:fs";

export class BinaryFileError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
export const unsupportedBinaryStorage = () => new BinaryFileError(501, "FILE_STORAGE_UNSUPPORTED", "这个文件位置不支持受管二进制操作，请选择受支持的位置");
export const unsupportedBinaryPlatform = () => new BinaryFileError(501, "FILE_STORAGE_UNSUPPORTED", "此宿主系统暂不支持受管原件传输");
export const unsupportedBinaryOverwrite = () => new BinaryFileError(501, "FILE_STORAGE_UNSUPPORTED", "当前位置不支持覆盖原件，请另存为新文件；原件未改动");
export const staleBinaryFile = () => new BinaryFileError(409, "FILE_VERSION_CONFLICT", "文件或位置已变化，请重新打开；保存草稿不会被覆盖");
export const uncertainBinarySave = () => new BinaryFileError(409, "FILE_SAVE_UNCERTAIN", "文件提交结果尚未确认，请重新打开，不要自动重试");

export type DirectoryAnchor = { path: string; matches(stat: Stats): boolean };
export type BinaryDestination = { exists: false } | { exists: true; version: string };
export type BinaryReader = {
  size: number;
  read(buffer: Buffer, offset: number, length: number, position: number): Promise<{ bytesRead: number }>;
  verify(): Promise<void>;
  close(): Promise<void>;
};
export type BinaryRead = BinaryReader & { version: string };
export type BinaryWrite = {
  write(buffer: Buffer, offset: number, length: number): Promise<{ bytesWritten: number }>;
  flush(): Promise<void>;
  commit(): Promise<string>;
  close(): Promise<void>;
};
export type BinaryLocation = { path: string; signal: AbortSignal; anchor?: DirectoryAnchor };
export type BinaryStageLocation = { root: string; parts: readonly string[]; name: string };

export interface BinaryStorage {
  readonly canOverwrite: boolean;
  inspect(location: BinaryLocation): Promise<BinaryDestination>;
  openRead(location: BinaryLocation): Promise<BinaryRead>;
  openWrite(location: BinaryLocation, stage: BinaryStageLocation, expectedVersion?: string): Promise<BinaryWrite>;
}
