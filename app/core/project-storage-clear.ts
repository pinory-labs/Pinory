import { constants, lstatSync, realpathSync, renameSync, readdirSync } from "node:fs";
import { open, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import type { StorageClearPart, StoragePackageIdentity } from "../shared/project-storage-usage.ts";
import { isSameOrInsideDirectory, pathKey } from "./path-utils.ts";
import { packageDataSegment, projectPiCategory } from "./project-pi-layout.ts";
import { extensionDataStorageIdentity } from "./security/sandbox/extension-data-storage.ts";
import { linuxMountPoints } from "./project-storage-scan.ts";

/** Consume only a computed, direct child of the authorized project's store. Rename
 * before the asynchronous removal: newly created data cannot join the old tree. */
export async function clearProjectPackageDirectory(project: string, owner: StoragePackageIdentity, part: StorageClearPart,
  protectedRoots: readonly string[], revalidate: () => void, onDetached?: () => void) {
  const data = packageDataSegment(owner.kind, owner.id);
  if (!data || !["data", "dependencies"].includes(part) || part === "dependencies" && owner.kind === "theme") throw new Error("无效的包数据类型");
  const slot = part === "data" ? data : extensionDataStorageIdentity(owner.id, owner.kind);
  const store = part === "data" ? "data" : "dependencies";
  const root = resolve(project), parent = join(root, ".pi", store), target = join(parent, slot);
  const inside = isSameOrInsideDirectory;
  const mounts = await linuxMountPoints();
  if (dirname(target) !== parent || protectedRoots.some(p => inside(target, p) || inside(p, target)) ||
      mounts.some(p => inside(target, p) || inside(join(root, ".pi"), p) && inside(p, target))) throw new Error("此目录包含受保护的项目或挂载，无法清理");
  if (pathKey(root) !== pathKey(realpathSync.native(root))) throw new Error("项目位置已改变");
  for (const p of [join(root, ".pi"), parent]) {
    const st = lstatSync(p, { throwIfNoEntry: false });
    if (!st) return false;
    if (!st.isDirectory() || pathKey(realpathSync.native(p)) !== pathKey(p)) throw new Error("不能通过链接清理目录");
  }
  const expectedParent = lstatSync(parent, { bigint: true });
  const fd = process.platform === "linux" ? await open(parent, constants.O_DIRECTORY | constants.O_NOFOLLOW) : undefined;
  try {
    const anchor = fd ? `/proc/self/fd/${fd.fd}` : parent;
    const actual = fd ? await fd.stat({ bigint: true }) : lstatSync(parent, { bigint: true });
    if (actual.ino !== expectedParent.ino || actual.dev !== expectedParent.dev || pathKey(realpathSync.native(parent)) !== pathKey(parent)) throw new Error("数据位置已改变");
    revalidate();
    const from = join(anchor, slot), stat = lstatSync(from, { throwIfNoEntry: false });
    if (!stat) return false;
    if (!stat.isDirectory() || stat.dev !== Number(actual.dev)) throw new Error("只能清理本项目的普通目录");
    if (owner.kind === "theme" && readdirSync(from, {withFileTypes:true}).some(e =>
      !e.isFile() || projectPiCategory(["data",slot,e.name], "file") !== "extensionData"))
      throw new Error("主题目录中还有未识别的内容。请先将这些文件移出后再清理。");
    const tomb = join(anchor, `.${slot}.backup-${randomUUID()}`);
    renameSync(from, tomb);
    onDetached?.();
    await rm(tomb, { recursive: true, maxRetries: 3, retryDelay: 100 });
    return true;
  } finally { await fd?.close(); }
}
