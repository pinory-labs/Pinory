import { closeSync, constants, fstatSync, openSync, readSync, unlinkSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { fileVersion, replaceFileAtomic, serverFilePath } from "./server-files.ts";

export const reviewByteLimit = 1024 * 1024;
export type ReviewBefore = string | null; // base64 original, or a newly created file

export function reviewTarget(root: string, file: string, missing = false) {
  const name = relative(root, resolve(root, file));
  if (!name || isAbsolute(name) || name.split(/[\\/]/).some(p => /^(?:\.\.|\.git|\.pi)$/i.test(p)))
    throw new Error("Not a project document");
  return serverFilePath(root, name, missing);
}

function readVersionBytes(path: string) {
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.nlink !== 1 || info.size > reviewByteLimit) throw new Error("Not eligible for undo");
    const buf = Buffer.alloc(info.size + 1);
    let n = 0;
    while (n < buf.length) {
      const read = readSync(fd, buf, n, buf.length - n, n);
      if (!read) break;
      n += read;
    }
    if (n !== info.size) throw new Error("File changed");
    return buf.subarray(0,n);
  } finally { closeSync(fd); }
}

export function captureReviewBefore(root: string, file: string): ReviewBefore | undefined {
  try {
    const path = reviewTarget(root, file, true);
    try { return readVersionBytes(path).toString("base64"); }
    catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return null; }
  } catch { /* A write can succeed even if no checkpoint can be taken. */ }
  return undefined;
}

export function restoreReviewFile(root: string, file: string, before: ReviewBefore, expected: string) {
  const path = reviewTarget(root, file);
  const version = () => fileVersion(readVersionBytes(reviewTarget(root,file)));
  if (version() !== expected) throw new Error("Review file changed");
  if (before === null) unlinkSync(path);
  else replaceFileAtomic(path, Buffer.from(before,"base64"), expected, version);
}
