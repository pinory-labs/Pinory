import { posix, win32 } from "node:path";
import { normalizeProjectPath } from "./file-references.mjs";
export { normalizeProjectPath, isNativeAbsolutePath } from "./file-references.mjs";

export const pathApi = value => /^[a-z]:[\\/]|^\\\\/i.test(value) ? win32 : posix;

/** undefined means outside; project root is always '.', never '' or './'. */
export function projectRelativePath(root, target) {
  const api = pathApi(root);
  if (api !== pathApi(target)) return undefined;
  const child = api.relative(api.resolve(root), api.resolve(target));
  return api.isAbsolute(child) || child === ".." || child.startsWith(".." + api.sep)
    ? undefined : normalizeProjectPath(child);
}
