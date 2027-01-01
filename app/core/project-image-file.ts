import { constants, type Stats } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { join } from "node:path";
import { browserImageMimeType } from "../../resources/extension-runtime/browser-image-formats.ts";
import { projectImageReadLimit } from "../shared/media-policy.ts";
import { isProjectImagePath, isPublicProjectImagePath } from "../shared/session-image-reference.ts";
import { pathsEqual } from "./path-utils.ts";

function sameFile(first: Stats, second: Stats): boolean {
  return first.dev === second.dev && first.ino === second.ino && first.size === second.size
    && first.mtimeMs === second.mtimeMs && first.ctimeMs === second.ctimeMs;
}

type ReadOptions = {
  authorize?: (file: string) => Promise<void>;
  expected?: Stats;
};

export async function readProjectImage(cwd: string, path: string, budget: number, options: ReadOptions = {}): Promise<Buffer> {
  if (!isProjectImagePath(path)) throw new Error("图片不在当前项目的文件范围内");
  return readOrdinaryProjectImage(cwd, path, budget, options);
}

export async function readProjectPreviewImage(cwd: string, path: string, budget: number, expected: Stats): Promise<Buffer> {
  if (!browserImageMimeType(path) || !isPublicProjectImagePath(path)) throw new Error("图片不在当前项目的文件范围内");
  return readOrdinaryProjectImage(cwd, path, budget, { expected });
}

/** Both format lists use the same file identity and byte checks. */
async function readOrdinaryProjectImage(cwd: string, path: string, budget: number, options: ReadOptions): Promise<Buffer> {
  const file = join(await realpath(cwd), path);
  if (!pathsEqual(await realpath(file), file)) throw new Error("无法通过链接读取图片");
  const before = await lstat(file);
  if (!before.isFile() || before.nlink !== 1) throw new Error("请选择项目中没有硬链接的普通图片文件");
  if (before.size > Math.min(budget, projectImageReadLimit)) throw new Error("图片文件超过本次读图的大小上限");
  if (options.expected && !sameFile(before, options.expected)) throw new Error("图片已改动，请重试");
  await options.authorize?.(file);
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const after = await handle.stat();
    if (!after.isFile() || after.nlink !== 1 || !sameFile(before, after) || !pathsEqual(await realpath(file), file))
      throw new Error("图片已改动，请重试");
    const data = Buffer.alloc(after.size);
    let offset = 0;
    while (offset < data.length) {
      const { bytesRead } = await handle.read(data, offset, data.length - offset, offset);
      if (!bytesRead) throw new Error("图片已改动，请重试");
      offset += bytesRead;
    }
    if (!sameFile(after, await handle.stat())) throw new Error("图片已改动，请重试");
    return data;
  } finally { await handle.close(); }
}
