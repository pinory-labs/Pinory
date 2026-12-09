import { posix, win32 } from "node:path";
import { ExecutionPathMapper } from "./execution-paths.mjs";
import { normalizeProjectPath, projectRelativePath, pathApi } from "./project-paths.mjs";
import { createExtensionDataReference, createSharedFileReference, parseExtensionDataReference, parseSharedFileReference } from "./file-references.mjs";
import type { ExtensionFilePathRequest } from "./workspace-contract.ts";

export function validateExtensionFilePathRequest(value: ExtensionFilePathRequest): void {
  if (!value || (value.direction !== "native" && value.direction !== "reference") || !Array.isArray(value.paths)
    || value.paths.length > 1000 || value.paths.some(path => typeof path !== "string")) throw new Error("Invalid extension file path request");
}

export type FilePathView = {
  projectDir: string;
  executionProjectDir: string;
  mounts: Array<{ source: string; target: string; referenceRoot?: string }>;
};

/** Stable identities carry their owner; process paths are execution bindings. */
export type FileResource =
  | { scope: "project"; projectId: string; path: string }
  | { scope: "reference"; reference: string }
  | { scope: "native"; path: string };

export function extensionDataReferenceMounts<T extends { source: string; target: string; referenceRoot?: string }>(
  mounts: readonly T[], data: Readonly<Record<string, string | undefined>>, kind: "app" | "plugin" | "skill", id: string
): T[] {
  return mounts.map(mount => {
    const scope = (["project", "global", "system", "globalDefaults", "systemDefaults"] as const)
      .find(key => data[key] && pathApi(data[key]!).resolve(data[key]!) === pathApi(mount.source).resolve(mount.source));
    return scope ? { ...mount, referenceRoot: createExtensionDataReference(kind, id, scope) } : { ...mount };
  });
}

/** File references belong to the host project; native paths belong to this process.
 * Mapping conveys no permission. Every file operation still needs authorization. */
export function createFilePaths(view: FilePathView) {
  const host = /^[a-z]:[\\/]|^\\\\/i.test(view.projectDir) ? win32 : posix;
  const local = view.projectDir === view.executionProjectDir;
  const mounts = [{ source: view.projectDir, target: view.executionProjectDir }, ...view.mounts];
  const mapper = new ExecutionPathMapper(local ? "host" : "mapped", mounts);
  const referenceMounts = view.mounts.filter(mount => mount.referenceRoot);
  const byReference = (value: string) => {
    const dataReference = parseExtensionDataReference(value);
    if (!dataReference && parseSharedFileReference(value))
      throw new Error("共享文件需要通过绑定当前执行环境的 pinory.files.path 获取原生路径");
    if (!dataReference) return undefined;
    if (dataReference) {
      const root = createExtensionDataReference(dataReference.kind, dataReference.id, dataReference.scope).replace(/\/$/, "");
      const mount = referenceMounts.find(item => item.referenceRoot?.replace(/\/$/, "").toLowerCase() === root.toLowerCase());
      if (!mount) throw new Error("扩展数据引用不在当前授权范围内");
      return { type: "data" as const, reference: dataReference, mount, relative: dataReference.relativePath };
    }
  };
  const mountedReference = (path: string) => {
    const matches = referenceMounts.map(mount => {
      const rest = host.relative(mount.source, path);
      return !host.isAbsolute(rest) && rest !== ".." && !rest.startsWith(".." + host.sep) ? { mount, relative: rest } : undefined;
    }).filter((value): value is { mount: typeof referenceMounts[number]; relative: string } => Boolean(value));
    matches.sort((a, b) => b.mount.source.length - a.mount.source.length);
    return matches[0];
  };
  function hostPath(value: string): string {
    if (typeof value !== "string" || /[\0-\x1f]/.test(value)) throw new Error("文件路径无效");
    const reference = byReference(value);
    if (reference) {
      const mount = reference.mount;
      return host.resolve(mount.source, ...reference.relative.split("/").filter(Boolean));
    }
    if (local) return host.resolve(view.projectDir, value || ".");
    if (!/^(?:[a-z]:[\\/]|\/|\\\\)/i.test(value)) return host.resolve(view.projectDir, normalizeProjectPath(value));
    const path = mapper.mapPath(value, "either", "host");
    if (path) return host.resolve(path);
    throw new Error("文件不在当前执行环境的挂载目录中");
  }
  return {
    hostPath,
    nativePath(value: string): string {
      const path = mapper.mapPath(hostPath(value), "host", "execution");
      if (!path) throw new Error("文件不在当前执行环境的挂载目录中");
      return path;
    },
    referencePath(value: string): string {
      const sharedReference = parseSharedFileReference(value);
      if (sharedReference) return createSharedFileReference(sharedReference.id, sharedReference.relativePath);
      const referenced = byReference(value);
      if (referenced) {
        return createExtensionDataReference(referenced.reference.kind, referenced.reference.id, referenced.reference.scope, referenced.relative);
      }
      const path = hostPath(value);
      const dataMount = mountedReference(path);
      if (dataMount?.mount.referenceRoot) {
        const dataReference = parseExtensionDataReference(dataMount.mount.referenceRoot);
        if (dataReference) return createExtensionDataReference(dataReference.kind, dataReference.id, dataReference.scope,
          dataMount.relative.replaceAll("\\", "/"));
      }
      const projectPath = projectRelativePath(view.projectDir, path);
      if (projectPath !== undefined) return projectPath;
      throw new Error("该路径没有稳定的 Pinory 文件引用；请使用项目路径、扩展数据目录或已授权的共享位置");
    }
  };
}
