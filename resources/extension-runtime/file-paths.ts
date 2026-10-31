import { posix, win32 } from "node:path";

export type FilePathView = {
  projectDir: string;
  executionProjectDir: string;
  mounts: Array<{ source: string; target: string }>;
};

/** File references belong to the host project; native paths belong to this process.
 * Mapping conveys no permission. Every file operation still needs authorization. */
export function createFilePaths(view: FilePathView) {
  const host = /^[a-z]:[\\/]|^\\\\/i.test(view.projectDir) ? win32 : posix;
  const local = view.projectDir === view.executionProjectDir;
  const native = local ? host : posix;
  const same = (a: string, b: string) => host === win32 ? a.toLowerCase() === b.toLowerCase() : a === b;
  const inside = (root: string, path: string) => {
    const rest = host.relative(root, path);
    return !host.isAbsolute(rest) && rest !== ".." && !rest.startsWith(".." + host.sep);
  };
  const mounts = [{ source: view.projectDir, target: view.executionProjectDir }, ...view.mounts];
  function hostPath(value: string): string {
    if (typeof value !== "string" || /[\0-\x1f]/.test(value)) throw new Error("文件路径无效");
    if (local) return host.resolve(view.projectDir, value || ".");
    if (!/^(?:[a-z]:[\\/]|\/|\\\\)/i.test(value)) return host.resolve(view.projectDir, value || ".");
    // Host references are accepted only for actual mounts, even on Linux hosts.
    const source = mounts.filter(m => inside(m.source, value)).sort((a, b) => b.source.length - a.source.length)[0];
    if (source) return host.resolve(value);
    const path = posix.resolve(value);
    const mount = mounts.filter(m => path === m.target || path.startsWith(m.target.replace(/\/$/, "") + "/"))
      .sort((a, b) => b.target.length - a.target.length)[0];
    if (!mount) throw new Error("文件不在当前执行环境的挂载目录中");
    return host.resolve(mount.source, ...posix.relative(mount.target, path).split("/"));
  }
  return {
    hostPath,
    nativePath(value: string): string {
      const path = hostPath(value);
      if (local) return path;
      const mount = mounts.filter(m => inside(m.source, path)).sort((a, b) => b.source.length - a.source.length)[0];
      if (!mount) throw new Error("文件不在当前执行环境的挂载目录中");
      return native.join(mount.target, ...host.relative(mount.source, path).split(host.sep));
    },
    referencePath(value: string): string {
      const path = hostPath(value);
      return (same(path, view.projectDir) ? "" : inside(view.projectDir, path) ? host.relative(view.projectDir, path) : path).replaceAll("\\", "/");
    }
  };
}
