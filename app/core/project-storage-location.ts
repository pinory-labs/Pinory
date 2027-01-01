import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { isSameOrInsideDirectory, pathKey } from "./path-utils.ts";
import { appHomeDir } from "./paths.ts";

const projectId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export const managedStorageRoot = resolve(appHomeDir, "project-storage");
const appFileStageName = "private.app-transfers";

export function managedStorageLocation(root: string, id: string) {
  if (!projectId.test(id)) throw new Error("项目存储标识无效");
  const volume = join(root, id);
  return { volume, workspace: join(volume, "workspace"), privateFiles: join(volume, "private.bot-files") };
}

export function managedStorageId(workspace: string): string | undefined {
  return storageId(managedStorageRoot, workspace);
}

function storageId(root: string, workspace: string): string | undefined {
  const id = basename(dirname(workspace));
  if (projectId.test(id) && pathKey(workspace) === pathKey(managedStorageLocation(root, id).workspace))
    return id;
}

/** Managed projects stage inside their quota volume, but outside the workspace mount. */
export function appFileStagingLocation(workspace: string, home = appHomeDir) {
  const storage = basename(managedStorageRoot);
  const id = storageId(join(home, storage), workspace);
  return { root: home, parts: id ? [storage, id, appFileStageName] : [storage, appFileStageName] };
}

export function isPrivateManagedStoragePath(path: string): boolean {
  if (!isSameOrInsideDirectory(managedStorageRoot, path)) return false;
  const [id, child] = relative(managedStorageRoot, path).split(sep);
  return !projectId.test(id ?? "") || child !== "workspace";
}
