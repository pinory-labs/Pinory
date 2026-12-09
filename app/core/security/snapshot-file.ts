import { constants, type Stats } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { parse, resolve, sep } from "node:path";
import { pathKey } from "../path-utils.ts";

const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
const same = (a: Stats, b: Stats) => a.dev === b.dev && a.ino === b.ino && a.size === b.size &&
  a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;

async function openNoLinks(path: string) {
  const absolute = resolve(path);
  if (process.platform === "linux") {
    const { root } = parse(absolute);
    const chain = absolute.slice(root.length).split(sep);
    let directory = await open(root, flags | constants.O_DIRECTORY);
    try {
      for (const part of chain.slice(0, -1)) {
        const child = await open(`/proc/self/fd/${directory.fd}/${part}`, flags | constants.O_DIRECTORY);
        await directory.close();
        directory = child;
      }
      return await open(`/proc/self/fd/${directory.fd}/${chain.at(-1)}`, flags);
    } finally { await directory.close(); }
  }
  const before = await lstat(absolute);
  if (!before.isFile() || before.nlink !== 1 || pathKey(await realpath(absolute)) !== pathKey(absolute))
    throw new Error("不能读取链接文件");
  const handle = await open(absolute, flags);
  try {
    if (!same(before, await handle.stat()) || pathKey(await realpath(absolute)) !== pathKey(absolute))
      throw new Error("文件正在变更");
    return handle;
  } catch (error) {
    await handle.close();
    throw error;
  }
}

export async function readOrdinarySnapshot(file: string, maximum: number, expected?: Stats) {
  const handle = await openNoLinks(file);
  try {
    const before = await handle.stat();
    if (!before.isFile() || before.nlink !== 1 || before.size > maximum)
      throw new Error("请选择未链接的普通文件，并检查文件大小");
    if (expected && (!same(before, expected) || before.mode !== expected.mode))
      throw new Error("文件正在变更");
    const content = Buffer.alloc(before.size);
    for (let offset = 0; offset < content.length;) {
      const { bytesRead } = await handle.read(content, offset, content.length - offset, offset);
      if (!bytesRead) throw new Error("文件正在变更");
      offset += bytesRead;
    }
    if (!same(before, await handle.stat())) throw new Error("文件正在变更");
    return content;
  } finally { await handle.close(); }
}
