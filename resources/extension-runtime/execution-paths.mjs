import { posix, win32 } from "node:path";

function pathApi(value) {
  return /^[a-zA-Z]:[\\/]/.test(value) || /^\\\\/.test(value) ? win32 : posix;
}

function absolute(value) {
  return pathApi(value).isAbsolute(value);
}

function hasTraversal(value) {
  return value.split(/[\\/]/).some(part => part === "." || part === "..");
}

function childPath(root, value) {
  if (pathApi(root) !== pathApi(value) || hasTraversal(value)) return undefined;
  const api = pathApi(root);
  const relative = api.relative(api.resolve(root), api.resolve(value));
  if (relative === ".." || relative.startsWith(`..${api === win32 ? "\\" : "/"}`) || api.isAbsolute(relative)) return undefined;
  return relative;
}

function joinTarget(root, relative) {
  return relative ? posix.join(root, relative.replaceAll("\\", "/")) : posix.normalize(root);
}

function joinHost(root, relative) {
  if (!relative) return pathApi(root).normalize(root);
  const api = pathApi(root);
  return api.join(root, ...relative.split("/"));
}

function mountMatch(value, mounts, key) {
  for (const mount of mounts) {
    const relative = childPath(mount[key], value);
    if (relative !== undefined) return { mount, relative };
  }
}

/** Translate paths only through the mounts granted to one execution. */
export class ExecutionPathMapper {
  constructor(filesystem, mounts = []) {
    if (filesystem !== "host" && filesystem !== "mapped") throw new Error("Invalid execution filesystem");
    if (mounts.some(mount => !mount || typeof mount.source !== "string" || typeof mount.target !== "string"
      || mount.source.includes("\0") || mount.target.includes("\0") || !absolute(mount.source) || !absolute(mount.target)
      || hasTraversal(mount.source) || hasTraversal(mount.target)
      || filesystem === "mapped" && !posix.isAbsolute(mount.target))) throw new Error("Invalid execution path mount");
    this.filesystem = filesystem;
    this.mounts = Object.freeze(mounts.map(mount => Object.freeze({
      source: pathApi(mount.source).resolve(mount.source),
      target: filesystem === "mapped" ? posix.resolve(mount.target) : pathApi(mount.target).resolve(mount.target)
    })));
    this.sourceMounts = Object.freeze([...this.mounts].sort((left, right) => right.source.length - left.source.length));
    this.targetMounts = Object.freeze([...this.mounts].sort((left, right) => right.target.length - left.target.length));
  }

  static forProject(projectDir, filesystem, projectTarget = "/workspace") {
    const source = projectDir ? pathApi(projectDir).resolve(projectDir) : undefined;
    return new ExecutionPathMapper(filesystem, source ? [{ source, target: projectTarget }] : []);
  }

  /** Convert between path spaces. Relative paths are space-independent. */
  mapPath(value, from, to) {
    if (!["host", "execution", "either"].includes(from) || !["host", "execution"].includes(to))
      throw new Error("Invalid execution path space");
    if (typeof value !== "string" || value.includes("\0")) return undefined;
    if (!absolute(value)) return value;
    if (hasTraversal(value)) return undefined;
    if (this.filesystem === "host" || from === to) return value;

    if (from === "either") {
      const hostMatch = mountMatch(value, this.sourceMounts, "source");
      const executionMatch = mountMatch(value, this.targetMounts, "target");
      const hostResult = hostMatch
        ? to === "execution" ? joinTarget(hostMatch.mount.target, hostMatch.relative) : value
        : undefined;
      const executionResult = executionMatch
        ? to === "host" ? joinHost(executionMatch.mount.source, executionMatch.relative) : value
        : undefined;
      if (hostResult !== undefined && executionResult !== undefined && hostResult !== executionResult)
        throw new AmbiguousExecutionPathError(value, hostResult, executionResult);
      return hostResult ?? executionResult;
    }

    const sourceSpace = from === "host" ? this.sourceMounts : this.targetMounts;
    const sourceKey = from === "host" ? "source" : "target";
    const match = mountMatch(value, sourceSpace, sourceKey);
    if (!match) return undefined;
    return to === "execution"
      ? joinTarget(match.mount.target, match.relative)
      : joinHost(match.mount.source, match.relative);
  }

  requirePath(value, from, to) {
    const mapped = this.mapPath(value, from, to);
    if (mapped === undefined) throw new UnmappedExecutionPathError(to === "host" ? "execution-to-host" : "host-to-execution", value);
    return mapped;
  }
}

export class AmbiguousExecutionPathError extends Error {
  constructor(path, hostResult, executionResult) {
    super(`Path belongs to both host and execution mounts (${path}): ${hostResult} / ${executionResult}`);
    this.name = "AmbiguousExecutionPathError";
    this.path = path;
  }
}

export class UnmappedExecutionPathError extends Error {
  constructor(direction, path) {
    super(`Path is not covered by an execution mount (${direction}): ${path}`);
    this.name = "UnmappedExecutionPathError";
    this.direction = direction;
    this.path = path;
  }
}
