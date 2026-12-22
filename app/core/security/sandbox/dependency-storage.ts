import { join, posix, resolve } from "node:path";
import { waitFor } from "../abortable-wait.ts";
import { captureDependencyUse, dependencyRemovalSlots, extensionDependencySlot, retainDependencyUses } from "../../extension-dependency-lifecycle.ts";
import { isSameOrInsideDirectory, pathKey } from "../../path-utils.ts";
import { ensureExtensionDependencyDirectory, extensionDataStorageSource, dependencyImageSourceRoot,
  extensionDependencyPath, extensionDependencyTarget } from "./extension-data-storage.ts";
import { extensionDependencyStorage } from "./filesystem-capabilities.ts";
import type { RunnerBackend } from "./types.ts";

type Slot = ReturnType<typeof extensionDependencySlot>;
const nodeModuleParts = (platform: string) => [platform, "node", "package", "node_modules"];

class DependencyLocation {
  readonly root: string;
  private readonly imageProject?: string;
  constructor(root: string, imageProject?: string) {
    this.root = root;
    this.imageProject = imageProject;
  }
  sourcePath(...parts: string[]) {
    return this.imageProject ? posix.join(this.root, ...parts) : join(this.root, ...parts);
  }
  nodeModules(platform: string) { return this.sourcePath(...nodeModuleParts(platform)); }
  slot(...parts: string[]) { return extensionDependencySlot(this.sourcePath(...parts), this.imageProject); }
}

export function dependencyImageRelativePath(source: string) {
  if (!source.startsWith(dependencyImageSourceRoot + "/")) return;
  const path = source.slice(dependencyImageSourceRoot.length + 1);
  if (/^[a-f0-9]{32}\/dependencies(?:\/linux-[a-z0-9]+\/node\/package\/node_modules)?$/.test(path)) return path;
}

/** One binding for an extension. Only the backend interprets the source;
 * the target and project identity are the same for every consumer. */
export abstract class ExtensionDependencyStore extends DependencyLocation {
  readonly project: string;
  readonly id: string;
  readonly kind: string;
  readonly path: string;
  readonly mount: { source: string; target: string };

  constructor(project: string, id: string, kind: string, mapped: boolean, source?: string) {
    const path = extensionDependencyPath(project, id, kind);
    super(source ?? path, source ? project : undefined);
    this.project = project;
    this.id = id;
    this.kind = kind;
    this.path = path;
    this.mount = { source: this.root, target: mapped ? extensionDependencyTarget(id, kind) : path };
  }

  writablePreparation(_changing: boolean) { return true; }
  async publish<T>(action: () => Promise<T>, _signal?: AbortSignal) { return action(); }
  abstract ensure(create?: boolean): boolean;
  abstract localDirectory(): string | undefined;
  abstract owns(source: string): boolean;
  abstract matches(source: string): boolean;

  // Local files are staged and rolled back by the existing package transaction.
  removalSlots(): Slot[] { return dependencyRemovalSlots(this.project, this.path); }
}

class DirectoryStore extends ExtensionDependencyStore {
  ensure(create = false) { return ensureExtensionDependencyDirectory(this.project, this.path, create); }
  localDirectory() { return this.ensure() ? this.path : undefined; }
  owns(source: string) { return isSameOrInsideDirectory(this.path, source); }
  matches(source: string) { return pathKey(this.path) === pathKey(source); }
}

// Different language slots may be prepared concurrently on disk. A single
// image is a snapshot of all of them, so only one writer may copy and publish.
const imageWriters = new WeakMap<Slot, Promise<void>>();
class LinuxImageStore extends DirectoryStore {
  override writablePreparation(changing: boolean) { return changing; }
  override async publish<T>(action: () => Promise<T>, signal?: AbortSignal) {
    const key = this.slot();
    for (;;) {
      signal?.throwIfAborted();
      const pending = imageWriters.get(key);
      if (!pending) break;
      await waitFor(pending, signal);
    }
    const release = retainDependencyUses([captureDependencyUse(key)]);
    let finish!: () => void;
    imageWriters.set(key, new Promise<void>(resolve => { finish = resolve; }));
    try { return await action(); }
    finally { imageWriters.delete(key); release(); finish(); }
  }
  constructor(project: string, id: string, kind: string, mapped: boolean) {
    super(project, id, kind, mapped, extensionDataStorageSource(id, kind));
  }
  override localDirectory() { return undefined; }
  override matches(source: string) { return source === this.mount.source; }
  override owns(source: string) {
    return this.matches(source) || (source.startsWith(this.mount.source + "/")
      && !source.includes("\\") && !source.split("/").some(part => part === "." || part === ".."));
  }
}

/** Select by execution backend and filesystem capabilities, not by App or language. */
class ProjectDependencyStorage {
  readonly images: boolean = false;
  readonly project: string;
  readonly mapped: boolean;
  constructor(project: string, mapped: boolean) {
    this.project = project;
    this.mapped = mapped;
  }
  extension(id: string, kind: string, mapped = this.mapped): ExtensionDependencyStore {
    return new DirectoryStore(this.project, id, kind, mapped);
  }

  // Detached tasks receive an approved mount, not an extension id. Reconstruct
  // only a location that this project's active storage could have issued.
  resolveMount(source: string, node: boolean, platform: string) {
    const normalized = source.replaceAll("\\", "/");
    const suffix = node ? "/" + nodeModuleParts(platform).join("/") : "";
    if (!normalized.endsWith(suffix)) return;
    const store = this.resolveRoot(normalized.slice(0, normalized.length - suffix.length));
    if (store && source === (node ? store.location.nodeModules(platform) : store.location.root)) return store;
  }
  protected resolveRoot(root: string) {
    const identity = posix.basename(root);
    if (!/^[a-f0-9]{32}$/.test(identity)) return;
    const base = resolve(this.project, ".pi", "dependencies", identity);
    return { identity, location: new DependencyLocation(base) };
  }
}

class LinuxImageStorage extends ProjectDependencyStorage {
  override readonly images = true;
  override extension(id: string, kind: string, mapped = this.mapped) {
    return new LinuxImageStore(this.project, id, kind, mapped);
  }
  protected override resolveRoot(root: string) {
    const relative = dependencyImageRelativePath(root);
    if (relative?.endsWith("/dependencies"))
      return { identity: relative.split("/")[0]!, location: new DependencyLocation(root, this.project) };
  }

}

export function dependencyStorage(project: string, backend: RunnerBackend,
  capabilities?: Parameters<typeof extensionDependencyStorage>[1]): ProjectDependencyStorage {
  return backend === "container" && extensionDependencyStorage(project, capabilities) === "linux-image"
    ? new LinuxImageStorage(project, true) : new ProjectDependencyStorage(project, backend === "container");
}
