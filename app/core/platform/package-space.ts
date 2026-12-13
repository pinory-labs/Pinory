import { projectStorageFailure } from '../project-storage-policy.ts';

function space(bytes: number) {
  const unit = bytes >= 1048576 ? 1048576 : bytes >= 1024 ? 1024 : 1;
  return `${Number((bytes / unit).toFixed(2))} ${unit === 1048576 ? 'MiB' : unit === 1024 ? 'KiB' : 'B'}`;
}

export class DownloadSpaceError extends Error {
  readonly required: number;
  readonly available: number;
  constructor(required: number, available: number) {
    super(`Not enough space on the Pinory cache drive. Download needs ${space(required)}, ${space(available)} available. Free ${space(required - available)} on the host and retry.`);
    this.required = required;
    this.available = available;
  }
}

export function installStorageError(error: unknown, locale?: string): Error | undefined {
  const zh = typeof locale === 'string' && /^zh(?:-|$)/i.test(locale);
  if (error instanceof DownloadSpaceError) {
    if (!zh) return error;
    return new Error(`Pinory 下载缓存所在磁盘空间不足：本次下载需要 ${space(error.required)}，当前可用 ${space(error.available)}。请在运行 Pinory 的设备上再腾出 ${space(error.required - error.available)} 后重试。`, { cause: error });
  }
  const failure = projectStorageFailure(error);
  if (failure === 'quota') return new Error(zh
    ? '安装所需空间超过存储配额。请清理文件或联系管理员增加配额后重试。'
    : 'Installation exceeds the storage quota. Remove files or ask the administrator to increase the quota, then retry.', { cause: error });
  const sqlite = error as { code?: string; errcode?: number } | null;
  const databaseFull = sqlite?.code === 'ERR_SQLITE_ERROR' && sqlite.errcode === 13; // SQLITE_FULL
  if (failure === 'disk' || databaseFull) return new Error(zh
    ? '安装时磁盘空间不足。请检查运行 Pinory 的设备上下载缓存、临时目录和安装目标所在磁盘的空间，清理后重试。'
    : 'The disk filled up during installation. Free space on the Pinory host for the download cache, temporary files and installation, then retry.', { cause: error });
}
